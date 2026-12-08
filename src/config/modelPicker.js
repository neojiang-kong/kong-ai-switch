/**
 * Publish Kong AI Models into Claude Code's `/model` picker.
 *
 * Claude Code v2.1.242+ reads a top-level `modelPicker` object from
 * ~/.claude/settings.json. Each row's `model` is sent verbatim on requests to
 * ANTHROPIC_BASE_URL, so every listed model must share that same data-plane
 * origin. Path-per-model gateways cannot be exposed this way — those still
 * need `kong-ai-switch use`.
 */

import { readSettings, writeSettings, claudeSettingsPath } from "./claude.js";

/** Normalize a data-plane origin for grouping/comparison. */
export function normalizeBaseUrl(url) {
  return String(url ?? "")
    .trim()
    .replace(/\/+$/, "");
}

/** Profiles Claude Code can call (anthropic format). */
export function claudeCodeProfiles(profiles) {
  return (profiles ?? []).filter((p) => {
    const formats = Array.isArray(p.formats) && p.formats.length ? p.formats : [p.format];
    if (formats.map((f) => String(f).toLowerCase()).includes("anthropic")) return true;
    return p.claudeCode?.ok === true;
  });
}

/**
 * Group Claude-reachable profiles by shared base URL.
 * `/model` can only list models that hit one ANTHROPIC_BASE_URL.
 */
export function groupProfilesByBaseUrl(profiles) {
  const groups = new Map();
  for (const profile of claudeCodeProfiles(profiles)) {
    const baseUrl = normalizeBaseUrl(profile.baseUrl);
    if (!baseUrl) continue;
    if (!groups.has(baseUrl)) groups.set(baseUrl, []);
    groups.get(baseUrl).push(profile);
  }
  return groups;
}

/**
 * Pick which base URL's models to publish.
 *
 * Prefer an explicit override, then the URL Claude Code already uses, then
 * the largest group (stable sort by URL when tied).
 */
