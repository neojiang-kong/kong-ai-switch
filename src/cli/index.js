#!/usr/bin/env node
/**
 * kong-ai-switch — point Claude Code at models served by Kong AI Gateway 2.0.
 *
 * Built for engineers who move between Konnect orgs: your own, a shared demo
 * org, and whichever customer you are with today. Each is a named
 * environment holding its region, data plane address and token, so switching
 * is `env use <name>` rather than re-exporting shell variables.
 */

import process from "node:process";
import { homedir } from "node:os";
import { readFile, writeFile } from "node:fs/promises";
import { KongAiGatewayClient, KongApiError, KONNECT_REGIONS, fetchOrganization, slugifyEnvironmentName } from "../kong/client.js";
import { buildProfiles, gatewayOrigin } from "../kong/models.js";
import { authWithKind, AUTH_KIND } from "../kong/auth.js";
import {
  readState,
  writeState,
  resolveProfile,
  environmentState,
  putEnvironmentState,
  dropEnvironmentState,
  putActiveProfile,
  activeProfileOf,
} from "../config/store.js";
import {
  readConfig,
  writeConfig,
  putEnvironment,
  removeEnvironment,
  putAttribution,
  setActive,
  listEnvironments,
  resolveEnvironment,
  toShareable,
  fromShareable,
  ConfigError,
  configPath,
} from "../config/environments.js";
import {
  resolveToken,
  setToken,
  deleteToken,
  setModelCredential,
  getModelCredential,
  deleteModelCredential,
  setDefaultCredential,
  getDefaultCredential,
  deleteDefaultCredential,
  resolveModelCredential,
  BACKEND,
} from "../config/secrets.js";
import { switchTo, currentTarget, claudeSettingsPath } from "../config/claude.js";
import {
  publishModelPicker,
  clearPublishedModelPicker,
  showPublishedModelPicker,
} from "../config/modelPicker.js";
import {
  listAgents,
  getAgent,
  applyToAgent,
  agentStatus,
  agentsForModel,
  applyClaudeAttribution,
  applyCodexAttribution,
  claudeCredentialHeader,
  detectInstall,
  describeAgent,
  applyOfficialClaude,
  formatAgentsTable,
  notSwitchableMessage,
  probeCodexResponsesSupport,
  codexResponsesUnsupportedMessage,
  codexBaseUrl,
} from "../config/agents.js";
import {
  ATTRIBUTION_AGENTS,
  ATTRIBUTION_AGENT_IDS,
  AttributionError,
  CODEX_BRANCH_ENV,
  SCM_PROVIDERS,
  describeAttribution,
  normalizeAttribution,
  normalizeStoredAttribution,
  parseHeaderLine,
  putAgentAttribution,
  readAgentAttribution,
  validateHeaderName,
} from "../config/attribution.js";
import {
  PROFILE_AGENT,
  HARNESSES_WARNING,
  activeProfilePayload,
  buildProfileRows,
  detectKongHarnesses,
  effectiveProfileId,
  formatProfileList,
  modelSelector,
  parseProfileRef,
  toPublicProfile,
  withActiveFlag,
} from "../config/profiles.js";

const USAGE = `kong-ai-switch — switch Claude Code between Kong AI Gateway models

Environments:
  kong-ai-switch env add <name> --region <r> [--proxy-url <url>] [--token <pat>]
  kong-ai-switch env list
  kong-ai-switch env use <name>
  kong-ai-switch env show [<name>]
  kong-ai-switch env set <name> [--region <r>] [--proxy-url <url>] [--token <pat>]
  kong-ai-switch env remove <name>
  kong-ai-switch env export <name> [--out <file>]     share without credentials
  kong-ai-switch env import <file> [--name <name>]

Models:
  kong-ai-switch discover --token <pat> [--region <r>]  find gateways from a token
  kong-ai-switch sync [--env <name>] [--gateway <id>]
  kong-ai-switch list [--env <name>] [--all] [--json]
  kong-ai-switch use <model> [--env <name>] [--agent <a,b>] [--token <t>] [--auth <kind>]
                       [--oidc-client-id <id>]
                       [--desktop-credential-mode static|interactive]
                       [--desktop-model-discovery true|false]
                       [--desktop-trailing-slash true|false]
                       [--desktop-label-override true|false]
                       [--oidc-scopes <s>] [--oidc-redirect-port <n>]
                       [--oidc-bearer-token-type access_token|id_token]
                       [--oidc-append-offline-access true|false]
                       [--oidc-auth-flow browser|broker]
  kong-ai-switch model-picker publish [--env <name>] [--replace-builtin true|false]
                       write Claude Code /model rows from synced anthropic models
  kong-ai-switch model-picker show [--json]
  kong-ai-switch model-picker clear
  kong-ai-switch credential set-default --token <key> [--env <name>] [--clear-overrides]
                       save one key for every model in the environment
  kong-ai-switch credential set <model> --token <key> [--env <name>]
                       per-model override (wins over the default)
  kong-ai-switch credential clear-default [--env <name>]
  kong-ai-switch credential clear <model> [--env <name>]
  kong-ai-switch credential show-default [--env <name>]
  kong-ai-switch credential show <model> [--env <name>]
  kong-ai-switch credential show [--env <name>]          default + overrides summary
  kong-ai-switch agents                                 which agents are installed, and where they point
  kong-ai-switch status
  kong-ai-switch profile list [--json]
                       Claude Code routing modes: official, or <env>/<model>
  kong-ai-switch profile use official|anthropic|<env>/<model> [--json]
                       activate a routing profile (not a settings snapshot)

Cost attribution (Claude Code or Codex, stored per environment and agent):
  kong-ai-switch attribution set [--agent claude-code|codex] [--env <name>]
                       [--project <p>] [--branch <name>|auto]
                       [--scm-provider github|gitlab|bitbucket|azure-devops|other]
                       [--repository <owner/repo>|auto]
                       [--header 'Name: value']... [--remove-header <Name>]...
                       [--clear-headers] [--hint-headers true|false]
                       [--enabled true|false]
  kong-ai-switch attribution show [--agent claude-code|codex] [--env <name>] [--json]
  kong-ai-switch attribution clear [--agent claude-code|codex] [--env <name>]
  --agent defaults to claude-code. Codex sends the repository and source control
  provider itself, so --scm-provider, --repository and --hint-headers are
  Claude Code only. Applied by "use --agent <agent>" (and immediately when that
  agent already points at this environment). "auto" reads git at launch via a
  shell wrapper: add the printed source line to ~/.zshrc.

Every model command takes --env to act on one environment without changing
the active one.

Profiles are Claude Code routing modes: "official" (no gateway) or
"<env>/<model>" (a Kong model). They are not saved settings snapshots and
not a Kong Harnesses fleet. "use" records the Kong profile it just applied.
If kong-harnesses is installed, switching warns and continues.

Environment variables (override the active environment):
  KONNECT_TOKEN       Konnect personal access token
  KONNECT_PROXY_URL   data plane address, e.g. http://localhost:8000
  KONG_AI_TOKEN       one-off credential for models behind an AI Auth Strategy

Auth kinds for --auth: key-auth, openid-connect
  key-auth            long-lived API key (stored in Keychain when saved)
  openid-connect      bearer token from your IdP (never stored; expires)

Regions: ${Object.keys(KONNECT_REGIONS).join(", ")}, or a full control plane URL
`;

/** Flags that may be given more than once; they collect into an array. */
const REPEATABLE_FLAGS = new Set(["header", "remove-header"]);

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positional = [];
  const setFlag = (key, value) => {
    if (REPEATABLE_FLAGS.has(key)) (flags[key] ??= []).push(value);
    else flags[key] = value;
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg.startsWith("--")) {
      // `--key=value` lets a value start with "--" or be empty unambiguously.
      const eq = arg.indexOf("=");
      if (eq > 2) {
        setFlag(arg.slice(2, eq), arg.slice(eq + 1));
        continue;
      }
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (next === undefined || next.startsWith("--")) setFlag(key, true);
      else {
        setFlag(key, next);
        i += 1;
      }
    } else positional.push(arg);
  }
  return { command, flags, positional };
}

class UserError extends Error {}

/**
 * Emit a machine-readable result and stop.
 *
 * The SwiftUI app drives this CLI rather than reimplementing the Kong logic,
 * so every command it calls needs a stable JSON shape. Human output stays on
 * stdout as prose; --json replaces it entirely so a parser never has to strip
 * decoration. Errors use the same envelope with ok:false, which means the app
 * can surface a real message instead of a generic failure.
 */
function emitJson(payload) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
}

/** Load config and pick the environment a model command should act on. */
async function activeEnvironment(flags) {
  const config = await readConfig();
  const env = resolveEnvironment(config, flags.env);
  return { config, env };
}

/**
 * Store a token in the best available place and report where it went.
 * Never claim keychain safety the platform did not actually provide.
 */
async function persistToken(name, token) {
  const backend = await setToken(name, token);
  return { backend, inFile: backend === BACKEND.FILE };
}

async function cmdEnvAdd(positional, flags) {
  const name = positional[0];
  if (!name) throw new UserError("Usage: kong-ai-switch env add <name> --region <region>");

  const config = await readConfig();
  if (config.environments[name] && !flags.force) {
    throw new UserError(`"${name}" already exists. Use "env set" to change it, or --force to replace.`);
  }

  const token = typeof flags.token === "string" ? flags.token : null;
  let stored = { backend: BACKEND.NONE, inFile: false };
  if (token) stored = await persistToken(name, token);

  const next = putEnvironment(config, {
    name,
    region: flags.region,
    proxyUrl: flags["proxy-url"],
    gateway: flags.gateway,
    description: typeof flags.description === "string" ? flags.description : undefined,
    organizationName:
      typeof flags["organization-name"] === "string" ? flags["organization-name"] : undefined,
    // Only keep the token in the file when no keychain took it.
    token: token && stored.inFile ? token : null,
  });
  await writeConfig(next);

  process.stdout.write(`Added environment "${name}".\n`);
  process.stdout.write(`  region     ${next.environments[name].region}\n`);
  process.stdout.write(`  proxy URL  ${next.environments[name].proxyUrl ?? "(not set)"}\n`);
  if (next.environments[name].organizationName) {
    process.stdout.write(`  org        ${next.environments[name].organizationName}\n`);
  }
  if (token) {
    process.stdout.write(
      stored.backend === BACKEND.KEYCHAIN
        ? "  token      stored in the macOS Keychain\n"
        : `  token      stored in ${configPath()} (owner-only; no keychain available)\n`,
    );
  }
  if (next.active === name) process.stdout.write(`\n"${name}" is now the active environment.\n`);
  if (!next.environments[name].proxyUrl) {
    process.stdout.write(
      "\nNo proxy URL set. AI Gateway data planes are self-managed, so one is usually needed:\n" +
        `  kong-ai-switch env set ${name} --proxy-url http://localhost:8000\n`,
    );
  }
}

