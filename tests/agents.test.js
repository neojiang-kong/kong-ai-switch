/**
 * Tests for multi-agent config writing.
 *
 * The property that matters most: pointing one agent at a gateway must not
 * damage another agent's config, and must not damage the user's own settings
 * inside the file it does touch.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, mkdir, readdir, stat } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  listAgents,
  getAgent,
  agentSupportsFormat,
  agentsForModel,
  applyToAgent,
  agentStatus,
  applyCursorLocalEnv,
  setCursorUserEnv,
  applyAntigravityDesktopSettings,
  applyAntigravityCliSettings,
  applyAntigravityEnv,
  antigravityGatewayUrl,
  antigravityWireProtocol,
  resolveFormatForAgent,
  antigravitySourceLine,
  antigravityPathExportLine,
  buildAntigravityShellWrapper,
  buildAntigravityAgyShim,
  buildAntigravityShellRcBlock,
  ensureAntigravityShellRc,
  ANTIGRAVITY_RC_BEGIN,
  setAntigravityUserEnv,
  buildClaudeDesktopProfile,
  clearClaudeCodeGatewaySettings,
  detectInstall,
  describeAgent,
  applyOfficialClaude,
  formatAgentsTable,
  probeCodexResponsesSupport,
  codexResponsesUnsupportedMessage,
  codexBaseUrl,
} from "../src/config/agents.js";

const anthropicProfile = {
  name: "my-claude",
  displayName: "Claude Opus",
  format: "anthropic",
  baseUrl: "http://localhost:8000",
  clientModelId: "my-claude",
  requiresAuth: false,
};

const openaiProfile = {
  name: "my-gpt",
  displayName: "GPT-5",
  format: "openai",
  baseUrl: "http://localhost:8000/openai",
  clientModelId: "my-gpt",
  requiresAuth: false,
};

async function scratchHome() {
  return mkdtemp(path.join(tmpdir(), "kong-agents-"));
}

test("the known agents are listed with their formats", () => {
  const ids = listAgents().map((a) => a.id);
  assert.ok(ids.includes("claude-code"));
  assert.ok(ids.includes("codex"));
  assert.ok(ids.includes("github-copilot"));
  assert.ok(ids.includes("cursor"));
  assert.ok(ids.includes("antigravity"));
  assert.ok(ids.includes("hermes"));
  assert.ok(ids.includes("openclaw"));
  assert.deepEqual(getAgent("claude-code").formats, ["anthropic"]);
  assert.deepEqual(getAgent("codex").formats, ["openai"]);
  assert.deepEqual(getAgent("github-copilot").formats, ["openai", "anthropic"]);
  assert.deepEqual(getAgent("cursor").formats, ["openai", "anthropic"]);
  assert.deepEqual(getAgent("antigravity").formats, ["openai", "gemini"]);
  assert.equal(getAgent("claude-code").switchable, true);
  assert.equal(getAgent("antigravity").switchable, true);
  assert.equal(getAgent("hermes").switchable, false);
  assert.equal(getAgent("openclaw").switchable, false);
  assert.equal(getAgent("antigravity").vendor, "google");
  assert.equal(getAgent("hermes").vendor, "nous");
  assert.equal(getAgent("openclaw").vendor, "openclaw");
  assert.deepEqual(getAgent("hermes").formats, ["openai"]);
});

test("an unknown agent names the ones that exist", () => {
  assert.throws(() => getAgent("emacs"), /Known agents/);
});

test("format support is enforced per agent", () => {
  assert.equal(agentSupportsFormat("claude-code", "anthropic"), true);
  assert.equal(agentSupportsFormat("claude-code", "openai"), false);
  assert.equal(agentSupportsFormat("codex", "openai"), true);
});

test("agentsForModel explains why an agent cannot be used", () => {
  const { supported, unsupported } = agentsForModel("anthropic");
  assert.ok(supported.some((a) => a.id === "claude-code"));
  const codex = unsupported.find((a) => a.id === "codex");
  assert.match(codex.reason, /Codex CLI speaks openai/);
});

test("Claude Code gets the env keys it reads", async () => {
  const home = await scratchHome();
  const result = await applyToAgent("claude-code", anthropicProfile, { home });

  const written = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(written.env.ANTHROPIC_BASE_URL, "http://localhost:8000");
  assert.equal(written.env.ANTHROPIC_MODEL, "my-claude");
  assert.equal(written.env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT, "1");
  assert.equal(result.created, true);
});

test("Claude Code keeps the user's unrelated settings", async () => {
  const home = await scratchHome();
  await mkdir(path.join(home, ".claude"), { recursive: true });
  await writeFile(
    path.join(home, ".claude", "settings.json"),
    JSON.stringify({ theme: "dark", env: { MY_VAR: "keep" } }),
    "utf8",
  );

  const result = await applyToAgent("claude-code", anthropicProfile, { home });
  const written = JSON.parse(await readFile(result.file, "utf8"));

  assert.equal(written.theme, "dark");
  assert.equal(written.env.MY_VAR, "keep");
  assert.equal(written.env.ANTHROPIC_MODEL, "my-claude");
});

test("clearClaudeCodeGatewaySettings drops owned keys and modelPicker only", () => {
  const before = {
    theme: "dark",
    modelPicker: { replaceBuiltInOptions: true, options: [{ model: "x", label: "X" }] },
    env: {
      MY_VAR: "keep",
      ANTHROPIC_BASE_URL: "http://gw.example",
      ANTHROPIC_AUTH_TOKEN: "kong-ai-gateway",
      ANTHROPIC_CUSTOM_HEADERS: "apikey: secret",
      ANTHROPIC_MODEL: "my-claude",
      CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: "1",
      CLAUDE_CODE_GATEWAY_HINT_HEADERS: "1",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "alias",
    },
  };
  const { settings, clearedKeys, modelPickerCleared, changed } =
    clearClaudeCodeGatewaySettings(before);

  assert.equal(changed, true);
  assert.equal(modelPickerCleared, true);
  assert.equal(settings.theme, "dark");
  assert.equal(settings.modelPicker, undefined);
  assert.equal(settings.env.MY_VAR, "keep");
  assert.equal(settings.env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(settings.env.ANTHROPIC_CUSTOM_HEADERS, undefined);
  assert.equal(settings.env.ANTHROPIC_MODEL, undefined);
  assert.equal(settings.env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT, undefined);
  assert.equal(settings.env.CLAUDE_CODE_GATEWAY_HINT_HEADERS, undefined);
  assert.equal(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined);
  assert.ok(clearedKeys.includes("ANTHROPIC_BASE_URL"));
  assert.ok(clearedKeys.includes("ANTHROPIC_DEFAULT_SONNET_MODEL"));
  assert.equal(before.env.ANTHROPIC_BASE_URL, "http://gw.example");
});

test("applyOfficialClaude clears Claude Code gateway keys and status", async () => {
  const home = await scratchHome();
  await applyToAgent("claude-code", anthropicProfile, {
    home,
    token: "gw-token",
    attribution: {
      enabled: true,
      project: "demo",
      hintHeaders: true,
      headers: [],
    },
  });
  const settingsPath = path.join(home, ".claude", "settings.json");
  const mid = JSON.parse(await readFile(settingsPath, "utf8"));
  mid.modelPicker = { replaceBuiltInOptions: true, options: [{ model: "my-claude", label: "Claude" }] };
  mid.env.ANTHROPIC_DEFAULT_OPUS_MODEL = "my-claude";
  await writeFile(settingsPath, JSON.stringify(mid, null, 2) + "\n", "utf8");

  assert.equal((await agentStatus("claude-code", { home })).configured, true);

  const result = await applyOfficialClaude("claude-code", { home });
  assert.equal(result.cleared, true);
  assert.equal(result.modelPickerCleared, true);
  assert.ok(result.clearedKeys.includes("ANTHROPIC_BASE_URL"));
  assert.ok(result.clearedKeys.includes("ANTHROPIC_MODEL"));
  assert.ok(result.clearedKeys.includes("CLAUDE_CODE_GATEWAY_HINT_HEADERS"));

  const after = JSON.parse(await readFile(settingsPath, "utf8"));
  assert.equal(after.modelPicker, undefined);
  assert.equal(after.env?.ANTHROPIC_BASE_URL, undefined);
  assert.equal(after.env?.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(after.env?.ANTHROPIC_MODEL, undefined);
  assert.equal(after.env?.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT, undefined);
  assert.equal(after.env?.CLAUDE_CODE_GATEWAY_HINT_HEADERS, undefined);
  assert.equal(after.env?.ANTHROPIC_DEFAULT_OPUS_MODEL, undefined);
  assert.equal((await agentStatus("claude-code", { home })).configured, false);

  await assert.rejects(() => applyOfficialClaude("codex", { home }), /Claude Code profile only/);
});

test("profile use official removes Switch-owned Claude Code keys", async () => {
  const home = await scratchHome();
  await applyToAgent("claude-code", anthropicProfile, { home, token: "gw-token" });

  const switched = await runCli(["profile", "use", "official", "--json"], home);
  assert.equal(switched.code, 0, switched.stderr);
  const payload = JSON.parse(switched.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.cleared, true);
  assert.equal(payload.activeProfile.id, "official");

  const status = await runCli(["status", "--json"], home);
  assert.equal(status.code, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).configured, false);
  assert.equal(JSON.parse(status.stdout).activeProfile.id, "official");

  const gone = await runCli(["disconnect", "--json"], home);
  assert.equal(gone.code, 2);
  assert.match(gone.stderr, /Unknown command "disconnect"/);
});

test("an agent refuses a model format it cannot call", async () => {
  const home = await scratchHome();
  await assert.rejects(
    () => applyToAgent("claude-code", openaiProfile, { home }),
    /cannot call "my-gpt"/,
  );
  await assert.rejects(
    () => applyToAgent("codex", anthropicProfile, { home }),
    /cannot call "my-claude"/,
  );
});


test("dual-format models are usable from both Claude Code and Codex", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "kas-dual-"));
  const dual = {
    name: "claudecode",
    displayName: "ClaudeCode",
    format: "anthropic",
    formats: ["openai", "anthropic"],
    baseUrl: "http://localhost:8000/claudecode",
    clientModelId: "claudecode",
    requiresAuth: false,
  };
  await applyToAgent("claude-code", dual, { home });
  const claude = JSON.parse(await readFile(path.join(home, ".claude", "settings.json"), "utf8"));
  assert.equal(claude.env.ANTHROPIC_MODEL, "claudecode");
  assert.equal(claude.env.ANTHROPIC_BASE_URL, "http://localhost:8000/claudecode");

  const codexResult = await applyToAgent("codex", dual, { home });
  const text = await readFile(codexResult.file, "utf8");
  assert.match(text, /model = "claudecode"/);
  assert.match(text, /base_url = "http:\/\/localhost:8000\/claudecode\/v1"/);
});

test("Codex gets a managed TOML block pointed straight at the gateway", async () => {
  const home = await scratchHome();
  const result = await applyToAgent("codex", openaiProfile, { home });
  const text = await readFile(result.file, "utf8");

  assert.match(text, /model_provider = "kong"/);
  assert.match(text, /model = "my-gpt"/);
  assert.match(text, /base_url = "http:\/\/localhost:8000\/openai\/v1"/);
  assert.doesNotMatch(text, /127\.0\.0\.1/);
  assert.match(text, /wire_api = "responses"/);
  assert.match(text, /\[model_providers\.kong\]/);
  assert.equal(result.baseUrl, "http://localhost:8000/openai/v1");
  assert.match(result.notice, /no local proxy/);
  assert.match(result.notice, /\/v1\/responses/);
  assert.equal(result.responsesShim, undefined);
});

test("codexBaseUrl appends /v1 once", () => {
  assert.equal(codexBaseUrl("http://localhost:8000/openai"), "http://localhost:8000/openai/v1");
  assert.equal(codexBaseUrl("http://localhost:8000/openai/"), "http://localhost:8000/openai/v1");
  assert.equal(codexBaseUrl("http://localhost:8000/openai/v1"), "http://localhost:8000/openai/v1");
  assert.equal(codexBaseUrl("http://localhost:8000/openai/v1/"), "http://localhost:8000/openai/v1");
});

test("Codex switch clears the legacy local Responses proxy and repoints base_url", async () => {
  const home = await scratchHome();
  const root = path.join(home, ".kong-ai-switch");
  await mkdir(root, { recursive: true });
  // A live pid that is not the old proxy script must never be signalled.
  await writeFile(path.join(root, "responses-shim.pid"), `${process.pid}\n`);
  await writeFile(path.join(root, "responses-shim.json"), "{}\n");
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await writeFile(
    path.join(home, ".codex", "config.toml"),
    [
      "# >>> kong-ai-switch (managed) >>>",
      'model_provider = "kong"',
      'model = "my-gpt"',
      "# <<< kong-ai-switch (managed) <<<",
      "",
      "# >>> kong-ai-switch (managed-provider) >>>",
      "[model_providers.kong]",
      'name = "Kong AI Gateway"',
      'base_url = "http://127.0.0.1:17832"',
      'wire_api = "responses"',
      "# <<< kong-ai-switch (managed-provider) <<<",
      "",
    ].join("\n"),
  );

  const result = await applyToAgent("codex", openaiProfile, { home });
  const text = await readFile(result.file, "utf8");
  assert.match(text, /base_url = "http:\/\/localhost:8000\/openai\/v1"/);
  assert.doesNotMatch(text, /17832/);
  const left = await readdir(root);
  assert.ok(!left.some((f) => f.startsWith("responses-shim")));

  const status = await agentStatus("codex", { home });
  assert.equal(status.baseUrl, "http://localhost:8000/openai/v1");
});

test("probeCodexResponsesSupport treats 401 as route present and 404 as missing", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (String(url).endsWith("/responses")) return { status: 401 };
    if (String(url).endsWith("/chat/completions")) return { status: 401 };
    return { status: 500 };
  };
  const ok = await probeCodexResponsesSupport("https://aigw.example", { fetchImpl });
  assert.equal(ok.supportsResponses, true);
  assert.equal(ok.chatOnly, false);
  assert.equal(ok.responsesStatus, 401);
  assert.ok(calls.includes("https://aigw.example/v1/responses"));
  assert.ok(calls.includes("https://aigw.example/chat/completions"));

  const chatOnly = await probeCodexResponsesSupport("https://chat-only.example", {
    fetchImpl: async (url) => {
      if (String(url).endsWith("/responses")) return { status: 404 };
      return { status: 200 };
    },
  });
  assert.equal(chatOnly.supportsResponses, false);
  assert.equal(chatOnly.chatOnly, true);
  assert.match(
    codexResponsesUnsupportedMessage(chatOnly, { modelName: "gpt" }),
    /Codex requires the OpenAI Responses API/,
  );
  assert.match(codexResponsesUnsupportedMessage(chatOnly, { modelName: "gpt" }), /\/chat\/completions/);
});

test("probeCodexResponsesSupport leaves supportsResponses null on network errors", async () => {
  const probe = await probeCodexResponsesSupport("https://down.example", {
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(probe.supportsResponses, null);
  assert.match(probe.error, /ECONNREFUSED/);
});

test("Codex keeps the user's own TOML outside the managed block", async () => {
  const home = await scratchHome();
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await writeFile(
    path.join(home, ".codex", "config.toml"),
    'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n',
    "utf8",
  );

  const result = await applyToAgent("codex", openaiProfile, { home });
  const text = await readFile(result.file, "utf8");

  assert.match(text, /approval_policy = "on-request"/);
  assert.match(text, /sandbox_mode = "workspace-write"/);
  assert.match(text, /model_provider = "kong"/);
});

test("switching Codex twice replaces the block rather than appending", async () => {
  const home = await scratchHome();
  await applyToAgent("codex", openaiProfile, { home });
  const result = await applyToAgent(
    "codex",
    { ...openaiProfile, clientModelId: "other-gpt" },
    { home },
  );
  const text = await readFile(result.file, "utf8");

  assert.equal(text.match(/\[model_providers\.kong\]/g).length, 1);
  assert.match(text, /model = "other-gpt"/);
  assert.doesNotMatch(text, /model = "my-gpt"/);
});

test("writing one agent does not touch another's config", async () => {
  const home = await scratchHome();
  await applyToAgent("claude-code", anthropicProfile, { home });
  await applyToAgent("codex", openaiProfile, { home });

  const claude = JSON.parse(await readFile(path.join(home, ".claude", "settings.json"), "utf8"));
  const codex = await readFile(path.join(home, ".codex", "config.toml"), "utf8");

  assert.equal(claude.env.ANTHROPIC_MODEL, "my-claude");
  assert.match(codex, /model = "my-gpt"/);
  // Each agent's file mentions only its own model.
  assert.doesNotMatch(JSON.stringify(claude), /my-gpt/);
  assert.doesNotMatch(codex, /my-claude/);
});

test("a token is written through for each agent", async () => {
  const home = await scratchHome();
  await applyToAgent("claude-code", anthropicProfile, { home, token: "consumer-key" });
  const claude = JSON.parse(await readFile(path.join(home, ".claude", "settings.json"), "utf8"));
  assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, "consumer-key");

  const codexResult = await applyToAgent("codex", openaiProfile, { home, token: "consumer-key" });
  const codex = await readFile(codexResult.file, "utf8");
  // Codex must not require a shell export — the key is in the provider block.
  assert.match(codex, /experimental_bearer_token = "consumer-key"/);
  assert.doesNotMatch(codex, /env_key = "KONG_AI_TOKEN"/);
});

test("Codex key-auth credentials travel in http_headers, not as a bearer token", async () => {
  // Kong key-auth ignores Authorization; Codex env_key would send Bearer and 401.
  const home = await scratchHome();
  const keyAuthProfile = {
    ...openaiProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
    },
  };

  const result = await applyToAgent("codex", keyAuthProfile, { home, token: "my-key" });
  const text = await readFile(result.file, "utf8");

  // Inline map — a nested [http_headers] table would swallow following bare keys.
  assert.match(text, /http_headers = \{ apikey = "my-key" \}/);
  assert.doesNotMatch(text, /\[model_providers\.kong\.http_headers\]/);
  assert.match(text, /requires_openai_auth = false/);
  // A placeholder Bearer makes dual-auth gateways (OIDC + key-auth) 401.
  assert.doesNotMatch(text, /experimental_bearer_token/);
  assert.doesNotMatch(text, /env_key/);
});

test("Codex managed root keys sit at top; provider table at end (no open nested table)", async () => {
  const home = await scratchHome();
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await writeFile(
    path.join(home, ".codex", "config.toml"),
    [
      'model_reasoning_effort = "low"',
      "disable_response_storage = true",
      "",
      '[projects."/Users/example/demo"]',
      'trust_level = "trusted"',
      "",
    ].join("\n"),
    "utf8",
  );

  const keyAuthProfile = {
    ...openaiProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
    },
  };
  const result = await applyToAgent("codex", keyAuthProfile, { home, token: "k" });
  const text = await readFile(result.file, "utf8");

  const rootBegin = text.indexOf("# >>> kong-ai-switch (managed) >>>");
  const projectsAt = text.indexOf('[projects."/Users/example/demo"]');
  const providerAt = text.indexOf("[model_providers.kong]");
  const providerBegin = text.indexOf("# >>> kong-ai-switch (managed-provider) >>>");

  assert.ok(rootBegin === 0 || text.trimStart().startsWith("# >>> kong-ai-switch"));
  assert.ok(rootBegin < projectsAt, "managed root must precede [projects] tables");
  assert.ok(providerAt > projectsAt, "provider table must follow user content");
  assert.ok(providerBegin > projectsAt, "managed-provider block must be at end");
  assert.match(text, /supports_websockets = false/);
  assert.match(text, /http_headers = \{ apikey = "k" \}/);
  assert.doesNotMatch(text, /\[model_providers\.kong\.http_headers\]/);
  // OpenAI-only; Kong/upstream rejects reasoning.effort for gateway model ids.
  assert.doesNotMatch(text, /model_reasoning_effort/);
  // Deprecated Codex key — strip on rewrite so launches stay warning-free.
  assert.doesNotMatch(text, /disable_response_storage/);
  assert.ok(text.indexOf("http_headers =") > providerAt);
});

test("Codex scrub removes a competing custom provider aimed at the same gateway", async () => {
  const home = await scratchHome();
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await writeFile(
    path.join(home, ".codex", "config.toml"),
    [
      'model_provider = "custom"',
      'model = "openai"',
      "",
      "[model_providers.custom]",
      'name = "custom"',
      'wire_api = "responses"',
      "requires_openai_auth = true",
      `base_url = "${openaiProfile.baseUrl}/"`,
      "",
    ].join("\n"),
    "utf8",
  );

  const keyAuthProfile = {
    ...openaiProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
    },
  };
  const result = await applyToAgent("codex", keyAuthProfile, {
    home,
    token: "my-key",
  });
  const text = await readFile(result.file, "utf8");

  assert.equal((text.match(/model_provider = /g) || []).length, 1);
  assert.match(text, /model_provider = "kong"/);
  assert.match(text, /disabled-by-kong-ai-switch/);
  assert.doesNotMatch(text, /requires_openai_auth = true/);
});

test("Codex rewrite removes duplicate orphan [model_providers.kong] tables", async () => {
  const home = await scratchHome();
  await mkdir(path.join(home, ".codex"), { recursive: true });
  // Broken shape seen in the wild: an unmarked kong table + end marker, then
  // a second managed-provider block. Codex then fails modelProviderNotConfigured.
  await writeFile(
    path.join(home, ".codex", "config.toml"),
    [
      "# >>> kong-ai-switch (managed) >>>",
      'model_provider = "kong"',
      'model = "stale"',
      "# <<< kong-ai-switch (managed) <<<",
      "",
      "[model_providers.kong]",
      'name = "Kong AI Gateway"',
      'base_url = "https://old.example/ai"',
      'wire_api = "responses"',
      'experimental_bearer_token = "stale-jwt"',
      "# <<< kong-ai-switch (managed-provider) <<<",
      "",
      "# >>> kong-ai-switch (managed-provider) >>>",
      "[model_providers.kong]",
      'name = "Kong AI Gateway"',
      'base_url = "https://new.example"',
      'wire_api = "responses"',
      'http_headers = { apikey = "k" }',
      "# <<< kong-ai-switch (managed-provider) <<<",
      "",
    ].join("\n"),
    "utf8",
  );

  const keyAuthProfile = {
    ...openaiProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
    },
  };
  await applyToAgent("codex", keyAuthProfile, { home, token: "fresh-key" });
  const text = await readFile(path.join(home, ".codex", "config.toml"), "utf8");
  assert.equal((text.match(/\[model_providers\.kong\]/g) || []).length, 1);
  assert.match(text, /base_url = "http:\/\/localhost:8000\/openai\/v1"/);
  assert.match(text, /http_headers = \{ apikey = "fresh-key" \}/);
  assert.doesNotMatch(text, /stale-jwt/);
  assert.doesNotMatch(text, /old\.example/);
});

test("Codex agentStatus reads model/baseUrl from the managed block only", async () => {
  const home = await scratchHome();
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await writeFile(
    path.join(home, ".codex", "config.toml"),
    [
      "# >>> kong-ai-switch (managed) >>>",
      'model_provider = "kong"',
      'model = "my-gpt"',
      "# <<< kong-ai-switch (managed) <<<",
      "",
      "[model_providers.custom]",
      'base_url = "http://127.0.0.1:9/disabled-by-kong-ai-switch"',
      "",
      "# >>> kong-ai-switch (managed-provider) >>>",
      "[model_providers.kong]",
      'base_url = "http://localhost:8000/openai"',
      'wire_api = "responses"',
      'http_headers = { apikey = "k" }',
      "# <<< kong-ai-switch (managed-provider) <<<",
      "",
    ].join("\n"),
    "utf8",
  );

  const status = await agentStatus("codex", { home });
  assert.equal(status.configured, true);
  assert.equal(status.model, "my-gpt");
  assert.equal(status.baseUrl, "http://localhost:8000/openai");
  assert.equal(status.hasToken, true);
});

test("a key-auth credential travels in its own header, not as a bearer token", async () => {
  // Claude Code sends ANTHROPIC_AUTH_TOKEN as a bearer Authorization header,
  // which a key-auth strategy ignores. The key must go via a custom header or
  // the gateway answers 401.
  const home = await scratchHome();
  const keyAuthProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
    },
  };

  const result = await applyToAgent("claude-code", keyAuthProfile, { home, token: "my-key" });
  const written = JSON.parse(await readFile(result.file, "utf8"));

  assert.equal(written.env.ANTHROPIC_CUSTOM_HEADERS, "apikey: my-key");
  // The key must not leak into the bearer token.
  assert.notEqual(written.env.ANTHROPIC_AUTH_TOKEN, "my-key");
  // But a non-empty token is still needed, or Claude Code uses its own creds.
  assert.ok(written.env.ANTHROPIC_AUTH_TOKEN);
});

test("a custom key name is honoured in the header", async () => {
  const home = await scratchHome();
  const profile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: { required: true, preferred: { kind: "key-auth", header: "X-API-Key" } },
  };
  const result = await applyToAgent("claude-code", profile, { home, token: "k" });
  const written = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(written.env.ANTHROPIC_CUSTOM_HEADERS, "X-API-Key: k");
});

test("an OIDC bearer token goes in ANTHROPIC_AUTH_TOKEN", async () => {
  const home = await scratchHome();
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "openid-connect", header: "Authorization" },
    },
  };

  const result = await applyToAgent("claude-code", oidcProfile, { home, token: "bearer-xyz" });
  const written = JSON.parse(await readFile(result.file, "utf8"));

  assert.equal(written.env.ANTHROPIC_AUTH_TOKEN, "bearer-xyz");
  assert.equal(written.env.ANTHROPIC_CUSTOM_HEADERS, undefined);
});

test("switching back to key-auth clears a previous OIDC bearer", async () => {
  // Dual-strategy models reject a stale Bearer even when apikey is valid.
  // Leaving the OIDC token in ANTHROPIC_AUTH_TOKEN after an API-key switch
  // is what made "API key stopped working" after trying OIDC once.
  const home = await scratchHome();
  const dual = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
      strategies: [
        { kind: "key-auth", header: "apikey" },
        { kind: "openid-connect", header: "Authorization" },
      ],
    },
  };

  await applyToAgent("claude-code", dual, {
    home,
    token: "stale-bearer",
    authKind: "openid-connect",
  });
  const afterOidc = JSON.parse(
    await readFile(path.join(home, ".claude", "settings.json"), "utf8"),
  );
  assert.equal(afterOidc.env.ANTHROPIC_AUTH_TOKEN, "stale-bearer");
  assert.equal(afterOidc.env.ANTHROPIC_CUSTOM_HEADERS, undefined);

  await applyToAgent("claude-code", dual, {
    home,
    token: "my-api-key",
    authKind: "key-auth",
  });
  const afterKey = JSON.parse(
    await readFile(path.join(home, ".claude", "settings.json"), "utf8"),
  );

  assert.equal(afterKey.env.ANTHROPIC_CUSTOM_HEADERS, "apikey: my-api-key");
  assert.equal(afterKey.env.ANTHROPIC_AUTH_TOKEN, "kong-ai-gateway");
  assert.notEqual(afterKey.env.ANTHROPIC_AUTH_TOKEN, "stale-bearer");
});

test("switching to OIDC clears a previous apikey custom header", async () => {
  const home = await scratchHome();
  const dual = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
      strategies: [
        { kind: "key-auth", header: "apikey" },
        { kind: "openid-connect", header: "Authorization" },
      ],
    },
  };

  await applyToAgent("claude-code", dual, { home, token: "old-key", authKind: "key-auth" });
  await applyToAgent("claude-code", dual, {
    home,
    token: "fresh-bearer",
    authKind: "openid-connect",
  });
  const written = JSON.parse(
    await readFile(path.join(home, ".claude", "settings.json"), "utf8"),
  );

  assert.equal(written.env.ANTHROPIC_AUTH_TOKEN, "fresh-bearer");
  assert.equal(written.env.ANTHROPIC_CUSTOM_HEADERS, undefined);
});

test("a dual-strategy model honours an explicit OIDC choice", async () => {
  const home = await scratchHome();
  const dualProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      hasChoice: true,
      preferred: { kind: "key-auth", header: "apikey" },
      strategies: [
        { kind: "key-auth", header: "apikey" },
        { kind: "openid-connect", header: "Authorization" },
      ],
    },
  };

  const result = await applyToAgent("claude-code", dualProfile, {
    home,
    token: "bearer-xyz",
    authKind: "openid-connect",
  });
  const written = JSON.parse(await readFile(result.file, "utf8"));

  assert.equal(written.env.ANTHROPIC_AUTH_TOKEN, "bearer-xyz");
  assert.equal(written.env.ANTHROPIC_CUSTOM_HEADERS, undefined);
});

test("agentStatus reads back what was written", async () => {
  const home = await scratchHome();
  await applyToAgent("claude-code", anthropicProfile, { home });

  const status = await agentStatus("claude-code", { home });
  assert.equal(status.configured, true);
  assert.equal(status.model, "my-claude");
  assert.equal(status.baseUrl, "http://localhost:8000");
});

test("agentStatus reports an unconfigured agent", async () => {
  const home = await scratchHome();
  const status = await agentStatus("codex", { home });
  assert.equal(status.configured, false);
});

test("GitHub Copilot gets settings.json and a sourced env file", async () => {
  const home = await scratchHome();
  const result = await applyToAgent("github-copilot", openaiProfile, {
    home,
    token: "copilot-key",
  });

  const settings = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(settings.model, "my-gpt");

  const envText = await readFile(result.envFile, "utf8");
  assert.match(envText, /COPILOT_PROVIDER_BASE_URL='http:\/\/localhost:8000\/openai'/);
  assert.match(envText, /COPILOT_PROVIDER_TYPE='openai'/);
  assert.match(envText, /COPILOT_MODEL='my-gpt'/);
  assert.match(envText, /COPILOT_PROVIDER_API_KEY='copilot-key'/);
});

test("GitHub Copilot maps anthropic-format models to provider type anthropic", async () => {
  const home = await scratchHome();
  const result = await applyToAgent("github-copilot", anthropicProfile, { home, token: "k" });
  const envText = await readFile(result.envFile, "utf8");
  assert.match(envText, /COPILOT_PROVIDER_TYPE='anthropic'/);
});

test("GitHub Copilot agentStatus reads model and base URL", async () => {
  const home = await scratchHome();
  await applyToAgent("github-copilot", openaiProfile, { home, token: "k" });
  const status = await agentStatus("github-copilot", { home });
  assert.equal(status.configured, true);
  assert.equal(status.model, "my-gpt");
  assert.equal(status.baseUrl, "http://localhost:8000/openai");
});

test("Cursor uses Magpie's Private Inference variables and leaves ~/.cursor alone", async () => {
  const home = await scratchHome();
  const calls = [];
  const result = await applyToAgent("cursor", openaiProfile, {
    home,
    token: "cursor-key",
    userEnv: async (env) => {
      calls.push(env);
      return true;
    },
  });

  const text = await readFile(result.file, "utf8");
  assert.match(text, /export CURSOR_LOCAL_AGENT_BASE_URL='http:\/\/localhost:8000\/openai'/);
  assert.match(text, /export CURSOR_LOCAL_AGENT_API_KEY='cursor-key'/);
  assert.match(text, /# model=my-gpt/);
  assert.equal(result.file, path.join(home, ".kong-ai-switch", "cursor-local.env"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].CURSOR_LOCAL_AGENT_BASE_URL, "http://localhost:8000/openai");
  assert.equal(calls[0].CURSOR_LOCAL_AGENT_API_KEY, "cursor-key");
  await assert.rejects(() => readFile(path.join(home, ".cursor", "cli-config.json"), "utf8"));

  const status = await agentStatus("cursor", { home });
  assert.equal(status.configured, true);
  assert.equal(status.model, "my-gpt");
  assert.equal(status.baseUrl, "http://localhost:8000/openai");
  assert.equal(status.hasToken, true);
});

test("Cursor accepts an anthropic-format model on the same variables", async () => {
  const home = await scratchHome();
  const result = await applyToAgent("cursor", anthropicProfile, { home, token: "k", userEnv: false });
  const text = await readFile(result.file, "utf8");
  assert.match(text, /CURSOR_LOCAL_AGENT_BASE_URL='http:\/\/localhost:8000'/);
  assert.match(text, /# model=my-claude/);
  assert.equal(result.userEnv, false);
});

test("Antigravity gateway URL strips a trailing /v1", () => {
  assert.equal(antigravityGatewayUrl("http://gw/openai/v1/"), "http://gw/openai");
  assert.equal(antigravityGatewayUrl("http://gw/openai"), "http://gw/openai");
});

test("Antigravity writes desktop settings, CLI settings, and env file", async () => {
  const home = await scratchHome();
  const desktopPath = path.join(home, ".antigravity", "settings.json");
  await mkdir(path.dirname(desktopPath), { recursive: true });
  await writeFile(
    desktopPath,
    JSON.stringify({ theme: "dark", gateway: { enabled: false, url: "https://old" } }, null, 2),
  );
  const cliPath = path.join(home, ".gemini", "antigravity-cli", "settings.json");
  await mkdir(path.dirname(cliPath), { recursive: true });
  await writeFile(
    cliPath,
    JSON.stringify({ modelProvider: "gemini", model: "old", permissions: { allow: ["x"] } }, null, 2),
  );

  const calls = [];
  const result = await applyToAgent("antigravity", openaiProfile, {
    home,
    token: "agy-key",
    userEnv: async (env) => {
      calls.push(env);
      return true;
    },
  });

  assert.equal(result.file, desktopPath);
  assert.equal(result.envFile, path.join(home, ".kong-ai-switch", "antigravity-gateway.env"));
  assert.equal(result.cliFile, cliPath);
  assert.equal(result.wrapperFile, path.join(home, ".kong-ai-switch", "antigravity.sh"));
  assert.equal(result.shimFile, path.join(home, ".kong-ai-switch", "bin", "agy"));
  assert.match(result.sourceLine, /antigravity\.sh/);
  assert.equal(result.userEnv, true);
  // Scratch homes skip shell rc unless shellRc: true.
  assert.equal(result.shellRcInstalled, false);
  assert.deepEqual(result.shellRc, []);
  assert.match(result.notice, /Quit Antigravity/);
  assert.match(result.notice, /Add these lines to ~\/\.zshrc once/);

  const wrapper = await readFile(result.wrapperFile, "utf8");
  assert.match(wrapper, /agy\(\) \{/);
  assert.match(wrapper, /antigravity-gateway\.env/);
  assert.match(wrapper, /_kas_agy_shim/);
  assert.match(wrapper, /command agy/);
  assert.match(wrapper, /PATH prepend/);

  const shim = await readFile(result.shimFile, "utf8");
  assert.match(shim, /^#!\/bin\/sh\n/);
  assert.match(shim, /antigravity-gateway\.env/);
  assert.match(shim, /exec "\$REAL"/);
  assert.equal((await stat(result.shimFile)).mode & 0o111, 0o111);

  const desktop = JSON.parse(await readFile(desktopPath, "utf8"));
  assert.equal(desktop.theme, "dark");
  assert.equal(desktop.gateway.enabled, true);
  assert.equal(desktop.gateway.url, "http://localhost:8000/openai");
  assert.equal(desktop.gateway.apiKey, "agy-key");
  assert.equal(desktop.gateway.wireProtocol, "openai");
  assert.equal(desktop.models.defaultModelId, "my-gpt");
  assert.deepEqual(desktop.models.list, [{ modelId: "my-gpt" }]);

  const cli = JSON.parse(await readFile(cliPath, "utf8"));
  assert.equal(cli.model, "my-gpt");
  assert.equal(cli.modelProvider, undefined);
  assert.deepEqual(cli.permissions, { allow: ["x"] });

  const envText = await readFile(result.envFile, "utf8");
  assert.match(envText, /AGY_LLM_GATEWAY_URL='http:\/\/localhost:8000\/openai'/);
  assert.match(envText, /AGY_LLM_GATEWAY_API_KEY='agy-key'/);
  assert.match(envText, /AGY_LLM_GATEWAY_WIRE_PROTOCOL='openai'/);
  assert.match(envText, /AGY_LLM_GATEWAY_MODELS='my-gpt'/);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].AGY_LLM_GATEWAY_URL, "http://localhost:8000/openai");
  assert.equal(calls[0].AGY_LLM_GATEWAY_API_KEY, "agy-key");
  assert.equal(calls[0].AGY_LLM_GATEWAY_WIRE_PROTOCOL, "openai");
  assert.equal(calls[0].AGY_LLM_GATEWAY_MODELS, "my-gpt");
  assert.equal(calls[0].AGY_LLM_GATEWAY_HEADERS, undefined);

  const status = await agentStatus("antigravity", { home });
  assert.equal(status.configured, true);
  assert.equal(status.model, "my-gpt");
  assert.equal(status.baseUrl, "http://localhost:8000/openai");
  assert.equal(status.hasToken, true);
});

test("Antigravity shell rc install is idempotent and leaves unrelated lines alone", async () => {
  const home = await scratchHome();
  const zshrc = path.join(home, ".zshrc");
  const bashrc = path.join(home, ".bashrc");
  await writeFile(zshrc, "# my aliases\nexport PATH=/opt/bin:$PATH\n", "utf8");
  await writeFile(bashrc, "# bash only\n", "utf8");

  const first = await ensureAntigravityShellRc({ home });
  assert.deepEqual(
    first.map((r) => r.action),
    ["appended", "appended"],
  );

  const zsh1 = await readFile(zshrc, "utf8");
  assert.match(zsh1, /^# my aliases\nexport PATH=\/opt\/bin:\$PATH\n/);
  assert.match(zsh1, new RegExp(ANTIGRAVITY_RC_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(zsh1, /kong-ai-switch\/bin/);
  assert.match(zsh1, /antigravity\.sh/);
  assert.equal(zsh1.split(ANTIGRAVITY_RC_BEGIN).length - 1, 1);

  const second = await ensureAntigravityShellRc({ home });
  assert.deepEqual(
    second.map((r) => r.action),
    ["unchanged", "unchanged"],
  );
  assert.equal(await readFile(zshrc, "utf8"), zsh1);
  assert.equal((await readFile(bashrc, "utf8")).split(ANTIGRAVITY_RC_BEGIN).length - 1, 1);
});

test("Antigravity shell rc creates ~/.zshrc and skips missing ~/.bashrc", async () => {
  const home = await scratchHome();
  const results = await ensureAntigravityShellRc({ home });
  assert.equal(results[0].action, "created");
  assert.equal(results[1].action, "skipped");
  const zshrc = await readFile(path.join(home, ".zshrc"), "utf8");
  assert.equal(zshrc, buildAntigravityShellRcBlock(home));
});

test("Antigravity apply installs shell rc when shellRc: true", async () => {
  const home = await scratchHome();
  const result = await applyToAgent("antigravity", openaiProfile, {
    home,
    token: "agy-key",
    userEnv: false,
    shellRc: true,
  });
  assert.equal(result.shellRcInstalled, true);
  assert.match(result.notice, /Installed the agy PATH shim \+ wrapper block/);
  const zshrc = await readFile(path.join(home, ".zshrc"), "utf8");
  assert.match(zshrc, /kong-ai-switch\/bin/);
  assert.match(zshrc, /antigravity\.sh/);

  const again = await applyToAgent("antigravity", openaiProfile, {
    home,
    token: "agy-key",
    userEnv: false,
    shellRc: true,
  });
  assert.equal(again.shellRcInstalled, false);
  assert.equal(again.shellRcAlready, true);
  assert.match(again.notice, /already present/);
});

test("Antigravity shell rc skips when the exact source line already exists", async () => {
  const home = await scratchHome();
  const line = antigravitySourceLine(home);
  await writeFile(path.join(home, ".zshrc"), `# manual\n${line}\n`, "utf8");
  const results = await ensureAntigravityShellRc({ home });
  assert.equal(results[0].action, "unchanged");
  assert.doesNotMatch(await readFile(path.join(home, ".zshrc"), "utf8"), new RegExp(ANTIGRAVITY_RC_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("Antigravity shell rc upgrades an outdated managed block with PATH prepend", async () => {
  const home = await scratchHome();
  const zshrc = path.join(home, ".zshrc");
  const oldBlock = [
    ANTIGRAVITY_RC_BEGIN,
    antigravitySourceLine(home),
    "# <<< kong-ai-switch antigravity (managed) <<<",
    "",
  ].join("\n");
  await writeFile(zshrc, `# keep me\n${oldBlock}`, "utf8");

  const results = await ensureAntigravityShellRc({ home });
  assert.equal(results[0].action, "updated");
  const next = await readFile(zshrc, "utf8");
  assert.match(next, /^# keep me\n/);
  assert.match(next, /export PATH="\$HOME\/\.kong-ai-switch\/bin:\$PATH"/);
  assert.match(next, /antigravity\.sh/);
  assert.equal(next.split(ANTIGRAVITY_RC_BEGIN).length - 1, 1);
  assert.equal(next, `# keep me\n${buildAntigravityShellRcBlock(home)}`);

  const again = await ensureAntigravityShellRc({ home });
  assert.equal(again[0].action, "unchanged");
});

test("Antigravity key-auth puts the credential in customHeaders / AGY_LLM_GATEWAY_HEADERS", async () => {
  const home = await scratchHome();
  const keyAuthProfile = {
    ...openaiProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "X-API-Key" },
    },
  };
  const calls = [];
  const result = await applyToAgent("antigravity", keyAuthProfile, {
    home,
    token: "kong-consumer-key",
    userEnv: async (env) => {
      calls.push(env);
      return true;
    },
  });

  const desktop = JSON.parse(await readFile(result.file, "utf8"));
  // Antigravity always sends apiKey as Bearer; Kong wants X-API-Key / apikey.
  assert.equal(desktop.gateway.apiKey, "kong-ai-gateway");
  assert.equal(desktop.gateway.customHeaders["X-API-Key"], "kong-consumer-key");
  assert.equal(desktop.gateway.customHeaders.apikey, undefined);

  const envText = await readFile(result.envFile, "utf8");
  assert.match(envText, /AGY_LLM_GATEWAY_API_KEY='kong-ai-gateway'/);
  assert.match(envText, /AGY_LLM_GATEWAY_HEADERS='X-API-Key: kong-consumer-key'/);
  assert.doesNotMatch(envText, /AGY_LLM_GATEWAY_API_KEY='kong-consumer-key'/);

  assert.equal(calls[0].AGY_LLM_GATEWAY_API_KEY, "kong-ai-gateway");
  assert.equal(calls[0].AGY_LLM_GATEWAY_HEADERS, "X-API-Key: kong-consumer-key");
});

const geminiProfile = {
  name: "gemini-2.5-pro",
  displayName: "Gemini 2.5 Pro",
  format: "gemini",
  formats: ["gemini"],
  baseUrl: "http://localhost:8000/v1beta",
  clientModelId: "gemini-2.5-pro",
  targets: [{ model: "gemini-2.5-pro", provider: "vertex", providerType: "gemini" }],
  requiresAuth: true,
  auth: { required: true, preferred: { kind: "key-auth", header: "apikey" } },
};

test("Antigravity can call gemini-only models; dual openai+gemini keeps openai", () => {
  assert.equal(agentSupportsFormat("antigravity", ["gemini"]), true);
  assert.equal(resolveFormatForAgent("antigravity", ["gemini"]), "gemini");
  assert.equal(resolveFormatForAgent("antigravity", ["gemini", "openai"]), "openai");
  assert.equal(resolveFormatForAgent("antigravity", ["openai"]), "openai");
  const { supported, unsupported } = agentsForModel(["gemini"]);
  assert.ok(supported.some((a) => a.id === "antigravity"));
  assert.ok(unsupported.some((a) => a.id === "codex"));
  assert.equal(antigravityWireProtocol({ format: "gemini" }), "genai");
  assert.equal(antigravityWireProtocol({ format: "openai" }), "openai");
  assert.equal(antigravityGatewayUrl("http://gw/v1beta/"), "http://gw");
});

test("Antigravity gemini model writes genai wire straight to the gateway", async () => {
  const home = await scratchHome();
  const calls = [];
  const result = await applyToAgent("antigravity", geminiProfile, {
    home,
    token: "kong-consumer-key",
    userEnv: async (env) => {
      calls.push(env);
      return true;
    },
  });

  assert.equal(result.wireProtocol, "genai");
  assert.equal(
    result.geminiEndpoint,
    "http://localhost:8000/v1beta/models/gemini-2.5-pro:streamGenerateContent",
  );
  assert.match(result.notice, /wireProtocol=genai/);
  assert.doesNotMatch(result.notice, /127\.0\.0\.1|Vertex/);

  const desktop = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(desktop.gateway.wireProtocol, "genai");
  assert.equal(desktop.gateway.url, "http://localhost:8000");
  assert.equal(desktop.gateway.apiKey, "kong-ai-gateway");
  assert.equal(desktop.gateway.customHeaders.apikey, "kong-consumer-key");
  assert.deepEqual(desktop.models.list, [{ modelId: "gemini-2.5-pro" }]);

  const envText = await readFile(result.envFile, "utf8");
  assert.match(envText, /AGY_LLM_GATEWAY_URL='http:\/\/localhost:8000'/);
  assert.match(envText, /AGY_LLM_GATEWAY_WIRE_PROTOCOL='genai'/);
  assert.match(envText, /AGY_LLM_GATEWAY_MODELS='gemini-2.5-pro'/);
  assert.match(envText, /AGY_LLM_GATEWAY_HEADERS='apikey: kong-consumer-key'/);

  assert.equal(calls[0].AGY_LLM_GATEWAY_WIRE_PROTOCOL, "genai");
  assert.equal(calls[0].AGY_LLM_GATEWAY_URL, "http://localhost:8000");

  const status = await agentStatus("antigravity", { home });
  assert.equal(status.wireProtocol, "genai");
});

test("Antigravity openai wire points straight at the gateway and clears a legacy proxy", async () => {
  const home = await scratchHome();
  const root = path.join(home, ".kong-ai-switch");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "antigravity-chat-shim.pid"), "999999\n");
  await writeFile(path.join(root, "antigravity-chat-shim.json"), "{}\n");

  const result = await applyToAgent(
    "antigravity",
    { ...openaiProfile, baseUrl: "http://localhost:8000/openai/v1" },
    { home, token: "k", userEnv: false },
  );
  assert.equal(result.wireProtocol, "openai");
  assert.match(result.notice, /wireProtocol=openai/);
  assert.match(result.notice, /http:\/\/localhost:8000\/openai\/v1\/chat\/completions/);
  assert.doesNotMatch(result.notice, /127\.0\.0\.1/);

  const desktop = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(desktop.gateway.url, "http://localhost:8000/openai");
  assert.equal(desktop.gateway.wireProtocol, "openai");
  const envText = await readFile(result.envFile, "utf8");
  assert.match(envText, /AGY_LLM_GATEWAY_URL='http:\/\/localhost:8000\/openai'/);

  const left = await readdir(root);
  assert.ok(!left.some((f) => f.startsWith("antigravity-chat-shim")));
});

test("Antigravity refuses anthropic-only models", async () => {
  const home = await scratchHome();
  await assert.rejects(
    () => applyToAgent("antigravity", anthropicProfile, { home, userEnv: false }),
    /cannot call "my-claude"/,
  );
});

test("Antigravity helpers preserve unrelated settings keys", () => {
  const desktop = applyAntigravityDesktopSettings(
    { theme: "dark", gateway: { customHeaders: { "X-Cost-Center": "se" } } },
    openaiProfile,
    { token: "k" },
  );
  assert.equal(desktop.theme, "dark");
  assert.equal(desktop.gateway.customHeaders["X-Cost-Center"], "se");
  assert.equal(desktop.gateway.wireProtocol, "openai");
  assert.equal(desktop.gateway.apiKey, "k");

  const keyAuthDesktop = applyAntigravityDesktopSettings(
    { gateway: { customHeaders: { "X-Cost-Center": "se", apikey: "stale" } } },
    {
      ...openaiProfile,
      auth: { preferred: { kind: "key-auth", header: "X-API-Key" } },
    },
    { token: "fresh" },
  );
  assert.equal(keyAuthDesktop.gateway.apiKey, "kong-ai-gateway");
  assert.equal(keyAuthDesktop.gateway.customHeaders["X-Cost-Center"], "se");
  assert.equal(keyAuthDesktop.gateway.customHeaders["X-API-Key"], "fresh");
  assert.equal(keyAuthDesktop.gateway.customHeaders.apikey, undefined);

  const cli = applyAntigravityCliSettings(
    { modelProvider: "gemini", model: "old", title: { type: "command" } },
    openaiProfile,
  );
  assert.equal(cli.model, "my-gpt");
  assert.equal(cli.modelProvider, undefined);
  assert.deepEqual(cli.title, { type: "command" });

  assert.match(applyAntigravityEnv(openaiProfile, { token: "k" }), /AGY_LLM_GATEWAY_MODELS='my-gpt'/);
  assert.doesNotMatch(applyAntigravityEnv(openaiProfile, { token: "k" }), /AGY_LLM_GATEWAY_HEADERS/);
  assert.match(antigravitySourceLine("/tmp/home"), /antigravity\.sh/);
  assert.match(antigravityPathExportLine("/tmp/home"), /kong-ai-switch\/bin/);
  assert.match(buildAntigravityShellWrapper({ home: "/tmp/home" }), /agy\(\) \{/);
  assert.match(buildAntigravityShellWrapper({ home: "/tmp/home" }), /_kas_agy_shim/);
  assert.match(buildAntigravityAgyShim({ home: "/tmp/home" }), /^#!\/bin\/sh\n/);
  assert.match(buildAntigravityAgyShim({ home: "/tmp/home" }), /exec "\$REAL"/);
  assert.match(buildAntigravityShellRcBlock("/tmp/home"), /export PATH=/);
});

test("Antigravity launchctl sets gateway variables", async () => {
  const calls = [];
  const applied = await setAntigravityUserEnv(
    {
      AGY_LLM_GATEWAY_URL: "http://gw",
      AGY_LLM_GATEWAY_API_KEY: "secret",
      AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
      AGY_LLM_GATEWAY_MODELS: "m",
      AGY_LLM_GATEWAY_HEADERS: "X-API-Key: secret",
    },
    {
      platform: "darwin",
      run: async (_cmd, args) => {
        calls.push(args);
      },
    },
  );
  assert.equal(applied, true);
  assert.deepEqual(calls, [
    ["setenv", "AGY_LLM_GATEWAY_URL", "http://gw"],
    ["setenv", "AGY_LLM_GATEWAY_API_KEY", "secret"],
    ["setenv", "AGY_LLM_GATEWAY_WIRE_PROTOCOL", "openai"],
    ["setenv", "AGY_LLM_GATEWAY_MODELS", "m"],
    ["setenv", "AGY_LLM_GATEWAY_HEADERS", "X-API-Key: secret"],
  ]);

  const cleared = [];
  await setAntigravityUserEnv(
    {
      AGY_LLM_GATEWAY_URL: "http://gw",
      AGY_LLM_GATEWAY_API_KEY: "kong-ai-gateway",
      AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
      AGY_LLM_GATEWAY_MODELS: "m",
    },
    {
      platform: "darwin",
      run: async (_cmd, args) => {
        cleared.push(args);
      },
    },
  );
  assert.deepEqual(cleared.at(-1), ["unsetenv", "AGY_LLM_GATEWAY_HEADERS"]);
  assert.equal(await setAntigravityUserEnv({}, { platform: "linux", run: async () => {} }), false);
});

test("Cursor launchctl sets both variables and does not echo the key in errors", async () => {
  const calls = [];
  const applied = await setCursorUserEnv(
    { CURSOR_LOCAL_AGENT_BASE_URL: "http://gw", CURSOR_LOCAL_AGENT_API_KEY: "secret" },
    {
      platform: "darwin",
      run: async (_cmd, args) => {
        calls.push(args);
      },
    },
  );
  assert.equal(applied, true);
  assert.deepEqual(calls, [
    ["setenv", "CURSOR_LOCAL_AGENT_BASE_URL", "http://gw"],
    ["setenv", "CURSOR_LOCAL_AGENT_API_KEY", "secret"],
  ]);

  const skipped = await setCursorUserEnv({}, { platform: "linux", run: async () => calls.push("nope") });
  assert.equal(skipped, false);
  assert.equal(calls.length, 2);

  await assert.rejects(
    () =>
      setCursorUserEnv(
        { CURSOR_LOCAL_AGENT_BASE_URL: "http://gw", CURSOR_LOCAL_AGENT_API_KEY: "secret" },
        {
          platform: "darwin",
          run: async () => {
            const error = new Error("launchctl setenv CURSOR_LOCAL_AGENT_API_KEY secret failed");
            error.code = 1;
            throw error;
          },
        },
      ),
    (error) => {
      assert.match(error.message, /launchctl/);
      assert.equal(error.message.includes("secret"), false);
      return true;
    },
  );
});

test("Cursor env file quotes a key that contains a quote", () => {
  const text = applyCursorLocalEnv(openaiProfile, { token: "a'b" });
  assert.match(text, /CURSOR_LOCAL_AGENT_API_KEY='a'\\''b'/);
});

test("agents declare a vendor for the UI", () => {
  assert.equal(getAgent("claude-code").vendor, "anthropic");
  assert.equal(getAgent("codex").vendor, "openai");
  assert.equal(getAgent("github-copilot").vendor, "github");
  assert.equal(getAgent("claude-desktop").vendor, "anthropic");
  assert.equal(getAgent("claude-desktop").kind, "claude-desktop-3p");
  assert.equal(getAgent("claude-desktop").sharesConfigWith, undefined);
});

test("Claude Desktop profile id is a real UUID", () => {
  const id = getAgent("claude-desktop").profileId;
  assert.match(
    id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
});

test("Claude Desktop writes configLibrary, not ~/.claude/settings.json", async () => {
  const home = await scratchHome();
  const keyAuthProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: { kind: "key-auth", header: "apikey" },
    },
  };

  const result = await applyToAgent("claude-desktop", keyAuthProfile, {
    home,
    token: "my-apikey",
  });

  assert.match(result.file, /Claude-3p[/\\]configLibrary[/\\]/);
  assert.doesNotMatch(result.file, /\.claude[/\\]settings\.json$/);

  const body = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(body.inferenceProvider, "gateway");
  assert.equal(body.inferenceGatewayBaseUrl, "http://localhost:8000");
  assert.equal(body.inferenceCredentialKind, "static");
  assert.equal(body.inferenceModels[0].name, "my-claude");
  assert.equal(body.modelDiscoveryEnabled, false);
  assert.equal(body.inferenceCustomHeaders.apikey, "my-apikey");

  const meta = JSON.parse(
    await readFile(path.join(path.dirname(result.file), "_meta.json"), "utf8"),
  );
  assert.equal(meta.appliedId, getAgent("claude-desktop").profileId);
  assert.ok(meta.entries.some((e) => e.id === meta.appliedId));

  // Claude Code file must stay untouched.
  await assert.rejects(
    () => readFile(path.join(home, ".claude", "settings.json"), "utf8"),
    /ENOENT/,
  );

  const status = await agentStatus("claude-desktop", { home });
  assert.equal(status.configured, true);
  assert.equal(status.model, "my-claude");
  assert.equal(status.baseUrl, "http://localhost:8000");
});

test("Claude Desktop OIDC with a token writes static JWT like Desktop export", async () => {
  const home = await scratchHome();
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        header: "Authorization",
        issuer: "https://idp.example.com/realms/demo",
      },
    },
  };

  const result = await applyToAgent("claude-desktop", oidcProfile, {
    home,
    token: "eyJ-access",
  });
  const body = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(body.inferenceCredentialKind, "static");
  assert.equal(body.inferenceGatewayApiKey, "eyJ-access");
  assert.equal(body.inferenceGatewayOidc, undefined);
  assert.equal(body.inferenceGatewayOidcAuthFlow, undefined);
  assert.equal(body.inferenceGatewayAuthScheme, undefined);
  assert.equal(body.modelDiscoveryEnabled, false);
  // No trailing slash — matches Desktop-exported working profiles.
  assert.equal(body.inferenceGatewayBaseUrl, "http://localhost:8000");
});

test("Claude Desktop OIDC without a token keeps interactive PKCE only", async () => {
  const home = await scratchHome();
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        header: "Authorization",
        issuer: "https://idp.example.com/realms/demo",
      },
    },
  };

  const result = await applyToAgent("claude-desktop", oidcProfile, { home });
  const body = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(body.inferenceCredentialKind, "interactive");
  assert.equal(body.inferenceGatewayOidcAuthFlow, "browser");
  assert.equal(body.inferenceGatewayOidc.issuer, "https://idp.example.com/realms/demo");
  assert.equal(body.inferenceGatewayOidc.clientId, "claude-desktop");
  assert.equal(body.inferenceGatewayApiKey, undefined);
});

test("Claude Desktop Entra OIDC with token is static (no interactive mix)", async () => {
  const home = await scratchHome();
  const payload = Buffer.from(
    JSON.stringify({ azp: "20167183-7ef7-48f2-9763-1d30199e32a9" }),
  ).toString("base64url");
  const token = `hdr.${payload}.sig`;
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        header: "Authorization",
        issuer: "https://login.microsoftonline.com/f177c1d6-50cf-49e0-818a-a0585cbafd8d/v2.0",
      },
    },
  };

  const result = await applyToAgent("claude-desktop", oidcProfile, { home, token });
  const body = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(body.inferenceCredentialKind, "static");
  assert.equal(body.inferenceGatewayApiKey, token);
  assert.equal(body.inferenceGatewayOidc, undefined);
});

test("Claude Desktop Entra OIDC without token needs client id for interactive", async () => {
  const home = await scratchHome();
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        issuer: "https://login.microsoftonline.com/tenant/v2.0",
      },
    },
  };
  await assert.rejects(
    () => applyToAgent("claude-desktop", oidcProfile, { home }),
    /KONG_AI_OIDC_CLIENT_ID/,
  );
});

test("Claude Desktop interactive mode ignores token (never mixes with apiKey)", async () => {
  const home = await scratchHome();
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        header: "Authorization",
        issuer: "https://idp.example.com/realms/demo",
      },
    },
  };

  const result = await applyToAgent("claude-desktop", oidcProfile, {
    home,
    token: "should-be-ignored",
    credentialMode: "interactive",
  });
  const body = JSON.parse(await readFile(result.file, "utf8"));
  assert.equal(body.inferenceCredentialKind, "interactive");
  assert.equal(body.inferenceGatewayApiKey, undefined);
  assert.equal(body.inferenceGatewayOidc.issuer, "https://idp.example.com/realms/demo");
  assert.equal(body.inferenceGatewayOidcAuthFlow, "browser");
});

test("Claude Desktop static mode with token is the default export shape", () => {
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        issuer: "https://idp.example.com/realms/demo",
      },
    },
  };
  const body = buildClaudeDesktopProfile(oidcProfile, {
    token: "eyJ-static",
    credentialMode: "static",
  });
  assert.equal(body.inferenceCredentialKind, "static");
  assert.equal(body.inferenceGatewayApiKey, "eyJ-static");
  assert.equal(body.modelDiscoveryEnabled, false);
  assert.equal(body.inferenceGatewayBaseUrl, "http://localhost:8000");
  assert.equal(body.inferenceModels[0].labelOverride, "Claude Opus");
  assert.equal(body.inferenceGatewayOidc, undefined);
});

test("Claude Desktop trailing slash, discovery, and label override flags", () => {
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        issuer: "https://idp.example.com/realms/demo",
      },
    },
  };
  const withSlash = buildClaudeDesktopProfile(oidcProfile, {
    token: "t",
    trailingSlash: true,
    modelDiscoveryEnabled: true,
    includeLabelOverride: false,
  });
  assert.equal(withSlash.inferenceGatewayBaseUrl, "http://localhost:8000/");
  assert.equal(withSlash.modelDiscoveryEnabled, true);
  assert.equal(withSlash.inferenceModels[0].labelOverride, undefined);

  const interactive = buildClaudeDesktopProfile(oidcProfile, {
    credentialMode: "interactive",
    clientId: "my-client",
    oidcScopes: "openid profile",
    oidcRedirectPort: 53181,
    oidcBearerTokenType: "id_token",
    oidcAppendOfflineAccess: false,
    oidcAuthFlow: "broker",
  });
  assert.equal(interactive.inferenceCredentialKind, "interactive");
  assert.equal(interactive.inferenceGatewayApiKey, undefined);
  assert.equal(interactive.inferenceGatewayOidcAuthFlow, "broker");
  assert.equal(interactive.inferenceGatewayOidc.clientId, "my-client");
  assert.equal(interactive.inferenceGatewayOidc.scopes, "openid profile");
  assert.equal(interactive.inferenceGatewayOidc.redirectPort, 53181);
  assert.equal(interactive.inferenceGatewayOidc.bearerTokenType, "id_token");
  assert.equal(interactive.inferenceGatewayOidc.appendOfflineAccess, false);
});

test("Claude Desktop static mode without token is refused", () => {
  const oidcProfile = {
    ...anthropicProfile,
    requiresAuth: true,
    auth: {
      required: true,
      preferred: {
        kind: "openid-connect",
        issuer: "https://idp.example.com/realms/demo",
      },
    },
  };
  assert.throws(
    () => buildClaudeDesktopProfile(oidcProfile, { credentialMode: "static" }),
    /needs a bearer token/,
  );
});

test("malformed JSON is refused rather than overwritten", async () => {
  const home = await scratchHome();
  await mkdir(path.join(home, ".claude"), { recursive: true });
  const file = path.join(home, ".claude", "settings.json");
  await writeFile(file, "{ broken", "utf8");

  await assert.rejects(() => applyToAgent("claude-code", anthropicProfile, { home }), /not valid JSON/);
  assert.equal(await readFile(file, "utf8"), "{ broken");
});

// ---------------------------------------------------------------------------
// Install detection. The filesystem is injected so these never stat ~/.
// ---------------------------------------------------------------------------

const REAL_HOME = homedir();
const FAKE_HOME = "/tmp/kong-ai-switch-detect";
const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));

function lookupDouble({ entries = {}, plists = {}, dirs = {} } = {}) {
  const calls = [];
  const guard = (file) => {
    calls.push(file);
    if (file === REAL_HOME || file.startsWith(`${REAL_HOME}${path.sep}`)) {
      throw new Error(`lookup touched the real home: ${file}`);
    }
  };
  return {
    calls,
    async stat(file) {
      guard(file);
      const kind = entries[file];
      if (!kind) return null;
      return {
        isFile: () => kind === "file",
        isDirectory: () => kind === "dir",
      };
    },
    async readFile(file) {
      guard(file);
      if (!Object.hasOwn(plists, file)) {
        const error = new Error(`ENOENT: ${file}`);
        error.code = "ENOENT";
        throw error;
      }
      const body = plists[file];
      return Buffer.isBuffer(body) ? body : Buffer.from(body);
    },
    async listDir(dir) {
      guard(dir);
      return dirs[dir] ?? [];
    },
  };
}

function plistXml(bundleId) {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>`
  );
}

async function detect(id, spec = {}) {
  const fs = lookupDouble(spec);
  const found = await detectInstall(id, {
    home: spec.home ?? FAKE_HOME,
    platform: spec.platform ?? "darwin",
    pathEnv: spec.pathEnv ?? "",
    stat: fs.stat,
    readFile: fs.readFile,
    listDir: fs.listDir,
  });
  return { ...found, calls: fs.calls };
}

async function runCli(args, home) {
  try {
    const out = await execFileAsync(process.execPath, [cliPath, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
      timeout: 15000,
    });
    return { code: 0, stdout: out.stdout ?? "", stderr: out.stderr ?? "" };
  } catch (error) {
    return {
      code: typeof error.code === "number" ? error.code : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
}

test("a binary on the explicit search path counts, ahead of PATH and config files", async () => {
  const home = FAKE_HOME;
  const found = await detect("claude-code", {
    home,
    pathEnv: "/custom/bin",
    entries: {
      "/opt/homebrew/bin/claude": "file",
      "/usr/local/bin/claude": "file",
      [path.join(home, ".local", "bin", "claude")]: "file",
      "/custom/bin/claude": "file",
      [path.join(home, ".claude", "settings.json")]: "file",
    },
  });
  assert.equal(found.installed, true);
  assert.equal(found.foundAt, "/opt/homebrew/bin/claude");
});

test("Claude Code's native installer counts when no binary is on the search path", async () => {
  const home = FAKE_HOME;
  const local = path.join(home, ".claude", "local");
  const found = await detect("claude-code", {
    home,
    entries: {
      [local]: "dir",
      [path.join(home, ".claude", "settings.json")]: "file",
    },
  });
  assert.equal(found.foundAt, local);
});

test("version-manager shims are searched before PATH", async () => {
  const home = FAKE_HOME;
  const nvmRoot = path.join(home, ".nvm", "versions", "node");
  const newest = path.join(nvmRoot, "v22.11.0", "bin", "codex");
  const found = await detect("codex", {
    home,
    pathEnv: "/custom/bin",
    entries: {
      [newest]: "file",
      [path.join(nvmRoot, "v20.0.0", "bin", "codex")]: "file",
      "/custom/bin/codex": "file",
      [path.join(home, ".codex", "config.toml")]: "file",
    },
    dirs: { [nvmRoot]: ["v20.0.0", "v22.11.0"] },
  });
  assert.equal(found.foundAt, newest);

  const asdf = path.join(home, ".asdf", "shims", "codex");
  assert.equal((await detect("codex", { home, entries: { [asdf]: "file" } })).foundAt, asdf);

  const fnm = path.join(home, ".fnm", "current", "bin", "claude");
  assert.equal((await detect("claude-code", { home, entries: { [fnm]: "file" } })).foundAt, fnm);

  const volta = path.join(home, ".volta", "bin", "copilot");
  assert.equal((await detect("github-copilot", { home, entries: { [volta]: "file" } })).foundAt, volta);
});

test("PATH is used only after the explicit directories miss", async () => {
  const home = FAKE_HOME;
  const found = await detect("github-copilot", {
    home,
    pathEnv: "/custom/bin",
    entries: {
      "/custom/bin/copilot": "file",
      [path.join(home, ".copilot", "settings.json")]: "file",
      [path.join(home, ".copilot", "kong-ai-switch.env")]: "file",
    },
  });
  assert.equal(found.installed, true);
  assert.equal(found.foundAt, "/custom/bin/copilot");
});

test("Claude Desktop is Claude.app with the Anthropic bundle id", async () => {
  const home = FAKE_HOME;
  const app = "/Applications/Claude.app";
  const plistPath = path.join(app, "Contents", "Info.plist");
  const library = path.join(home, "Library", "Application Support", "Claude-3p", "configLibrary");
  const found = await detect("claude-desktop", {
    home,
    entries: { [app]: "dir", [plistPath]: "file", [library]: "dir" },
    plists: { [plistPath]: plistXml("com.anthropic.claudefordesktop") },
  });
  assert.equal(found.foundAt, app);

  const wrong = await detect("claude-desktop", {
    home,
    entries: { [app]: "dir", [plistPath]: "file" },
    plists: { [plistPath]: plistXml("com.example.not-claude") },
  });
  assert.equal(wrong.installed, false);
  assert.equal(wrong.foundAt, null);

  const userApp = path.join(home, "Applications", "Claude.app");
  const userPlist = path.join(userApp, "Contents", "Info.plist");
  const binaryPlist = Buffer.concat([
    Buffer.from("bplist00"),
    Buffer.from("CFBundleIdentifier"),
    Buffer.from("com.anthropic.claudefordesktop"),
  ]);
  const atHome = await detect("claude-desktop", {
    home,
    entries: { [userApp]: "dir", [userPlist]: "file" },
    plists: { [userPlist]: binaryPlist },
  });
  assert.equal(atHome.foundAt, userApp);
});

test("config files this tool writes do not count as an install", async () => {
  const home = FAKE_HOME;
  const entries = {
    [path.join(home, ".claude", "settings.json")]: "file",
    [path.join(home, "Library", "Application Support", "Claude-3p", "configLibrary")]: "dir",
    [path.join(home, ".codex", "config.toml")]: "file",
    [path.join(home, ".copilot", "settings.json")]: "file",
    [path.join(home, ".copilot", "kong-ai-switch.env")]: "file",
    [path.join(home, ".kong-ai-switch", "cursor-local.env")]: "file",
    [path.join(home, ".antigravity", "settings.json")]: "file",
    [path.join(home, ".kong-ai-switch", "antigravity-gateway.env")]: "file",
    [path.join(home, ".gemini", "antigravity-cli", "settings.json")]: "file",
    [path.join(home, ".hermes")]: "dir",
    [path.join(home, ".hermes", "config.yaml")]: "file",
    [path.join(home, ".openclaw", "openclaw.json")]: "file",
  };
  for (const id of [
    "claude-code",
    "claude-desktop",
    "codex",
    "github-copilot",
    "cursor",
    "antigravity",
    "hermes",
    "openclaw",
  ]) {
    const found = await detect(id, { home, entries });
    assert.equal(found.installed, false, id);
    assert.equal(found.foundAt, null, id);
  }
});

test("stock Cursor paths are not Cursor Private Inference", async () => {
  const cursor = getAgent("cursor");
  assert.deepEqual(cursor.install.ignoreBinaries, ["cursor", "cursor-agent"]);
  assert.deepEqual(cursor.install.ignoreApps, ["Cursor.app"]);
  assert.match(cursor.install.note, /No stable public install path/);
  const home = FAKE_HOME;
  const found = await detect("cursor", {
    home,
    entries: {
      "/Applications/Cursor.app": "dir",
      [path.join(home, "Applications", "Cursor.app")]: "dir",
      "/opt/homebrew/bin/cursor": "file",
      "/usr/local/bin/cursor-agent": "file",
      [path.join(home, ".local", "bin", "cursor")]: "file",
      [path.join(home, ".kong-ai-switch", "cursor-local.env")]: "file",
    },
  });
  assert.equal(found.installed, false);
  assert.equal(found.foundAt, null);
});

test("Antigravity is agy or Antigravity.app, not Gemini.app or settings", async () => {
  const home = FAKE_HOME;
  const bin = path.join(home, ".local", "bin", "agy");
  assert.equal(
    (await detect("antigravity", { home, entries: { [bin]: "file" } })).foundAt,
    bin,
  );

  const app = "/Applications/Antigravity.app";
  const plist = path.join(app, "Contents", "Info.plist");
  const found = await detect("antigravity", {
    home,
    entries: { [app]: "dir", [plist]: "file" },
    plists: {
      [plist]: `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.google.antigravity</string></dict></plist>`,
    },
  });
  assert.equal(found.foundAt, app);

  const gemini = "/Applications/Gemini.app";
  const geminiPlist = path.join(gemini, "Contents", "Info.plist");
  const miss = await detect("antigravity", {
    home,
    entries: {
      [gemini]: "dir",
      [geminiPlist]: "file",
      [path.join(home, ".antigravity", "settings.json")]: "file",
    },
    plists: {
      [geminiPlist]: `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.google.GeminiMacOS</string></dict></plist>`,
    },
  });
  assert.equal(miss.installed, false);
});

test("Hermes is the binary, the hermes-agent checkout, or the app — not the data dir", async () => {
  const home = FAKE_HOME;
  const bin = path.join(home, ".local", "bin", "hermes");
  assert.equal(
    (await detect("hermes", { home, entries: { [bin]: "file", [path.join(home, ".hermes")]: "dir" } })).foundAt,
    bin,
  );

  const checkout = path.join(home, ".hermes", "hermes-agent");
  assert.equal(
    (await detect("hermes", { home, entries: { [checkout]: "dir", [path.join(home, ".hermes")]: "dir" } })).foundAt,
    checkout,
  );

  const app = path.join(home, "Applications", "Hermes.app");
  assert.equal((await detect("hermes", { home, entries: { [app]: "dir" } })).foundAt, app);

  const linux = await detect("hermes", { home, platform: "linux", entries: { [app]: "dir" } });
  assert.equal(linux.installed, false);

  const prev = process.env.HERMES_HOME;
  const relocated = "/tmp/kong-ai-switch-hermes-home";
  process.env.HERMES_HOME = relocated;
  try {
    const found = await detect("hermes", {
      home,
      entries: {
        [relocated]: "dir",
        [path.join(home, ".hermes")]: "dir",
        [path.join(home, ".hermes", "config.yaml")]: "file",
      },
    });
    assert.equal(found.installed, false);
    assert.equal(found.calls.includes(relocated), false);
  } finally {
    if (prev === undefined) delete process.env.HERMES_HOME;
    else process.env.HERMES_HOME = prev;
  }
});

test("OpenClaw is the binary or ~/.openclaw, not OPENCLAW_CONFIG_PATH", async () => {
  const home = FAKE_HOME;
  const bin = "/usr/local/bin/openclaw";
  assert.equal((await detect("openclaw", { home, entries: { [bin]: "file" } })).foundAt, bin);

  const root = path.join(home, ".openclaw");
  assert.equal((await detect("openclaw", { home, entries: { [root]: "dir" } })).foundAt, root);

  const prev = process.env.OPENCLAW_CONFIG_PATH;
  const decoy = "/tmp/kong-ai-switch-openclaw.json";
  process.env.OPENCLAW_CONFIG_PATH = decoy;
  try {
    const found = await detect("openclaw", {
      home,
      entries: {
        [decoy]: "file",
        [path.join(home, ".openclaw", "openclaw.json")]: "file",
      },
    });
    assert.equal(found.installed, false);
    assert.equal(found.foundAt, null);
    assert.equal(found.calls.includes(decoy), false);
  } finally {
    if (prev === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
    else process.env.OPENCLAW_CONFIG_PATH = prev;
  }
});

test("agents text and json report installed, foundAt, and switchable", () => {
  const rows = [
    describeAgent(
      getAgent("claude-code"),
      { file: "/x/.claude/settings.json", configured: true, model: "my-claude", baseUrl: "http://gw" },
      { installed: true, foundAt: "/opt/homebrew/bin/claude" },
    ),
    describeAgent(
      getAgent("codex"),
      { file: "/x/.codex/config.toml", configured: false },
      { installed: false, foundAt: null },
    ),
    describeAgent(
      getAgent("hermes"),
      { file: "/x/.hermes/hermes-agent", configured: false },
      { installed: true, foundAt: "/x/.local/bin/hermes" },
    ),
  ];
  assert.equal(rows[0].installed, true);
  assert.equal(rows[0].foundAt, "/opt/homebrew/bin/claude");
  assert.equal(rows[0].switchable, true);
  assert.equal(rows[0].model, "my-claude");
  assert.equal(rows[1].installed, false);
  assert.equal(rows[1].foundAt, null);
  assert.equal(rows[2].switchable, false);
  const text = formatAgentsTable(rows);
  assert.match(text, /not installed/);
  assert.match(text, /my-claude/);
  assert.match(text, /not switchable/);
});

test("detected-only agents are not offered as switch targets", () => {
  const { supported, unsupported } = agentsForModel("openai");
  assert.equal(supported.some((agent) => agent.id === "hermes" || agent.id === "openclaw"), false);
  assert.equal(unsupported.some((agent) => agent.id === "hermes" || agent.id === "openclaw"), false);
  assert.ok(supported.some((agent) => agent.id === "codex"));
});

test("hermes and openclaw are detected but use and applyToAgent refuse them", async () => {
  const home = await scratchHome();
  await assert.rejects(() => applyToAgent("hermes", openaiProfile, { home }), /not switchable yet/);
  await assert.rejects(() => applyToAgent("openclaw", openaiProfile, { home }), /not switchable yet/);
  assert.deepEqual(await readdir(home), []);

  for (const agent of ["hermes", "openclaw"]) {
    const result = await runCli(["use", "some-model", "--agent", agent], home);
    assert.notEqual(result.code, 0, result.stderr);
    assert.match(`${result.stderr}\n${result.stdout}`, /not switchable yet/);
  }

  const mixed = await runCli(["use", "some-model", "--agent", "hermes,claude-code"], home);
  assert.notEqual(mixed.code, 0);
  assert.match(mixed.stderr, /not switchable yet/);

  const unknown = await runCli(["use", "some-model", "--agent", "emacs"], home);
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /Unknown agent/);
  assert.match(unknown.stderr, /Known agents/);

  assert.deepEqual(await readdir(home), []);
  await assert.rejects(() => readFile(path.join(home, ".hermes", "config.yaml"), "utf8"), /ENOENT/);
  await assert.rejects(() => readFile(path.join(home, ".openclaw", "openclaw.json"), "utf8"), /ENOENT/);
  await assert.rejects(() => readFile(path.join(home, ".claude", "settings.json"), "utf8"), /ENOENT/);
});