export function selectPublishBaseUrl(profiles, { preferredBaseUrl, currentBaseUrl } = {}) {
  const groups = groupProfilesByBaseUrl(profiles);
  if (groups.size === 0) return { baseUrl: null, profiles: [], groups };

  const preferred = normalizeBaseUrl(preferredBaseUrl);
  if (preferred && groups.has(preferred)) {
    return { baseUrl: preferred, profiles: groups.get(preferred), groups };
  }

  const current = normalizeBaseUrl(currentBaseUrl);
  if (current && groups.has(current)) {
    return { baseUrl: current, profiles: groups.get(current), groups };
  }

  let bestUrl = null;
  let best = [];
  for (const [url, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (list.length > best.length) {
      bestUrl = url;
      best = list;
    }
  }
  return { baseUrl: bestUrl, profiles: best, groups };
}

/** Build Claude Code modelPicker.options rows from profiles. */
export function buildModelPickerOptions(profiles) {
  const seen = new Set();
  const options = [];
  const sorted = [...(profiles ?? [])].sort((a, b) =>
    String(a.displayName || a.name).localeCompare(String(b.displayName || b.name)),
  );
  for (const profile of sorted) {
    const model = profile.clientModelId || profile.name;
    if (!model || seen.has(model)) continue;
    seen.add(model);
    const label = profile.displayName || profile.name || model;
    const upstream = Array.isArray(profile.targets)
      ? profile.targets.map((t) => t.model).filter(Boolean).join(", ")
      : "";
    const option = { model, label };
    if (upstream && upstream !== model) option.description = upstream;
    options.push(option);
  }
  return options;
}

/**
 * Leftover single-model aliases from older Kong / cc-switch setups. When
 * `modelPicker.replaceBuiltInOptions` is on, these override or hide the
 * published list in Claude Code's `/model` UI.
 */
export const CONFLICTING_MODEL_PICKER_ENV_KEYS = [
  "ANTHROPIC_CUSTOM_MODEL_OPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_NAME",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
];

/** Drop known conflicting picker aliases from an env map (mutates). */
export function stripConflictingModelPickerEnv(env) {
  if (!env || typeof env !== "object") return env;
  for (const key of CONFLICTING_MODEL_PICKER_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

/**
 * Apply a modelPicker lineup onto Claude Code settings without touching
 * unrelated keys. Also aligns ANTHROPIC_BASE_URL when provided so `/model`
 * selections hit the right data plane.
 *
 * With `replaceBuiltInOptions`, removes leftover CUSTOM_/DEFAULT_* model
 * aliases that would otherwise hide the Kong list, and sets ANTHROPIC_MODEL
 * to the first published option when the current value is not in that list.
 */
export function applyModelPicker(
  settings,
  { options, baseUrl, replaceBuiltInOptions = true } = {},
) {
  const next = structuredClone(settings ?? {});
  const opts = Array.isArray(options) ? options : [];
  const replace = Boolean(replaceBuiltInOptions);
  next.modelPicker = {
    replaceBuiltInOptions: replace,
    options: opts,
  };

  const env = { ...(next.env ?? {}) };
  env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT = "1";
  const origin = normalizeBaseUrl(baseUrl);
  if (origin) env.ANTHROPIC_BASE_URL = origin;
  // Ensure a non-empty token so Claude Code does not fall back to Anthropic.
  if (!env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_CUSTOM_HEADERS) {
    env.ANTHROPIC_AUTH_TOKEN = "kong-ai-gateway";
  }

  if (replace) {
    stripConflictingModelPickerEnv(env);
    const models = new Set(opts.map((o) => o?.model).filter(Boolean));
    const current = env.ANTHROPIC_MODEL;
    if (models.size > 0 && (!current || !models.has(current))) {
      env.ANTHROPIC_MODEL = opts.find((o) => o?.model)?.model;
    }
  }

  next.env = env;
  return next;
}

/** Remove a previously published modelPicker block and conflicting aliases. */
export function clearModelPicker(settings) {
  const next = structuredClone(settings ?? {});
  delete next.modelPicker;
  if (next.env && typeof next.env === "object") {
    stripConflictingModelPickerEnv(next.env);
  }
  return next;
}

/**
 * Write modelPicker for the best shared base URL among profiles.
 * @returns summary of what was published
 */
export async function publishModelPicker(
  profiles,
  {
    file = claudeSettingsPath(),
    replaceBuiltInOptions = true,
    preferredBaseUrl,
  } = {},
) {
  const { settings, existed } = await readSettings(file);
  const currentBaseUrl = settings.env?.ANTHROPIC_BASE_URL ?? null;
  const selected = selectPublishBaseUrl(profiles, { preferredBaseUrl, currentBaseUrl });

  if (!selected.baseUrl || selected.profiles.length === 0) {
    const err = new Error(
      "No Claude Code–reachable models share a data-plane URL. " +
        "Sync anthropic-format models first, or use a gateway where several models share one base URL.",
    );
    err.code = "NO_PICKER_MODELS";
    throw err;
  }

  const options = buildModelPickerOptions(selected.profiles);
  const next = applyModelPicker(settings, {
    options,
    baseUrl: selected.baseUrl,
    replaceBuiltInOptions,
  });
  await writeSettings(next, file);

  const skippedGroups = [...selected.groups.entries()]
    .filter(([url]) => url !== selected.baseUrl)
    .map(([url, list]) => ({ baseUrl: url, count: list.length }));

  return {
    file,
    created: !existed,
    baseUrl: selected.baseUrl,
    replaceBuiltInOptions: Boolean(replaceBuiltInOptions),
    options,
    skippedGroups,
  };
}

export async function clearPublishedModelPicker({ file = claudeSettingsPath() } = {}) {
  const { settings, existed } = await readSettings(file);
  if (!existed || !settings.modelPicker) {
    return { file, cleared: false, existed };
  }
  await writeSettings(clearModelPicker(settings), file);
  return { file, cleared: true, existed };
}

export async function showPublishedModelPicker({ file = claudeSettingsPath() } = {}) {
  const { settings, existed } = await readSettings(file);
  if (!existed) return { file, existed: false, modelPicker: null, baseUrl: null };
  return {
    file,
    existed: true,
    modelPicker: settings.modelPicker ?? null,
    baseUrl: settings.env?.ANTHROPIC_BASE_URL ?? null,
  };
}