async function cmdEnvSet(positional, flags) {
  const name = positional[0];
  if (!name) throw new UserError("Usage: kong-ai-switch env set <name> [--region r] [--proxy-url u]");

  const config = await readConfig();
  if (!config.environments[name]) {
    throw new UserError(`No environment named "${name}". Create it with "env add".`);
  }

  const token = typeof flags.token === "string" ? flags.token : null;
  let stored = { backend: BACKEND.NONE, inFile: false };
  if (token) stored = await persistToken(name, token);

  const next = putEnvironment(config, {
    name,
    region: flags.region,
    proxyUrl: flags["proxy-url"],
    gateway: flags.gateway,
    description: typeof flags.description === "string" ? flags.description : undefined,
    organizationName:
      typeof flags["organization-name"] === "string" ? flags["organization-name"] : undefined,
    token: token ? (stored.inFile ? token : null) : undefined,
  });
  await writeConfig(next);

  process.stdout.write(`Updated "${name}".\n`);
  const record = next.environments[name];
  process.stdout.write(`  region     ${record.region}\n`);
  process.stdout.write(`  proxy URL  ${record.proxyUrl ?? "(not set)"}\n`);
  if (record.organizationName) {
    process.stdout.write(`  org        ${record.organizationName}\n`);
  }
  if (token) {
    process.stdout.write(
      stored.backend === BACKEND.KEYCHAIN
        ? "  token      updated in the macOS Keychain\n"
        : `  token      stored in ${configPath()} (owner-only; no keychain available)\n`,
    );
  }
  process.stdout.write('\nRun "kong-ai-switch sync" to refresh models for this environment.\n');
}

async function cmdEnvList(flags = {}) {
  const config = await readConfig();
  const environments = listEnvironments(config);

  if (flags.json) {
    const state = await readState();
    const rows = [];
    for (const env of environments) {
      const { source } = await resolveToken(env);
      const entry = environmentState(state, env.name);
      rows.push({
        name: env.name,
        displayName: env.organizationName || env.description || env.name,
        organizationName: env.organizationName ?? null,
        region: env.region,
        proxyUrl: env.proxyUrl ?? null,
        gateway: env.gateway ?? null,
        description: env.description ?? null,
        active: config.active === env.name,
        tokenSource: source,
        hasToken: source !== BACKEND.NONE,
        modelCount: entry.profiles.length,
        syncedAt: entry.syncedAt,
      });
    }
    emitJson({ ok: true, active: config.active, environments: rows });
    return;
  }

  if (environments.length === 0) {
    process.stdout.write(
      "No environments defined.\n\n" +
        "  kong-ai-switch env add mine --region us --proxy-url http://localhost:8000\n",
    );
    return;
  }

  const state = await readState();
  const rows = [];
  for (const env of environments) {
    const { source } = await resolveToken(env);
    const entry = environmentState(state, env.name);
    rows.push({
      marker: config.active === env.name ? "*" : " ",
      name: env.name,
      region: env.region,
      proxy: env.proxyUrl ?? "(not set)",
      token: describeTokenSource(source),
      models: entry.profiles.length ? String(entry.profiles.length) : "not synced",
    });
  }

  const width = (key, header) => Math.max(...rows.map((r) => String(r[key]).length), header.length);
  const wName = width("name", "ENVIRONMENT");
  const wRegion = width("region", "REGION");
  const wProxy = width("proxy", "PROXY URL");
  const wToken = width("token", "TOKEN");

  process.stdout.write(
    `  ${"ENVIRONMENT".padEnd(wName)}  ${"REGION".padEnd(wRegion)}  ${"PROXY URL".padEnd(wProxy)}  ${"TOKEN".padEnd(wToken)}  MODELS\n`,
  );
  for (const r of rows) {
    process.stdout.write(
      `${r.marker} ${r.name.padEnd(wName)}  ${r.region.padEnd(wRegion)}  ${r.proxy.padEnd(wProxy)}  ${r.token.padEnd(wToken)}  ${r.models}\n`,
    );
  }
  process.stdout.write(`\n* is the active environment. Config: ${configPath()}\n`);
}

function describeTokenSource(source) {
  switch (source) {
    case "KONNECT_TOKEN":
      return "env var";
    case BACKEND.KEYCHAIN:
      return "keychain";
    case BACKEND.FILE:
      return "config file";
    default:
      return "missing";
  }
}

/** Normalise --auth to the kind strings this tool uses internally. */
function normalizeAuthKind(value) {
  if (typeof value !== "string") return null;
  const kind = value.trim().toLowerCase();
  if (kind === AUTH_KIND.KEY_AUTH || kind === "key-auth") return AUTH_KIND.KEY_AUTH;
  if (kind === AUTH_KIND.OIDC || kind === "oidc" || kind === "openid-connect") return AUTH_KIND.OIDC;
  throw new UserError(`Unknown auth kind "${value}". Use key-auth or openid-connect.`);
}

/** Parse Claude Desktop writer flags from `use` (defaults match a working export). */
function parseDesktopWriterFlags(flags) {
  const boolFlag = (name, fallback) => {
    const v = flags[name];
    if (v === undefined || v === null) return fallback;
    if (v === true || v === "true" || v === "1") return true;
    if (v === false || v === "false" || v === "0") return false;
    throw new UserError(`--${name} expects true or false (got "${v}").`);
  };

  let credentialMode;
  if (typeof flags["desktop-credential-mode"] === "string") {
    const mode = flags["desktop-credential-mode"].trim().toLowerCase();
    if (mode !== "static" && mode !== "interactive") {
      throw new UserError(
        `--desktop-credential-mode expects static or interactive (got "${mode}").`,
      );
    }
    credentialMode = mode;
  }

  const oidcScopes =
    typeof flags["oidc-scopes"] === "string" ? flags["oidc-scopes"] : undefined;
  let oidcRedirectPort;
  if (flags["oidc-redirect-port"] != null && flags["oidc-redirect-port"] !== true) {
    oidcRedirectPort = Number(flags["oidc-redirect-port"]);
    if (!Number.isFinite(oidcRedirectPort) || oidcRedirectPort <= 0) {
      throw new UserError("--oidc-redirect-port must be a positive port number.");
    }
  }
  let oidcBearerTokenType;
  if (typeof flags["oidc-bearer-token-type"] === "string") {
    const t = flags["oidc-bearer-token-type"].trim();
    if (t !== "access_token" && t !== "id_token") {
      throw new UserError(
        `--oidc-bearer-token-type expects access_token or id_token (got "${t}").`,
      );
    }
    oidcBearerTokenType = t;
  }
  let oidcAuthFlow;
  if (typeof flags["oidc-auth-flow"] === "string") {
    const f = flags["oidc-auth-flow"].trim();
    if (f !== "browser" && f !== "broker") {
      throw new UserError(`--oidc-auth-flow expects browser or broker (got "${f}").`);
    }
    oidcAuthFlow = f;
  }

  return {
    credentialMode,
    modelDiscoveryEnabled: boolFlag("desktop-model-discovery", undefined),
    trailingSlash: boolFlag("desktop-trailing-slash", undefined),
    includeLabelOverride: boolFlag("desktop-label-override", undefined),
    oidcScopes,
    oidcRedirectPort,
    oidcBearerTokenType,
    oidcAppendOfflineAccess: boolFlag("oidc-append-offline-access", undefined),
    oidcAuthFlow,
  };
}

async function resolveModelProfile(envName, modelName) {
  const state = await readState();
  const entry = environmentState(state, envName);
  const { profile, error } = resolveProfile(entry.profiles, modelName);
  if (error) throw new UserError(error);
  return profile;
}

async function clearModelCredentialOverrides(envName, profiles) {
  let cleared = 0;
  for (const profile of profiles ?? []) {
    if (await deleteModelCredential(envName, profile.name)) cleared += 1;
  }
  return cleared;
}

async function cmdCredentialSetDefault(flags) {
  const token = typeof flags.token === "string" ? flags.token : null;
  if (!token) {
    throw new UserError(
      "Usage: kong-ai-switch credential set-default --token <key> [--clear-overrides]",
    );
  }

  const { env } = await activeEnvironment(flags);
  const backend = await setDefaultCredential(env.name, token);
  let clearedOverrides = 0;
  if (flags["clear-overrides"] === true || flags["clear-overrides"] === "true") {
    const entry = environmentState(await readState(), env.name);
    clearedOverrides = await clearModelCredentialOverrides(env.name, entry.profiles);
  }

  if (flags.json) {
    emitJson({
      ok: true,
      environment: env.name,
      scope: "default",
      backend,
      clearedOverrides,
    });
    return;
  }

  process.stdout.write(
    backend === BACKEND.KEYCHAIN
      ? `Saved the default gateway key for "${env.name}" to your Keychain.\n`
      : `Saved the default gateway key for "${env.name}" in process memory (Keychain unavailable).\n`,
  );
  process.stdout.write(
    "Models without a per-model override will use this key. " +
      "Overwrite one model with: kong-ai-switch credential set <model> --token <other-key>\n",
  );
  if (clearedOverrides > 0) {
    process.stdout.write(`Cleared ${clearedOverrides} per-model override(s).\n`);
  }
}

async function cmdCredentialClearDefault(flags) {
  const { env } = await activeEnvironment(flags);
  const removed = await deleteDefaultCredential(env.name);
  if (flags.json) {
    emitJson({ ok: true, environment: env.name, scope: "default", removed });
    return;
  }
  process.stdout.write(
    removed
      ? `Removed the default gateway key for "${env.name}".\n`
      : `No default gateway key stored for "${env.name}".\n`,
  );
}

async function cmdCredentialShowDefault(flags) {
  const { env } = await activeEnvironment(flags);
  const stored = await getDefaultCredential(env.name);
  const fromEnv = Boolean(process.env.KONG_AI_TOKEN);
  if (flags.json) {
    emitJson({
      ok: true,
      environment: env.name,
      scope: "default",
      hasDefaultKey: Boolean(stored),
      hasEnvOverride: fromEnv,
    });
    return;
  }
  process.stdout.write(`default key (${env.name})\n`);
  process.stdout.write(stored ? "  stored   yes\n" : "  stored   no\n");
  if (fromEnv) process.stdout.write("  KONG_AI_TOKEN is set (overrides stored keys)\n");
}

