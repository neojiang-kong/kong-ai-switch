/**
 * Named routing profiles for Claude Code.
 *
 * A profile is where traffic goes, not a saved snapshot of settings and not
 * a Kong Harnesses fleet. v1 has two kinds:
 *
 *   - `official` (alias `anthropic`): no gateway. Claude Code's own OAuth
 *     or subscription wins because Switch-owned keys are cleared.
 *   - `<env>/<model>`: a Kong environment plus a synced model. Activating
 *     it re-runs the existing `use` path.
 *
 * The pointer lives in state.json as `agents["claude-code"].activeProfile`.
 * Codex and Cursor have no official profile yet.
 */

import { stat as fsStat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { validateName, listEnvironments } from "./environments.js";
import { environmentState } from "./store.js";

export const PROFILE_AGENT = "claude-code";
export const OFFICIAL_PROFILE_ID = "official";
export const OFFICIAL_PROFILE_ALIAS = "anthropic";

export const OFFICIAL_PROFILE = Object.freeze({
  id: OFFICIAL_PROFILE_ID,
  kind: "official",
  label: "Official Claude",
  alias: OFFICIAL_PROFILE_ALIAS,
  detail: "No gateway. Claude Code uses its own OAuth or subscription.",
});

/** Printed when both tools are present. Never blocks the switch. */
export const HARNESSES_WARNING =
  "kong-harnesses is installed and also rewrites Claude Code settings. " +
  "Both tools can overwrite each other; the last switch wins.";

/**
 * Parse `official`, `anthropic`, or `<env>/<model>`.
 *
 * The environment name cannot contain a slash, so the first slash is the
 * split even when the model name itself contains slashes (`bedrock/opus`).
 */
export function parseProfileRef(raw) {
  const text = String(raw ?? "").trim();
  if (!text) {
    return { ref: null, error: "No profile given. Use official or <env>/<model>." };
  }
  const lower = text.toLowerCase();
  if (lower === OFFICIAL_PROFILE_ID || lower === OFFICIAL_PROFILE_ALIAS) {
    return { ref: { ...OFFICIAL_PROFILE }, error: null };
  }
  const slash = text.indexOf("/");
  if (slash <= 0 || slash === text.length - 1) {
    return {
      ref: null,
      error:
        `"${text}" is not a profile id. Use official, anthropic, or <env>/<model> ` +
        "(model names may contain further slashes).",
    };
  }
  const envName = text.slice(0, slash);
  const model = text.slice(slash + 1);
  try {
    validateName(envName);
  } catch (cause) {
    return { ref: null, error: cause.message };
  }
  return {
    ref: {
      kind: "kong",
      id: `${envName}/${model}`,
      env: envName,
      model,
      label: model,
    },
    error: null,
  };
}

/**
 * Token stored inside `{ env, model }` and after the slash in the id.
 * When one environment has two models with the same name, use the catalogue
 * id so `use` can resolve it without guessing.
 */
export function modelSelector(profiles, profile) {
  const name = profile?.name;
  const dup = (profiles ?? []).filter((p) => p.name === name).length > 1;
  return dup ? profile.id : name;
}

/** Compact pointer written to state.json. */
export function storedPointer(ref) {
  if (!ref) return null;
  if (ref.kind === "official") return OFFICIAL_PROFILE_ID;
  return { env: ref.env, model: ref.model };
}

/** Turn a stored pointer back into a profile ref. Unknown shapes are null. */
export function normalizeActiveProfile(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "string") {
    const { ref } = parseProfileRef(raw);
    return ref;
  }
  if (typeof raw !== "object") return null;
  if (raw.kind === "official" || raw.id === OFFICIAL_PROFILE_ID) {
    return { ...OFFICIAL_PROFILE };
  }
  if (typeof raw.env === "string" && typeof raw.model === "string" && raw.env && raw.model) {
    return {
      kind: "kong",
      id: `${raw.env}/${raw.model}`,
      env: raw.env,
      model: raw.model,
      label: raw.label || raw.model,
    };
  }
  return null;
}

function formatsOf(profile) {
  const raw = profile?.formats ?? profile?.format;
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((f) => String(f ?? "").toLowerCase()).filter(Boolean);
}

/**
 * Official Claude, plus every cached model Claude Code can call.
 * OpenAI-only models stay off this list: v1 profiles are Claude Code modes.
 */
export function buildProfileRows(config, state) {
  const rows = [{ ...OFFICIAL_PROFILE }];
  for (const env of listEnvironments(config ?? { environments: {} })) {
    const profiles = environmentState(state ?? {}, env.name).profiles ?? [];
    const reachable = profiles.filter((p) => formatsOf(p).includes("anthropic"));
    const sorted = [...reachable].sort((a, b) =>
      String(a.displayName || a.name).localeCompare(String(b.displayName || b.name)),
    );
    for (const profile of sorted) {
      const model = modelSelector(profiles, profile);
      const label = profile.displayName || profile.name;
      rows.push({
        id: `${env.name}/${model}`,
        kind: "kong",
        env: env.name,
        model,
        name: profile.name,
        label,
        gateway: profile.gatewayName ?? null,
        baseUrl: profile.baseUrl ?? null,
        clientModelId: profile.clientModelId ?? profile.name,
        detail: [label, env.name, profile.gatewayName].filter(Boolean).join(" · "),
      });
    }
  }
  return rows;
}