async function cmdCredentialSet(positional, flags) {
  const modelName = positional[0];
  const token = typeof flags.token === "string" ? flags.token : null;
  if (!modelName) {
    throw new UserError(
      "Usage: kong-ai-switch credential set <model> --token <key>\n" +
        "   or: kong-ai-switch credential set-default --token <key>",
    );
  }
  if (!token) throw new UserError("Pass the API key with --token.");

  const { env } = await activeEnvironment(flags);
  const profile = await resolveModelProfile(env.name, modelName);
  const auth = profile.auth ?? { required: profile.requiresAuth };

  if (!auth.required) {
    throw new UserError(`"${profile.name}" does not require a credential.`);
  }
  if (!auth.strategies?.some((s) => s.storable)) {
    throw new UserError(
      `"${profile.name}" uses OIDC bearer tokens, which expire and are not stored.\n` +
        `Supply a fresh token when switching:\n` +
        `  kong-ai-switch use ${profile.name} --token <bearer-token> --auth openid-connect`,
    );
  }

  const backend = await setModelCredential(env.name, profile.name, token);
  if (flags.json) {
    emitJson({
      ok: true,
      environment: env.name,
      model: profile.name,
      scope: "model",
      backend,
    });
    return;
  }

  process.stdout.write(
    backend === BACKEND.KEYCHAIN
      ? `Saved a per-model override key for "${profile.name}" to your Keychain.\n`
      : `Saved a per-model override key for "${profile.name}" in process memory (Keychain unavailable).\n`,
  );
  process.stdout.write(
    "This key wins over the environment default. " +
      "Clear the override with: kong-ai-switch credential clear " +
      `${profile.name}\n`,
  );
}

async function cmdCredentialClear(positional, flags) {
  const modelName = positional[0];
  if (!modelName) {
    throw new UserError(
      "Usage: kong-ai-switch credential clear <model>\n" +
        "   or: kong-ai-switch credential clear-default",
    );
  }

  const { env } = await activeEnvironment(flags);
  const profile = await resolveModelProfile(env.name, modelName);
  await deleteModelCredential(env.name, profile.name);

  if (flags.json) {
    emitJson({ ok: true, environment: env.name, model: profile.name, scope: "model" });
    return;
  }
  process.stdout.write(
    `Removed the per-model override for "${profile.name}"` +
      ` (falls back to the environment default if set).\n`,
  );
}

async function cmdCredentialShow(positional, flags) {
  const modelName = positional[0];
  const { env } = await activeEnvironment(flags);
  const fromEnv = Boolean(process.env.KONG_AI_TOKEN);
  const hasDefault = Boolean(await getDefaultCredential(env.name));

  if (!modelName) {
    const entry = environmentState(await readState(), env.name);
    const overrides = [];
    for (const p of entry.profiles ?? []) {
      if (await getModelCredential(env.name, p.name)) overrides.push(p.name);
    }
    if (flags.json) {
      emitJson({
        ok: true,
        environment: env.name,
        hasDefaultKey: hasDefault,
        hasEnvOverride: fromEnv,
        modelOverrides: overrides,
      });
      return;
    }
    process.stdout.write(`credentials (${env.name})\n`);
    process.stdout.write(hasDefault ? "  default key     yes\n" : "  default key     no\n");
    process.stdout.write(
      overrides.length
        ? `  model overrides ${overrides.join(", ")}\n`
        : "  model overrides none\n",
    );
    if (fromEnv) process.stdout.write("  KONG_AI_TOKEN is set (overrides stored keys)\n");
    return;
  }

  const profile = await resolveModelProfile(env.name, modelName);
  const auth = profile.auth ?? { required: profile.requiresAuth };
  const stored = await getModelCredential(env.name, profile.name);
  const resolved = await resolveModelCredential(env.name, profile.name, {
    kind: auth.preferred?.kind,
  });

  if (flags.json) {
    emitJson({
      ok: true,
      environment: env.name,
      model: profile.name,
      required: auth.required,
      kind: auth.preferred?.kind ?? null,
      hasStoredKey: Boolean(stored),
      hasDefaultKey: hasDefault,
      hasEnvOverride: fromEnv,
      resolvedSource: resolved.source,
      strategies: auth.strategies ?? [],
    });
    return;
  }

  if (!auth.required) {
    process.stdout.write(`"${profile.name}" does not require a credential.\n`);
    return;
  }

  process.stdout.write(`${profile.name}\n`);
  process.stdout.write(stored ? "  model override yes\n" : "  model override no\n");
  process.stdout.write(hasDefault ? "  default key    yes\n" : "  default key    no\n");
  process.stdout.write(`  resolves from  ${resolved.source}\n`);
  if (fromEnv) process.stdout.write("  KONG_AI_TOKEN is set (overrides stored keys)\n");
  for (const s of auth.strategies ?? []) {
    process.stdout.write(
      `  ${s.displayName ?? s.name} (${s.type ?? s.kind}) — ${s.hint ?? ""}\n`.trimEnd() + "\n",
    );
  }
}

async function cmdCredential(positional, flags) {
  const [sub, ...rest] = positional;
  switch (sub) {
    case "set-default":
      return cmdCredentialSetDefault(flags);
    case "clear-default":
      return cmdCredentialClearDefault(flags);
    case "show-default":
      return cmdCredentialShowDefault(flags);
    case "set":
      return cmdCredentialSet(rest, flags);
    case "clear":
    case "rm":
      return cmdCredentialClear(rest, flags);
    case "show":
      return cmdCredentialShow(rest, flags);
    default:
      throw new UserError(
        `Unknown "credential" subcommand "${sub ?? ""}". Try: set-default, set, clear-default, clear, show-default, show.`,
      );
  }
}

function parseBoolFlag(flags, name) {
  const v = flags[name];
  if (v === undefined || v === null) return undefined;
  if (v === true || v === "true" || v === "1" || v === "on") return true;
  if (v === false || v === "false" || v === "0" || v === "off") return false;
  throw new UserError(`--${name} expects true or false (got "${v}").`);
}

function stringFlag(flags, name) {
  const v = flags[name];
  if (v === undefined) return undefined;
  if (v === true) throw new UserError(`--${name} needs a value (use --${name}="" to clear it).`);
  return String(v);
}

/** Codex stores the route with `/v1` appended; treat that as the same route. */
function sameBaseUrl(a, b) {
  const norm = (u) => String(u ?? "").replace(/\/+$/, "").replace(/\/v1$/i, "");
  return norm(a) === norm(b);
}

/**
 * When the agent already points at a model from this environment, rewrite
 * its headers now so a change takes effect without another switch.
 */
async function reapplyAttributionIfActive(envName, agentId, attribution, previous) {
  const status = await agentStatus(agentId).catch(() => null);
  if (!status?.configured) return { applied: false };
  const state = await readState();
  const profile = environmentState(state, envName).profiles.find(
    (p) =>
      (status.model === p.clientModelId || status.model === p.name) &&
      sameBaseUrl(status.baseUrl, p.baseUrl),
  );
  if (!profile) return { applied: false };
  const options = {
    attribution,
    previous,
    credentialHeader: claudeCredentialHeader(profile),
    environment: envName,
  };
  if (agentId === "codex") {
    const result = await applyCodexAttribution(options);
    return result.applied ? { applied: true, settingsFile: result.file } : { applied: false };
  }
  const result = await applyClaudeAttribution(options);
  return { applied: true, settingsFile: result.file };
}

function attributionAgentFlag(flags) {
  const value = flags.agent;
  if (value === undefined) return "claude-code";
  if (value === true || !ATTRIBUTION_AGENTS[value]) {
    throw new UserError(
      `Cost attribution supports --agent ${ATTRIBUTION_AGENT_IDS.join(" or ")}${value === true ? "" : ` (got "${value}")`}.`,
    );
  }
  return value;
}

/** Every agent's attribution for the JSON output; the top level stays one agent's. */
function attributionByAgent(stored) {
  return Object.fromEntries(
    ATTRIBUTION_AGENT_IDS.map((id) => {
      const info = describeAttribution(readAgentAttribution(stored, id), { agent: id });
      return [
        id,
        {
          enabled: info.attribution.enabled,
          attribution: info.attribution,
          preview: info.preview,
          hintHeaders: info.hintHeaders,
          tags: info.tags,
          needsWrapper: info.needsWrapper,
          wrapperFile: info.wrapperFile,
          sourceLine: info.sourceLine,
        },
      ];
    }),
  );
}

function attributionJson(envName, info, stored, extra = {}) {
  return {
    ok: true,
    environment: envName,
    scmProviders: SCM_PROVIDERS,
    ...info,
    ...extra,
    agents: attributionByAgent(stored),
  };
}

function printAttribution(envName, info) {
  const agent = ATTRIBUTION_AGENTS[info.agent];
  const a = info.attribution;
  const { autoSent, fromHeaders, additional } = info.tags;
  const out = (text = "") => process.stdout.write(`${text}\n`);
  const title = agent.id === "claude-code" ? "Cost attribution" : `${agent.name} cost attribution`;
  out(`${title} for "${envName}": ${a.enabled ? "enabled" : "disabled"}`);

  out(`\nSent by ${agent.name} automatically (${agent.name} sends these itself):`);
  const tagWidth = Math.max(...autoSent.map((t) => t.tag.length));
  for (const t of autoSent) {
    const note = t.needsHintHeaders ? (t.sent ? "via gateway hint headers" : "not sent: gateway hint headers off") : "";
    out(`  ${note ? t.tag.padEnd(tagWidth) : t.tag}${note ? `  ${note}` : ""}`);
  }
  if (agent.hintHeaders) {
    out(`  gateway hint headers: ${info.hintHeaders ? "on (CLAUDE_CODE_GATEWAY_HINT_HEADERS=1)" : "off"}`);
  }

  if (!a.enabled) {
    out(
      agent.id === "codex"
        ? "\nEnable the headers you add with: kong-ai-switch attribution set --agent codex --project <p> --branch auto"
        : "\nEnable the headers you add with: kong-ai-switch attribution set --scm-provider <p> --repository auto --branch auto",
    );
    return;
  }

  out("\nFrom the headers you add:");
  const nameWidth = Math.max(...fromHeaders.map((t) => t.tag.length));
  const headerWidth = Math.max(...fromHeaders.map((t) => t.header.length));
  for (const t of fromHeaders) {
    const value = t.source?.startsWith("git: ") ? `auto from ${t.source}` : (t.value ?? "(not set)");
    out(`  ${t.tag.padEnd(nameWidth)}  ${t.header.padEnd(headerWidth)}  ${value}`);
  }

  out("\nAdditional headers:");
  if (additional.length) {
    const width = Math.max(...additional.map((h) => h.header.length));
    for (const h of additional) out(`  ${h.header.padEnd(width)}  ${h.value}`);
  } else {
    out("  (none)");
  }

  if (info.preview) {
    out(
      agent.id === "codex"
        ? "\nHeaders (~/.codex/config.toml [model_providers.kong] http_headers / env_http_headers):"
        : "\nHeader block (ANTHROPIC_CUSTOM_HEADERS):",
    );
    for (const line of info.preview.split("\n")) out(`  ${line}`);
  }
  if (info.needsWrapper) {
    process.stdout.write(
      agent.id === "codex"
        ? "\nBranch comes from git when Codex starts, which config.toml cannot do.\n" +
            `config.toml maps ${CODEX_BRANCH_ENV} to the header (env_http_headers); a wrapper at\n` +
            `${info.wrapperFile} sets it per launch (rewritten on each Codex switch).\n` +
            "Add this line to ~/.zshrc (or ~/.bashrc), then open a new terminal:\n" +
            `  ${info.sourceLine}\n`
        : "\nRepository/branch come from git when Claude Code starts, which settings.json cannot do.\n" +
            `A wrapper at ${info.wrapperFile} adds them (rewritten on each Claude Code switch).\n` +
            "Add this line to ~/.zshrc (or ~/.bashrc), then open a new terminal:\n" +
            `  ${info.sourceLine}\n`,
    );
  }
}

async function cmdAttributionShow(flags) {
  const agentId = attributionAgentFlag(flags);
  const { env } = await activeEnvironment(flags);
  const info = describeAttribution(readAgentAttribution(env.attribution, agentId), { agent: agentId });
  if (flags.json) {
    emitJson(attributionJson(env.name, info, env.attribution));
    return;
  }
  printAttribution(env.name, info);
}

async function cmdAttributionSet(flags) {
  const agentId = attributionAgentFlag(flags);
  const agent = ATTRIBUTION_AGENTS[agentId];
  if (agentId === "codex") {
    const claudeOnly = [
      ["scm-provider", "the source control provider"],
      ["repository", "the repository"],
    ].find(([flag]) => flags[flag] !== undefined);
    if (claudeOnly) {
      throw new UserError(
        `Codex sends ${claudeOnly[1]} itself, so --${claudeOnly[0]} is not needed for Codex. ` +
          "Set --project and --branch instead.",
      );
    }
    if (flags["hint-headers"] !== undefined) {
      throw new UserError("--hint-headers is a Claude Code setting; Codex sends the request kind and agent type itself.");
    }
  }

  const { config, env } = await activeEnvironment(flags);
  const previous = readAgentAttribution(env.attribution, agentId);
  const draft = { ...previous, headers: [...previous.headers] };

  const project = stringFlag(flags, "project");
  if (project !== undefined) draft.project = project;
  const provider = stringFlag(flags, "scm-provider");
  if (provider !== undefined) draft.scmProvider = provider;
  const repository = stringFlag(flags, "repository");
  if (repository !== undefined) {
    draft.repositoryAuto = repository.trim().toLowerCase() === "auto";
    draft.repository = draft.repositoryAuto ? "" : repository;
  }
  const branch = stringFlag(flags, "branch");
  if (branch !== undefined) {
    draft.branchAuto = branch.trim().toLowerCase() === "auto";
    draft.branch = draft.branchAuto ? "" : branch;
  }

  try {
    if (flags["clear-headers"]) draft.headers = [];
    for (const name of flags["remove-header"] ?? []) {
      const lower = validateHeaderName(name).toLowerCase();
      draft.headers = draft.headers.filter((h) => h.name.toLowerCase() !== lower);
    }
    for (const line of flags.header ?? []) {
      if (line === true) throw new UserError("--header needs a value like 'Name: value'.");
      const header = parseHeaderLine(line);
      draft.headers = draft.headers.filter((h) => h.name.toLowerCase() !== header.name.toLowerCase());
      draft.headers.push(header);
    }
  } catch (cause) {
    if (cause instanceof AttributionError) throw new UserError(cause.message);
    throw cause;
  }

  const hint = parseBoolFlag(flags, "hint-headers");
  if (hint !== undefined) draft.hintHeaders = hint;
  draft.enabled = parseBoolFlag(flags, "enabled") ?? true;

  let record;
  try {
    record = normalizeAttribution(draft, agentId);
  } catch (cause) {
    if (cause instanceof AttributionError) throw new UserError(cause.message);
    throw cause;
  }

  const stored = putAgentAttribution(env.attribution, agentId, record);
  await writeConfig(putAttribution(config, env.name, stored));
  const reapplied = await reapplyAttributionIfActive(env.name, agentId, record, previous);
  const info = describeAttribution(record, { agent: agentId });

  if (flags.json) {
    emitJson(attributionJson(env.name, info, stored, reapplied));
    return;
  }
  printAttribution(env.name, info);
  process.stdout.write(
    reapplied.applied
      ? `\nUpdated ${reapplied.settingsFile}. Restart ${agent.name} for the change to take effect.\n`
      : `\nSaved. Applied on the next "kong-ai-switch use <model> --agent ${agentId}".\n`,
  );
}

async function cmdAttributionClear(flags) {
  const agentId = attributionAgentFlag(flags);
  const agent = ATTRIBUTION_AGENTS[agentId];
  const { config, env } = await activeEnvironment(flags);
  const previous = readAgentAttribution(env.attribution, agentId);
  const stored = putAgentAttribution(env.attribution, agentId, null);
  await writeConfig(putAttribution(config, env.name, stored));
  const reapplied = await reapplyAttributionIfActive(env.name, agentId, null, previous);

  if (flags.json) {
    const info = describeAttribution(readAgentAttribution(null, agentId), { agent: agentId });
    emitJson(attributionJson(env.name, info, stored, reapplied));
    return;
  }
  const scope = agentId === "claude-code" ? "" : ` for ${agent.name}`;
  process.stdout.write(`Removed cost attribution${scope} from "${env.name}".\n`);
  if (reapplied.applied) {
    process.stdout.write(`Updated ${reapplied.settingsFile}. Restart ${agent.name} for the change to take effect.\n`);
  }
}

async function cmdAttribution(positional, flags) {
  const [sub] = positional;
  switch (sub) {
    case "set":
      return cmdAttributionSet(flags);
    case "show":
    case undefined:
      return cmdAttributionShow(flags);
    case "clear":
    case "rm":
      return cmdAttributionClear(flags);
    default:
      throw new UserError(`Unknown "attribution" subcommand "${sub}". Try: set, show, clear.`);
  }
}

async function cmdEnvUse(positional) {
  const name = positional[0];
  if (!name) throw new UserError("Usage: kong-ai-switch env use <name>");

  const config = await readConfig();
  const next = setActive(config, name);
  await writeConfig(next);

  const env = next.environments[name];
  process.stdout.write(`Active environment is now "${name}".\n`);
  process.stdout.write(`  region     ${env.region}\n`);
  process.stdout.write(`  proxy URL  ${env.proxyUrl ?? "(not set)"}\n`);

  const state = await readState();
  const entry = environmentState(state, name);
  process.stdout.write(
    entry.profiles.length
      ? `\n${entry.profiles.length} model(s) cached. Run "kong-ai-switch list" to see them.\n`
      : '\nNo models cached yet. Run "kong-ai-switch sync".\n',
  );
}

async function cmdEnvShow(positional, flags) {
  const { config, env } = await activeEnvironment({ env: positional[0] ?? flags.env });
  const { source } = await resolveToken(env);
  const state = await readState();
  const entry = environmentState(state, env.name);

  process.stdout.write(`${env.name}${config.active === env.name ? "  (active)" : ""}\n`);
  if (env.description) process.stdout.write(`  ${env.description}\n`);
  process.stdout.write(`  region       ${env.region}\n`);
  process.stdout.write(`  proxy URL    ${env.proxyUrl ?? "(not set)"}\n`);
  if (env.gateway) process.stdout.write(`  gateway      ${env.gateway}\n`);
  process.stdout.write(`  token        ${describeTokenSource(source)}\n`);
  process.stdout.write(`  models       ${entry.profiles.length || "not synced"}\n`);
  if (entry.syncedAt) process.stdout.write(`  last synced  ${entry.syncedAt}\n`);
}

async function cmdEnvRemove(positional, flags) {
  const name = positional[0];
  if (!name) throw new UserError("Usage: kong-ai-switch env remove <name>");

  const config = await readConfig();
  if (!config.environments[name]) throw new UserError(`No environment named "${name}".`);

  const next = removeEnvironment(config, name);
  await writeConfig(next);
  await deleteToken(name);

  const state = await readState();
  await writeState(dropEnvironmentState(state, name));

  process.stdout.write(`Removed "${name}" and its cached models.\n`);
  if (next.active) process.stdout.write(`Active environment is now "${next.active}".\n`);
  else process.stdout.write("No environments remain.\n");

  // Say this plainly: we removed local config, not anything in Kong.
  process.stdout.write("\nThis changed local configuration only. Nothing in Konnect was modified.\n");
  void flags;
}

async function cmdEnvExport(positional, flags) {
  const name = positional[0];
  if (!name) throw new UserError("Usage: kong-ai-switch env export <name> [--out file]");

  const config = await readConfig();
  const env = config.environments[name];
  if (!env) throw new UserError(`No environment named "${name}".`);

  const body = JSON.stringify(toShareable(env), null, 2) + "\n";
  const out = typeof flags.out === "string" ? flags.out : null;

  if (out) {
    await writeFile(out, body, { encoding: "utf8", mode: 0o644 });
    process.stdout.write(`Wrote ${out}.\n`);
    process.stdout.write("No credentials are included; the recipient supplies their own token.\n");
  } else {
    process.stdout.write(body);
  }
}