function stripSlash(url) {
  return String(url ?? "").replace(/\/+$/, "");
}

function rowMatchesStatus(row, status) {
  if (row.kind !== "kong" || !status?.configured) return false;
  const model = status.model;
  if (!model) return false;
  const modelOk =
    model === row.clientModelId ||
    model === row.model ||
    model === row.name ||
    model === row.label;
  if (!modelOk) return false;
  if (!status.baseUrl || !row.baseUrl) return true;
  return stripSlash(status.baseUrl) === stripSlash(row.baseUrl);
}

/**
 * Which profile is in effect.
 *
 * Live Claude Code settings win over the stored pointer: keys present means
 * a Kong profile, keys absent means official. The pointer breaks a tie when
 * two environments publish the same model at the same URL.
 */
export function effectiveProfileId({ stored, claudeStatus, rows }) {
  if (claudeStatus?.configured) {
    const matches = (rows ?? []).filter((row) => rowMatchesStatus(row, claudeStatus));
    if (matches.length === 1) return matches[0].id;
    if (matches.length > 1) {
      const norm = normalizeActiveProfile(stored);
      const preferred = norm ? matches.find((row) => row.id === norm.id) : null;
      return (preferred ?? matches[0]).id;
    }
    const norm = normalizeActiveProfile(stored);
    if (norm?.kind === "kong") return norm.id;
    return null;
  }
  return OFFICIAL_PROFILE_ID;
}

export function withActiveFlag(rows, activeId) {
  return rows.map((row) => ({ ...row, active: row.id === activeId }));
}

export function toPublicProfile(row, { includeActive = true } = {}) {
  const pub = {
    id: row.id,
    kind: row.kind,
    label: row.label ?? (row.kind === "official" ? OFFICIAL_PROFILE.label : row.model),
    alias: row.alias ?? null,
    env: row.env ?? null,
    model: row.model ?? null,
    gateway: row.gateway ?? null,
    baseUrl: row.baseUrl ?? null,
  };
  if (includeActive) pub.active = Boolean(row.active);
  return pub;
}

export function activeProfilePayload(rows) {
  const row = rows.find((r) => r.active);
  if (!row) return null;
  return toPublicProfile(row, { includeActive: false });
}

export function formatProfileList(rows) {
  const active = rows.find((row) => row.active);
  const shown = rows.map((row) => ({
    mark: row.active ? "*" : " ",
    id: row.id,
    kind: row.kind,
    detail:
      row.kind === "official"
        ? "Official Claude — no gateway (alias anthropic)"
        : row.detail || row.label || "",
  }));
  const width = (key, header) =>
    Math.max(header.length, ...shown.map((row) => String(row[key]).length));
  const wId = width("id", "PROFILE");
  const wKind = width("kind", "KIND");
  let out = "Profiles for Claude Code — routing modes, not saved snapshots.\n\n";
  out += `   ${"PROFILE".padEnd(wId)}  ${"KIND".padEnd(wKind)}  DETAIL\n`;
  for (const row of shown) {
    out += `${row.mark}  ${row.id.padEnd(wId)}  ${row.kind.padEnd(wKind)}  ${row.detail}\n`;
  }
  out += `\nActive: ${active?.id ?? "none"}\n`;
  out += "\nSwitch with: kong-ai-switch profile use official\n";
  out += "         or: kong-ai-switch profile use <env>/<model>\n";
  return out;
}

function defaultBinaryDirs(home) {
  return ["/opt/homebrew/bin", "/usr/local/bin", path.join(home, ".local", "bin")];
}

async function safeStat(stat, file) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

function isDirectory(st) {
  return typeof st?.isDirectory === "function" ? st.isDirectory() : false;
}

/**
 * Detect kong-harnesses without shelling out.
 *
 * A config directory or an executable named `kong-harnesses` is enough.
 * Tests inject `stat` and `binaryDirs` so a developer machine that has the
 * tool installed does not change the result.
 */
export async function detectKongHarnesses({
  home = homedir(),
  pathEnv = process.env.PATH ?? "",
  platform = process.platform,
  stat = fsStat,
  binaryDirs,
} = {}) {
  const found = [];
  const configDirs = [path.join(home, ".kong-harnesses")];
  if (platform === "darwin") {
    configDirs.push(path.join(home, "Library", "Application Support", "kong-harnesses"));
  }
  for (const dir of configDirs) {
    const st = await safeStat(stat, dir);
    if (st && isDirectory(st)) found.push(dir);
  }

  const bins = [];
  const add = (dir) => {
    if (!dir || bins.includes(dir)) return;
    bins.push(dir);
  };
  for (const dir of binaryDirs ?? defaultBinaryDirs(home)) add(dir);
  for (const part of String(pathEnv).split(path.delimiter)) add(part);

  for (const dir of bins) {
    const bin = path.join(dir, "kong-harnesses");
    const st = await safeStat(stat, bin);
    if (!st || isDirectory(st)) continue;
    if (typeof st.mode === "number" && (st.mode & 0o111) === 0) continue;
    found.push(bin);
    break;
  }

  return { detected: found.length > 0, found };
}