async function cmdEnvImport(positional, flags) {
  const file = positional[0];
  if (!file) throw new UserError("Usage: kong-ai-switch env import <file> [--name <name>]");

  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (cause) {
    throw new UserError(`Could not read ${file}: ${cause.message}`);
  }

  const incoming = fromShareable(raw, { name: typeof flags.name === "string" ? flags.name : undefined });
  const config = await readConfig();
  if (config.environments[incoming.name] && !flags.force) {
    throw new UserError(
      `"${incoming.name}" already exists. Pass --name to import under a different name, or --force to replace.`,
    );
  }

  const token = typeof flags.token === "string" ? flags.token : null;
  let stored = { backend: BACKEND.NONE, inFile: false };
  if (token) stored = await persistToken(incoming.name, token);

  let next = putEnvironment(config, {
    ...incoming,
    token: token && stored.inFile ? token : null,
  });
  if (incoming.attribution) {
    next = putAttribution(next, incoming.name, normalizeStoredAttribution(incoming.attribution));
  }
  await writeConfig(next);

  process.stdout.write(`Imported environment "${incoming.name}".\n`);
  process.stdout.write(`  region     ${incoming.region}\n`);
  process.stdout.write(`  proxy URL  ${incoming.proxyUrl ?? "(not set)"}\n`);

  if (!token) {
    process.stdout.write(
      "\nNo token yet. Add yours before syncing:\n" +
        `  kong-ai-switch env set ${incoming.name} --token kpat_...\n`,
    );
  }
}

/**
 * Probe Konnect with nothing but a token and report what is there.
 *
 * This exists so a client can ask "what do I have?" before an environment
 * exists. It tries each region until one answers, and reports each gateway's
 * `proxy_urls` when the operator published them, so a UI can prefill the data
 * plane address instead of demanding it up front.
 *
 * AI Gateway data planes are self-managed, so `proxy_urls` is often absent.
 * That is reported honestly as needsProxyUrl rather than guessed at.
 */
async function cmdDiscover(flags) {
  const token = flags.token ?? process.env.KONNECT_TOKEN;
  if (!token) {
    throw new UserError(
      "A Konnect token is required.\n" +
        "Generate one at https://cloud.konghq.com/global/account/tokens, then pass --token.",
    );
  }

  // Search the region the caller named, else every region: an SE rarely
  // knows offhand which one a customer's org lives in.
  const regions = flags.region ? [flags.region] : Object.keys(KONNECT_REGIONS);
  const found = [];
  const errors = [];
  const organization = await fetchOrganization(token);

  for (const region of regions) {
    try {
      const client = new KongAiGatewayClient({ token, region });
      const gateways = await client.listGateways();
      for (const gateway of gateways) {
        const origin = gatewayOrigin(gateway);
        let modelCount = null;
        try {
          modelCount = (await client.listModels(gateway.id)).length;
        } catch {
          // A gateway we cannot read is still worth reporting.
        }
        found.push({
          id: gateway.id,
          name: gateway.name,
          displayName: gateway.display_name ?? gateway.name,
          region,
          deploymentType: gateway.deployment_type ?? null,
          proxyUrl: origin,
          needsProxyUrl: origin === null,
          modelCount,
        });
      }
    } catch (cause) {
      // 401 in one region just means the token is not for that region.
      if (!/\b401\b/.test(cause.message)) errors.push({ region, error: cause.message });
    }
  }

  if (flags.json) {
    emitJson({
      ok: true,
      organization: organization
        ? {
            id: organization.id,
            name: organization.name,
            suggestedEnvironmentName: slugifyEnvironmentName(organization.name),
          }
        : null,
      gateways: found,
      errors,
    });
    return;
  }

  if (found.length === 0) {
    throw new UserError(
      "No AI Gateways found for that token in any region.\n" +
        "Check the token is current, or create a gateway with:\n" +
        "  curl -Ls https://get.konghq.com/ai | bash -s -- -k $KONNECT_TOKEN",
    );
  }

  if (organization?.name) {
    process.stdout.write(`Organization: ${organization.name}\n`);
  }
  process.stdout.write(`Found ${found.length} AI Gateway(s).\n\n`);
  for (const g of found) {
    process.stdout.write(`  ${g.displayName}\n`);
    process.stdout.write(`    region     ${g.region}\n`);
    process.stdout.write(`    proxy URL  ${g.proxyUrl ?? "(not published; you must supply it)"}\n`);
    if (g.modelCount !== null) process.stdout.write(`    models     ${g.modelCount}\n`);
  }
}

async function cmdSync(flags) {
  const { env } = await activeEnvironment(flags);
  const { token, source } = await resolveToken(env);

  if (!token) {
    throw new UserError(
      `No Konnect token for environment "${env.name}".\n` +
        "Generate one at https://cloud.konghq.com/global/account/tokens then:\n" +
        `  kong-ai-switch env set ${env.name} --token kpat_...`,
    );
  }

  const client = new KongAiGatewayClient({ token, region: env.region });
  process.stderr.write(`Syncing "${env.name}" from ${client.baseUrl} (token: ${describeTokenSource(source)}) ...\n`);

  // Keep the environment labelled by Konnect org name (not gateway slug).
  const organization = await fetchOrganization(token);
  if (organization?.name && organization.name !== env.organizationName) {
    const config = await readConfig();
    await writeConfig(
      putEnvironment(config, { name: env.name, organizationName: organization.name }),
    );
    env.organizationName = organization.name;
  }

  let gateways = await client.listGateways();
  const gatewayFilter = flags.gateway ?? env.gateway;
  if (gatewayFilter) {
    gateways = gateways.filter((g) => g.id === gatewayFilter || g.name === gatewayFilter);
    if (gateways.length === 0) {
      throw new UserError(`No AI Gateway matched "${gatewayFilter}" in region ${env.region}.`);
    }
  }

  if (gateways.length === 0) {
    throw new UserError(
      `No AI Gateways found in region "${env.region}".\n` +
        "If the gateway is in another region, update the environment:\n" +
        `  kong-ai-switch env set ${env.name} --region eu\n` +
        "Or create one with:\n" +
        "  curl -Ls https://get.konghq.com/ai | bash -s -- -k $KONNECT_TOKEN",
    );
  }

  // Per-gateway data plane: each AI Gateway may publish its own proxy_urls.
  // A forced --proxy-url / KONNECT_PROXY_URL still overrides everything.
  // env.proxyUrl is only the fallback when a gateway has nothing published.
  const forced = flags["proxy-url"] ?? process.env.KONNECT_PROXY_URL ?? null;
  const profiles = [];
  const skipped = [];
  const summaries = [];
  const gatewayRows = [];

  for (const gateway of gateways) {
    let models;
    try {
      models = await client.listModels(gateway.id);
    } catch (cause) {
      // One unreadable gateway should not sink the whole sync.
      summaries.push(`  ${gateway.display_name ?? gateway.name}: could not read models (${cause.message})`);
      continue;
    }
    // Auth strategies are referenced by name from each model, so fetch them
    // once per gateway to describe how a client should authenticate.
    let strategiesByName = new Map();
    try {
      const strategies = await client.listAuthStrategies(gateway.id);
      strategiesByName = new Map(strategies.map((s) => [s.name, s]));
    } catch {
      // A gateway whose strategies we cannot read still yields usable models;
      // they are just reported as needing auth, without the detail.
    }

    const origin = forced ?? gatewayOrigin(gateway) ?? env.proxyUrl ?? undefined;
    const built = buildProfiles(models, gateway, { origin, strategiesByName });
    profiles.push(...built.profiles);
    skipped.push(...built.skipped);
    gatewayRows.push({
      id: gateway.id,
      name: gateway.name,
      displayName: gateway.display_name ?? gateway.name,
      deploymentType: gateway.deployment_type ?? null,
      proxyUrls: gateway.proxy_urls ?? [],
      proxyUrl: origin ?? null,
    });
    summaries.push(
      `  ${gateway.display_name ?? gateway.name}: ${built.profiles.length} usable, ${built.skipped.length} skipped` +
        (origin ? ` @ ${origin}` : ""),
    );
  }

  const state = await readState();
  await writeState(
    putEnvironmentState(state, env.name, {
      syncedAt: new Date().toISOString(),
      region: env.region,
      gateways: gatewayRows,
      profiles,
      current: environmentState(state, env.name).current,
    }),
  );

  if (flags.json) {
    emitJson({
      ok: true,
      environment: env.name,
      gatewayCount: gateways.length,
      modelCount: profiles.length,
      skipped: skipped.map((s) => ({ name: s.name, reason: s.reason })),
    });
    return;
  }

  process.stdout.write(`Synced ${profiles.length} model(s) from ${gateways.length} gateway(s).\n`);
  for (const line of summaries) process.stdout.write(line + "\n");

  if (skipped.length > 0) {
    process.stdout.write("\nSkipped:\n");
    for (const s of skipped) process.stdout.write(`  ${s.name} — ${s.reason}\n`);
  }

  if (profiles.length === 0) {
    process.stdout.write(
      '\nNo switchable models. A model needs the "generate" capability, and the gateway needs a reachable proxy URL.\n',
    );
  }
}

function boolFlag(flags, name, fallback) {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  if (raw === true || raw === "true" || raw === "1" || raw === "yes") return true;
  if (raw === false || raw === "false" || raw === "0" || raw === "no") return false;
  throw new UserError(`--${name} expects true or false, got "${raw}".`);
}

/**
 * Publish synced Kong models into Claude Code's `/model` picker (modelPicker).
 * Only models that share one ANTHROPIC_BASE_URL can appear together.
 */
async function cmdModelPicker(positional, flags) {
  const sub = positional[0];
  if (!sub || sub === "help") {
    throw new UserError('Usage: kong-ai-switch model-picker publish|show|clear [--env <name>]');
  }

  if (sub === "show") {
    const result = await showPublishedModelPicker();
    if (flags.json) {
      emitJson({ ok: true, ...result });
      return;
    }
    if (!result.modelPicker) {
      process.stdout.write("No modelPicker published in Claude Code settings yet.\n");
      return;
    }
    const options = result.modelPicker.options ?? [];
    process.stdout.write(
      `Claude Code /model (${options.length} row(s)` +
        `${result.modelPicker.replaceBuiltInOptions ? ", replace built-in" : ""})\n` +
        `Base URL: ${result.baseUrl ?? "—"}\n`,
    );
    for (const row of options) {
      process.stdout.write(`  ${row.label ?? row.model}  ${row.model}\n`);
    }
    return;
  }

  if (sub === "clear") {
    const result = await clearPublishedModelPicker();
    if (flags.json) {
      emitJson({ ok: true, ...result });
      return;
    }
    process.stdout.write(
      result.cleared
        ? `Cleared modelPicker from ${result.file}\n`
        : `No modelPicker to clear in ${result.file}\n`,
    );
    return;
  }

  if (sub !== "publish") {
    throw new UserError(
      `Unknown "model-picker" subcommand "${sub}". Try: publish, show, clear.`,
    );
  }

  const { env } = await activeEnvironment(flags);
  const state = await readState();
  const entry = environmentState(state, env.name);
  if (!entry.profiles.length) {
    throw new UserError(`No models cached for "${env.name}". Run "kong-ai-switch sync" first.`);
  }

  const replaceBuiltInOptions = boolFlag(flags, "replace-builtin", true);
  let preferredBaseUrl = typeof flags["base-url"] === "string" ? flags["base-url"] : undefined;
  if (flags.gateway) {
    const needle = String(flags.gateway);
    const gateway = (entry.gateways ?? []).find(
      (g) => g.id === needle || g.name === needle || g.displayName === needle,
    );
    const onGateway = entry.profiles.filter(
      (p) => p.gatewayId === gateway?.id || p.gatewayName === gateway?.displayName || p.gatewayName === gateway?.name,
    );
    if (gateway && onGateway.length) {
      preferredBaseUrl = preferredBaseUrl ?? onGateway[0].baseUrl;
    }
  }

  let result;
  try {
    result = await publishModelPicker(entry.profiles, {
      replaceBuiltInOptions,
      preferredBaseUrl,
    });
  } catch (cause) {
    if (cause?.code === "NO_PICKER_MODELS") throw new UserError(cause.message);
    throw cause;
  }

  if (flags.json) {
    emitJson({
      ok: true,
      environment: env.name,
      file: result.file,
      baseUrl: result.baseUrl,
      replaceBuiltInOptions: result.replaceBuiltInOptions,
      count: result.options.length,
      options: result.options,
      skippedGroups: result.skippedGroups,
    });
    return;
  }

  process.stdout.write(
    `Published ${result.options.length} model(s) to Claude Code /model\n` +
      `  file     ${result.file}\n` +
      `  base URL ${result.baseUrl}\n` +
      `  built-in ${result.replaceBuiltInOptions ? "replaced" : "kept (Kong rows appended)"}\n`,
  );
  for (const row of result.options) {
    process.stdout.write(`  • ${row.label} (${row.model})\n`);
  }
  if (result.skippedGroups.length) {
    process.stdout.write(
      `\nSkipped ${result.skippedGroups.length} other base URL group(s) ` +
        `(Claude Code can only use one ANTHROPIC_BASE_URL at a time):\n`,
    );
    for (const g of result.skippedGroups) {
      process.stdout.write(`  ${g.count} model(s) @ ${g.baseUrl}\n`);
    }
  }
  process.stdout.write("\nRestart Claude Code (or start a new session), then run /model.\n");
}

async function cmdList(flags) {
  const { env } = await activeEnvironment(flags);
  const state = await readState();
  const entry = environmentState(state, env.name);

  const active = await currentTarget();
  const targetAgent = typeof flags.agent === "string" ? flags.agent.split(",")[0].trim() : "claude-code";
  let agentFormats = ["anthropic"];
  try {
    agentFormats = getAgent(targetAgent).formats;
  } catch (cause) {
    if (flags.json) throw new UserError(cause.message);
  }

  // Active model is per agent: Claude Code's settings must not decide whether
  // Codex's radio button is filled.
  const agentPointed = await agentStatus(targetAgent).catch(() => null);

  const profileFormats = (p) => p.formats ?? [p.format];
  const usable = entry.profiles.filter((p) =>
    profileFormats(p).some((f) => agentFormats.includes(f)),
  );
  const incompatible = entry.profiles.filter((p) =>
    !profileFormats(p).some((f) => agentFormats.includes(f)),
  );
  const shown = flags.all ? entry.profiles : usable;

  function isActiveForAgent(p) {
    if (agentPointed?.configured && agentPointed.model) {
      const modelMatch =
        agentPointed.model === p.clientModelId || agentPointed.model === p.name;
      if (!modelMatch) return false;
      if (agentPointed.baseUrl) {
        return (
          agentPointed.baseUrl === p.baseUrl ||
          agentPointed.baseUrl.startsWith(p.baseUrl) ||
          p.baseUrl.startsWith(agentPointed.baseUrl)
        );
      }
      return true;
    }
    return Boolean(active && active.baseUrl === p.baseUrl && active.model === p.clientModelId);
  }

  if (flags.json) {
    // Always return every profile. The menu bar app filters by selected agent
    // client-side; filtering here left Codex with "0 models" after a Claude
    // Code refresh, so the user could not switch to anything else.
    const hasDefaultKey = Boolean(await getDefaultCredential(env.name));
    const rows = await Promise.all(
      entry.profiles.map(async (p) => {
        const storable = p.auth?.strategies?.some((s) => s.storable) ?? false;
        const hasModelKey = Boolean(await getModelCredential(env.name, p.name));
        const hasCredential = storable && (hasModelKey || hasDefaultKey);
        return {
          ...p,
          active: isActiveForAgent(p),
          hasCredential: storable ? hasCredential : null,
          hasModelCredential: storable ? hasModelKey : null,
          hasDefaultCredential: storable ? hasDefaultKey : null,
        };
      }),
    );
    emitJson({
      ok: true,
      environment: env.name,
      syncedAt: entry.syncedAt,
      agent: targetAgent,
      totalCount: entry.profiles.length,
      hiddenCount: incompatible.length,
      gateways: (entry.gateways ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        displayName: g.displayName ?? g.name,
        deploymentType: g.deploymentType ?? null,
        proxyUrl: g.proxyUrl ?? null,
      })),
      profiles: rows,
    });
    return;
  }

  if (entry.profiles.length === 0) {
    process.stdout.write(`No models cached for "${env.name}". Run "kong-ai-switch sync" first.\n`);
    return;
  }

  // Usability is per agent: an openai-format model is unusable from Claude
  // Code but is exactly what Codex needs, so filter by the agent in question.
  let agentName;
  try {
    const agent = getAgent(targetAgent);
    agentName = agent.name;
  } catch (cause) {
    throw new UserError(cause.message);
  }

  if (shown.length === 0) {
    process.stdout.write("No models Claude Code can use.\n");
    if (incompatible.length > 0) {
      process.stdout.write(`${incompatible.length} model(s) serve another format. Use --all to see them.\n`);
    }
    return;
  }

  const rows = shown.map((p) => {
    const isActive = active && active.baseUrl === p.baseUrl && active.model === p.clientModelId;
    const upstream = p.targets.map((t) => t.model).filter(Boolean).join(", ");
    return {
      marker: isActive ? "*" : " ",
      name: p.name,
      format: (p.formats ?? [p.format]).join("/"),
      upstream: upstream || "—",
      gateway: p.gatewayName,
    };
  });

  const width = (key, header) => Math.max(...rows.map((r) => String(r[key]).length), header.length);
  const wName = width("name", "MODEL");
  const wFormat = width("format", "FORMAT");
  const wUpstream = width("upstream", "UPSTREAM");

  process.stdout.write(`Environment: ${env.name}   Agent: ${agentName}\n\n`);
  process.stdout.write(
    `  ${"MODEL".padEnd(wName)}  ${"FORMAT".padEnd(wFormat)}  ${"UPSTREAM".padEnd(wUpstream)}  GATEWAY\n`,
  );
  for (const r of rows) {
    process.stdout.write(
      `${r.marker} ${r.name.padEnd(wName)}  ${r.format.padEnd(wFormat)}  ${String(r.upstream).padEnd(wUpstream)}  ${r.gateway}\n`,
    );
  }

  if (flags.verbose) {
    process.stdout.write("\nEndpoints:\n");
    for (const p of shown) {
      process.stdout.write(`  ${p.name}: ${p.endpoint}${p.requiresAuth ? "  (auth required)" : ""}\n`);
    }
  }

  if (!flags.all && incompatible.length > 0) {
    process.stdout.write(
      `\n${incompatible.length} model(s) hidden: ${agentName} cannot call them. Use --all for details.\n`,
    );
  } else if (flags.all && incompatible.length > 0) {
    process.stdout.write(`\nNot usable from ${agentName}:\n`);
    for (const p of incompatible) {
      process.stdout.write(
        `  ${p.name} — serves the "${(p.formats ?? [p.format]).join("/")}" format; ${agentName} speaks ${agentFormats.join("/")}.\n`,
      );
    }
  }

  if (entry.syncedAt) process.stdout.write(`\nLast synced ${entry.syncedAt}\n`);
}

async function cmdUse(positional, flags) {
  // Refuse unknown and detected-only agents before reading an environment or
  // writing any file. A mixed list must not half-apply.
  const requestedAgents = flags.agent
    ? String(flags.agent).split(",").map((a) => a.trim()).filter(Boolean)
    : ["claude-code"];
  const resolvedAgents = [];
  for (const agentId of requestedAgents) {
    let agent;
    try {
      agent = getAgent(agentId);
    } catch (cause) {
      throw new UserError(cause.message);
    }
    if (agent.switchable === false) {
      throw new UserError(notSwitchableMessage(agent));
    }
    resolvedAgents.push(agent);
  }

  const { env } = await activeEnvironment(flags);
  const state = await readState();
  const entry = environmentState(state, env.name);

  if (entry.profiles.length === 0) {
    throw new UserError(`No models cached for "${env.name}". Run "kong-ai-switch sync" first.`);
  }

  const { profile, error } = resolveProfile(entry.profiles, positional[0]);
  if (error) throw new UserError(error);

  // Check every requested agent against the model's format before writing
  // anything, so a two-agent switch cannot half-apply.
  for (const agent of resolvedAgents) {
    const modelFormats = profile.formats ?? [profile.format];
    if (!modelFormats.some((f) => agent.formats.includes(f))) {
      throw new UserError(
        `${agent.name} cannot call "${profile.name}": it serves the "${modelFormats.join("/")}" format, ` +
          `and ${agent.name} speaks ${agent.formats.join("/")}.\n` +
          `Switching would point ${agent.name} at an endpoint that returns 404.\n` +
          `To use this model from ${agent.name}, set the AI Model's formats[].type in Kong ` +
          `(Kong still translates to whatever upstream provider it targets).`,
      );
    }
  }

  // Codex only speaks /responses. Refuse chat-only data planes before rewrite.
  if (resolvedAgents.some((a) => a.id === "codex")) {
    const probe = await probeCodexResponsesSupport(profile.baseUrl);
    if (probe.supportsResponses === false) {
      throw new UserError(codexResponsesUnsupportedMessage(probe, { modelName: profile.name }));
    }
    if (probe.supportsResponses == null && probe.error && !flags.json) {
      process.stderr.write(
        `Warning: could not probe ${codexBaseUrl(profile.baseUrl)}/responses (${probe.error}). ` +
          `Codex needs the OpenAI Responses API; a chat-only gateway will 404.\n`,
      );
    }
  }

  // Resolve the gateway credential according to the model's strategy.
  const auth = profile.auth ?? { required: profile.requiresAuth };
  const explicit = typeof flags.token === "string" ? flags.token : undefined;
  const authKind = normalizeAuthKind(flags.auth) ?? auth.preferred?.kind;
  const effectiveAuth = authWithKind(auth, authKind) ?? auth;

  const desktopWriter = parseDesktopWriterFlags(flags);
  // Interactive Desktop OIDC needs no pasted token — Desktop runs PKCE.
  const desktopInteractive =
    requestedAgents.includes("claude-desktop") &&
    desktopWriter.credentialMode === "interactive" &&
    (effectiveAuth.preferred?.kind === "openid-connect" ||
      effectiveAuth.kind === "openid-connect");

  const { credential } = await resolveModelCredential(env.name, profile.name, {
    explicit,
    kind: authKind,
  });

  if (effectiveAuth.required && !credential && !desktopInteractive) {
    throw new UserError(describeMissingCredential(profile, effectiveAuth, env.name));
  }

  // Offer to remember a long-lived key so the next switch needs no flag.
  const shouldSave = flags.save !== false && flags.save !== "false";
  if (explicit && effectiveAuth.preferred?.storable && shouldSave) {
    const backend = await setModelCredential(env.name, profile.name, explicit);
    if (!flags.json) {
      process.stdout.write(
        backend === BACKEND.KEYCHAIN
          ? `Saved the key for "${profile.name}" to your Keychain.\n`
          : `Could not reach the Keychain; the key was used but not saved.\n`,
      );
    }
  }

  // Never pass a token into an interactive Desktop write (would mix modes).
  const token = desktopInteractive ? undefined : credential;
  const profileForAgent = authKind
    ? { ...profile, auth: effectiveAuth }
    : profile;
  const oidcClientId =
    typeof flags["oidc-client-id"] === "string" ? flags["oidc-client-id"] : undefined;

  const applied = [];
  for (const agent of resolvedAgents) {
    const agentId = agent.id;
    // Claude Desktop shares Claude Code's file; writing twice is wasted work.
    if (agent.sharesConfigWith && requestedAgents.includes(agent.sharesConfigWith)) continue;
    if (agent.switchable === false) continue;
    try {
      const desktopOpts =
        agentId === "claude-desktop"
          ? {
              credentialMode: desktopWriter.credentialMode,
              modelDiscoveryEnabled: desktopWriter.modelDiscoveryEnabled,
              trailingSlash: desktopWriter.trailingSlash,
              includeLabelOverride: desktopWriter.includeLabelOverride,
              oidcScopes: desktopWriter.oidcScopes,
              oidcRedirectPort: desktopWriter.oidcRedirectPort,
              oidcBearerTokenType: desktopWriter.oidcBearerTokenType,
              oidcAppendOfflineAccess: desktopWriter.oidcAppendOfflineAccess,
              oidcAuthFlow: desktopWriter.oidcAuthFlow,
            }
          : {};
      const attributionOpts = ATTRIBUTION_AGENTS[agentId]
        ? { attribution: readAgentAttribution(env.attribution, agentId), environment: env.name }
        : {};
      applied.push(
        await applyToAgent(agentId, profileForAgent, {
          token,
          authKind,
          clientId: oidcClientId,
          ...desktopOpts,
          ...attributionOpts,
        }),
      );
    } catch (cause) {
      throw new UserError(cause.message);
    }
  }

  const result = applied.find((a) => a.agent === "claude-code") ?? applied[0];
  if (
    profile.openaiReasoningWarning &&
    resolvedAgents.some(
      (a) => a.id === "claude-code" || a.id === "claude-desktop" || a.id === "antigravity",
    )
  ) {
    process.stderr.write(`Warning: ${profile.openaiReasoningWarning}\n`);
  }

  const attributionInfos = ATTRIBUTION_AGENT_IDS.filter((id) => applied.some((a) => a.agent === id)).map(
    (id) => describeAttribution(readAgentAttribution(env.attribution, id), { agent: id }),
  );
  const attributionInfo = attributionInfos[0] ?? null;

  // Claude Code profiles are routing modes. Recording happens only when this
  // switch actually rewrote Claude Code, so a Codex-only `use` leaves it.
  const claudeApplied = applied.some((a) => a.agent === "claude-code");
  const selector = claudeApplied ? modelSelector(entry.profiles, profile) : null;
  const activeProfile = selector
    ? {
        id: `${env.name}/${selector}`,
        kind: "kong",
        label: profile.displayName,
        alias: null,
        env: env.name,
        model: selector,
        gateway: profile.gatewayName ?? null,
        baseUrl: profile.baseUrl ?? null,
      }
    : null;
  let nextState = putEnvironmentState(state, env.name, { ...entry, current: profile.id });
  if (activeProfile) {
    nextState = putActiveProfile(nextState, PROFILE_AGENT, {
      env: env.name,
      model: selector,
    });
  }
  await writeState(nextState);
  const harnessesWarning =
    claudeApplied && (await detectKongHarnesses()).detected ? HARNESSES_WARNING : null;
  if (harnessesWarning) process.stderr.write(`Warning: ${harnessesWarning}\n`);

  if (flags.json) {
    emitJson({
      ok: true,
      environment: env.name,
      model: profile.name,
      displayName: profile.displayName,
      baseUrl: profile.baseUrl,
      clientModelId: profile.clientModelId,
      gateway: profile.gatewayName,
      settingsFile: result.file,
      created: result.created,
      agents: applied,
      ...(activeProfile ? { activeProfile } : {}),
      ...(harnessesWarning ? { harnessesWarning } : {}),
      attribution: attributionInfo
        ? {
            agent: attributionInfo.agent,
            enabled: attributionInfo.attribution.enabled,
            hintHeaders: attributionInfo.hintHeaders,
            preview: attributionInfo.preview,
            needsWrapper: attributionInfo.needsWrapper,
            wrapperFile: attributionInfo.wrapperFile,
            sourceLine: attributionInfo.sourceLine,
          }
        : null,
    });
    return;
  }

  const names = applied.map((a) => getAgent(a.agent).name).join(", ");
  process.stdout.write(`Switched ${names} to "${profile.displayName}".\n`);
  process.stdout.write(`  environment  ${env.name}\n`);
  if (activeProfile) process.stdout.write(`  profile      ${activeProfile.id}\n`);
  process.stdout.write(`  gateway      ${profile.gatewayName}\n`);
  process.stdout.write(`  base URL     ${profile.baseUrl}\n`);
  process.stdout.write(`  model        ${profile.clientModelId}\n`);
  if (profile.targets.length > 0) {
    const upstream = profile.targets.map((t) => `${t.model} via ${t.provider}`).join(", ");
    process.stdout.write(`  upstream     ${upstream}\n`);
  }
  process.stdout.write("\n");
  for (const a of applied) {
    process.stdout.write(`Wrote ${a.file}${a.created ? " (created)" : ""}.\n`);
    if (a.agent === "codex" && a.baseUrl) {
      process.stdout.write(`Codex base_url ${a.baseUrl} (calls ${a.baseUrl}/responses)\n`);
    }
    if (a.envFile) {
      process.stdout.write(`Wrote ${a.envFile}\n`);
      if (a.agent === "github-copilot") {
        process.stdout.write(`  source it before launching Copilot:  source ${a.envFile} && copilot\n`);
      }
    }
    if (a.cliFile) process.stdout.write(`Wrote ${a.cliFile}\n`);
    if (a.wrapperFile) process.stdout.write(`Wrote ${a.wrapperFile}\n`);
    if (a.shimFile) process.stdout.write(`Wrote ${a.shimFile}\n`);
    if (a.sourceLine) {
      if (a.shellRcInstalled) {
        const files = (a.shellRc ?? [])
          .filter((r) => r.action === "appended" || r.action === "created" || r.action === "updated")
          .map((r) => r.file);
        process.stdout.write(
          `Installed/updated agy PATH shim + wrapper block in ${files.join(", ")}. Open a new terminal.\n`,
        );
      } else if (a.shellRcAlready) {
        process.stdout.write(`agy PATH shim + wrapper block already present in shell rc.\n`);
      } else {
        process.stdout.write(
          `Add once to ~/.zshrc (or ~/.bashrc), then open a new terminal:\n  export PATH="$HOME/.kong-ai-switch/bin:$PATH"\n  ${a.sourceLine}\n`,
        );
      }
    }
    if (a.notice) process.stdout.write(`${a.notice}\n`);
  }
  for (const info of attributionInfos) {
    if (!info.attribution.enabled) continue;
    const count = info.headers.length + info.dynamicHeaders.length;
    const label = info.agent === "claude-code" ? "Cost attribution" : `${ATTRIBUTION_AGENTS[info.agent].name} cost attribution`;
    process.stdout.write(
      `${label}: ${count} header(s)${info.hintHeaders ? " + gateway hint headers" : ""} for "${env.name}".\n`,
    );
    if (info.needsWrapper) {
      process.stdout.write(
        `Wrote ${info.wrapperFile} (git-derived ${info.agent === "codex" ? "branch" : "repository/branch"}).\n` +
          `  add once to ~/.zshrc:  ${info.sourceLine}\n`,
      );
    }
  }
  process.stdout.write(`Restart ${names} for the change to take effect.\n`);
}

/**
 * Explain what credential a model needs, in terms of its actual strategy.
 *
 * "Auth required" is not actionable. A key-auth model needs a key the tool
 * can store; an OIDC model needs a bearer token that expires, which is a
 * different thing to ask for and worth saying so.
 */
function describeMissingCredential(profile, auth, envName) {
  const lines = [`"${profile.name}" requires a credential.`];

  const strategies = auth.strategies ?? [];
  if (strategies.length > 1) {
    lines.push("", `It accepts ${strategies.length} strategies:`);
    for (const s of strategies) {
      lines.push(`  ${s.displayName ?? s.name} (${s.type ?? "unknown"}) — ${s.hint ?? ""}`.trimEnd());
    }
  } else if (strategies.length === 1) {
    const s = strategies[0];
    lines.push("", `Strategy: ${s.displayName ?? s.name} (${s.type ?? "unknown"})`);
    if (s.hint) lines.push(s.hint);
  }

  const keyAuth = strategies.find((s) => s.kind === "key-auth");
  const oidc = strategies.find((s) => s.kind === "openid-connect");

  lines.push("");
  if (keyAuth) {
    lines.push("With an API key (saved to your Keychain for next time):");
    lines.push(`  kong-ai-switch use ${profile.name} --token <your-key>`);
  }
  if (oidc) {
    if (keyAuth) lines.push("");
    lines.push("With an OIDC bearer token (expires, so it is not stored):");
    if (oidc.issuer) lines.push(`  issuer: ${oidc.issuer}`);
    lines.push(`  KONG_AI_TOKEN=<bearer-token> kong-ai-switch use ${profile.name}`);
  }
  if (!keyAuth && !oidc) {
    lines.push(`  kong-ai-switch use ${profile.name} --token <credential>`);
  }

  void envName;
  return lines.join("\n");
}

/** List known coding agents, whether each is installed, and where switchable ones point. */
async function cmdAgents(flags = {}) {
  const home = homedir();
  const rows = [];
  for (const agent of listAgents()) {
    const status = await agentStatus(agent.id, { home });
    const install = await detectInstall(agent, { home });
    rows.push(describeAgent(agent, status, install));
  }

  if (flags.json) {
    emitJson({ ok: true, agents: rows });
    return;
  }

  process.stdout.write(formatAgentsTable(rows));
}

/** Official plus cached Kong profiles, with the one Claude Code is actually on. */
async function claudeProfileView() {
  const config = await readConfig();
  const state = await readState();
  const claudeStatus = await agentStatus(PROFILE_AGENT);
  const rows = buildProfileRows(config, state);
  const activeId = effectiveProfileId({
    stored: activeProfileOf(state, PROFILE_AGENT),
    claudeStatus,
    rows,
  });
  const marked = withActiveFlag(rows, activeId);
  return { state, marked, activeProfile: activeProfilePayload(marked) };
}

async function cmdStatus(flags = {}) {
  const active = await currentTarget();
  const { state, activeProfile } = await claudeProfileView();

  // Find which environment this came from, since settings.json does not say.
  let origin = null;
  if (active) {
    for (const [envName, entry] of Object.entries(state.environments ?? {})) {
      const match = (entry.profiles ?? []).find(
        (p) => p.baseUrl === active.baseUrl && p.clientModelId === active.model,
      );
      if (match) {
        origin = { environment: envName, gateway: match.gatewayName, model: match.name };
        break;
      }
    }
  }

  if (flags.json) {
    emitJson({
      ok: true,
      configured: Boolean(active),
      settingsFile: claudeSettingsPath(),
      baseUrl: active?.baseUrl ?? null,
      model: active?.model ?? null,
      hasToken: active?.hasToken ?? false,
      environment: origin?.environment ?? null,
      gateway: origin?.gateway ?? null,
      activeProfile,
    });
    return;
  }

  if (!active) {
    process.stdout.write(`Claude Code is not pointed at a gateway.\n(${claudeSettingsPath()})\n`);
    if (activeProfile) process.stdout.write(`profile   ${activeProfile.id}\n`);
    return;
  }

  process.stdout.write(`base URL  ${active.baseUrl ?? "(unset)"}\n`);
  process.stdout.write(`model     ${active.model ?? "(unset)"}\n`);
  process.stdout.write(`token     ${active.hasToken ? "set" : "not set"}\n`);
  if (activeProfile) process.stdout.write(`profile   ${activeProfile.id}\n`);
  if (origin) {
    process.stdout.write(`gateway   ${origin.gateway}\n`);
    process.stdout.write(`from      environment "${origin.environment}"\n`);
  } else if (active.baseUrl) {
    process.stdout.write("gateway   not a known Kong model (run sync to refresh)\n");
  }
}

/** v1 profiles are Claude Code only. Codex and Cursor stay on `use`. */
function assertClaudeProfileAgent(flags) {
  const raw = flags.agent;
  if (raw === undefined || raw === true) return PROFILE_AGENT;
  const agentId = String(raw).split(",")[0].trim();
  if (!agentId) {
    throw new UserError("Usage: kong-ai-switch profile use official|<env>/<model>");
  }
  if (agentId !== PROFILE_AGENT) {
    throw new UserError(
      `Named profiles in v1 are Claude Code routing modes only (got "${agentId}"). ` +
        "Codex and Cursor do not have an official profile yet.",
    );
  }
  return agentId;
}

/**
 * Activate the official profile: clear Switch-owned keys and record it.
 * There is no separate disconnect command.
 */
async function activateOfficial(flags = {}) {
  assertClaudeProfileAgent(flags);

  let result;
  try {
    result = await applyOfficialClaude(PROFILE_AGENT);
  } catch (cause) {
    throw new UserError(cause.message);
  }

  const state = await readState();
  await writeState(putActiveProfile(state, PROFILE_AGENT, "official"));

  const harnessesWarning = (await detectKongHarnesses()).detected ? HARNESSES_WARNING : null;
  if (harnessesWarning) process.stderr.write(`Warning: ${harnessesWarning}\n`);

  const activeProfile = {
    id: "official",
    kind: "official",
    label: "Official Claude",
    alias: "anthropic",
    env: null,
    model: null,
    gateway: null,
    baseUrl: null,
  };

  if (flags.json) {
    emitJson({
      ok: true,
      ...result,
      activeProfile,
      ...(harnessesWarning ? { harnessesWarning } : {}),
    });
    return;
  }

  if (!result.existed) {
    process.stdout.write(
      `Claude Code has no settings file yet (${result.file}).\n`,
    );
  } else if (!result.cleared) {
    process.stdout.write(
      `Claude Code is already on Official Claude (${result.file}).\n`,
    );
  } else {
    process.stdout.write(
      `Switched Claude Code to Official Claude (${result.file}).\n`,
    );
    if (result.clearedKeys.length) {
      process.stdout.write(`Cleared env: ${result.clearedKeys.join(", ")}\n`);
    }
    if (result.modelPickerCleared) {
      process.stdout.write("Cleared published modelPicker.\n");
    }
  }
  process.stdout.write("Active profile: official (Official Claude).\n");
  process.stdout.write(
    "Quit and reopen Claude Code so it picks up official Anthropic credentials.\n",
  );
}

async function cmdProfileList(flags = {}) {
  assertClaudeProfileAgent(flags);
  const { marked } = await claudeProfileView();
  const harnessesWarning = (await detectKongHarnesses()).detected ? HARNESSES_WARNING : null;
  if (harnessesWarning) process.stderr.write(`Warning: ${harnessesWarning}\n`);

  if (flags.json) {
    emitJson({
      ok: true,
      agent: PROFILE_AGENT,
      activeProfile: activeProfilePayload(marked),
      profiles: marked.map((row) => toPublicProfile(row)),
      ...(harnessesWarning ? { harnessesWarning } : {}),
    });
    return;
  }
  process.stdout.write(formatProfileList(marked));
}

async function cmdProfileUse(positional, flags) {
  assertClaudeProfileAgent(flags);
  const raw = positional[0];
  if (!raw) {
    throw new UserError("Usage: kong-ai-switch profile use official|<env>/<model>");
  }
  const { ref, error } = parseProfileRef(raw);
  if (error) throw new UserError(error);
  if (ref.kind === "official") return activateOfficial(flags);

  if (typeof flags.env === "string" && flags.env !== ref.env) {
    throw new UserError(
      `Profile "${ref.id}" is in environment "${ref.env}", not "${flags.env}".`,
    );
  }
  return cmdUse([ref.model], { ...flags, env: ref.env, agent: PROFILE_AGENT });
}

async function cmdProfile(positional, flags) {
  const [sub, ...rest] = positional;
  switch (sub) {
    case "list":
    case undefined:
      return cmdProfileList(flags);
    case "use":
      return cmdProfileUse(rest, flags);
    default:
      throw new UserError(
        `Unknown "profile" subcommand "${sub}". Try: list, use.`,
      );
  }
}

async function cmdEnv(positional, flags) {
  const [sub, ...rest] = positional;
  switch (sub) {
    case "add":
      return cmdEnvAdd(rest, flags);
    case "set":
      return cmdEnvSet(rest, flags);
    case "list":
    case undefined:
      return cmdEnvList(flags);
    case "use":
      return cmdEnvUse(rest);
    case "show":
      return cmdEnvShow(rest, flags);
    case "remove":
    case "rm":
      return cmdEnvRemove(rest, flags);
    case "export":
      return cmdEnvExport(rest, flags);
    case "import":
      return cmdEnvImport(rest, flags);
    default:
      throw new UserError(
        `Unknown "env" subcommand "${sub}". Try: add, set, list, use, show, remove, export, import.`,
      );
  }
}

async function main() {
  const { command, flags, positional } = parseArgs(process.argv.slice(2));

  if (!command || command === "help" || flags.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    switch (command) {
      case "env":
        await cmdEnv(positional, flags);
        return 0;
      case "discover":
        await cmdDiscover(flags);
        return 0;
      case "sync":
        await cmdSync(flags);
        return 0;
      case "list":
        await cmdList(flags);
        return 0;
      case "use":
        await cmdUse(positional, flags);
        return 0;
      case "credential":
        await cmdCredential(positional, flags);
        return 0;
      case "agents":
        await cmdAgents(flags);
        return 0;
      case "model-picker":
        await cmdModelPicker(positional, flags);
        return 0;
      case "attribution":
        await cmdAttribution(positional, flags);
        return 0;
      case "status":
        await cmdStatus(flags);
        return 0;
      case "profile":
        await cmdProfile(positional, flags);
        return 0;
      default:
        process.stderr.write(`Unknown command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (cause) {
    if (
      cause instanceof UserError ||
      cause instanceof KongApiError ||
      cause instanceof ConfigError ||
      cause instanceof AttributionError
    ) {
      // Same envelope as success, so a caller parses one shape either way.
      if (flags.json) emitJson({ ok: false, error: cause.message });
      else process.stderr.write(`${cause.message}\n`);
      return 1;
    }
    throw cause;
  }
}

main().then(
  (code) => process.exit(code),
  (cause) => {
    process.stderr.write(`Unexpected error: ${cause?.stack ?? cause}\n`);
    process.exit(1);
  },
);
