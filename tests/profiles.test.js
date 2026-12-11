/**
 * Named routing profiles for Claude Code.
 *
 * official clears Switch-owned keys. <env>/<model> re-runs use.
 * The pointer is agents["claude-code"].activeProfile in state.json.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyToAgent } from "../src/config/agents.js";
import {
  HARNESSES_WARNING,
  buildProfileRows,
  detectKongHarnesses,
  effectiveProfileId,
  modelSelector,
  parseProfileRef,
  withActiveFlag,
} from "../src/config/profiles.js";

const CLI = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));

const claudeProfile = {
  id: "gw:my-claude",
  name: "my-claude",
  displayName: "Claude Opus",
  format: "anthropic",
  formats: ["anthropic"],
  baseUrl: "http://127.0.0.1:9",
  clientModelId: "my-claude",
  gatewayName: "GW",
  requiresAuth: false,
  auth: { required: false },
  targets: [],
};

const slashedProfile = {
  ...claudeProfile,
  id: "gw:bedrock/opus",
  name: "bedrock/opus",
  displayName: "Bedrock Opus",
  clientModelId: "bedrock/opus",
};

const openaiProfile = {
  id: "gw:my-gpt",
  name: "my-gpt",
  displayName: "GPT",
  format: "openai",
  formats: ["openai"],
  baseUrl: "http://127.0.0.1:9/openai",
  clientModelId: "my-gpt",
  gatewayName: "GW",
  requiresAuth: false,
  auth: { required: false },
  targets: [],
};

async function scratchHome() {
  return mkdtemp(path.join(tmpdir(), "kong-profiles-"));
}

async function seedEnv(home, { name = "acme", profiles = [claudeProfile] } = {}) {
  const dir = path.join(home, ".kong-ai-switch");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "config.json"),
    JSON.stringify({
      version: 1,
      active: name,
      environments: { [name]: { name, region: "us", proxyUrl: null } },
    }),
  );
  await writeFile(
    path.join(dir, "state.json"),
    JSON.stringify({
      version: 2,
      environments: {
        [name]: { syncedAt: "t", region: "us", gateways: [], profiles, current: null },
      },
    }),
  );
}

function cli(home, args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      KONNECT_TOKEN: "",
      KONG_AI_TOKEN: "",
    },
    encoding: "utf8",
  });
  let json = null;
  if (result.stdout) {
    try {
      json = JSON.parse(result.stdout);
    } catch {
      json = null;
    }
  }
  return { status: result.status, json, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

test("official and anthropic are the same built-in profile", () => {
  const official = parseProfileRef("official");
  const alias = parseProfileRef("ANTHROPIC");
  assert.equal(official.error, null);
  assert.equal(official.ref.kind, "official");
  assert.equal(official.ref.id, "official");
  assert.equal(alias.ref.id, "official");
  assert.match(parseProfileRef("").error, /No profile/);
  assert.match(parseProfileRef("my-claude").error, /not a profile id/);
});

test("env/model splits on the first slash", () => {
  const { ref, error } = parseProfileRef("acme/bedrock/opus");
  assert.equal(error, null);
  assert.equal(ref.env, "acme");
  assert.equal(ref.model, "bedrock/opus");
  assert.equal(ref.id, "acme/bedrock/opus");
});

test("duplicate model names use the catalogue id", () => {
  const profiles = [
    { ...claudeProfile, name: "shared", id: "g1:shared" },
    { ...claudeProfile, name: "shared", id: "g2:shared" },
  ];
  assert.equal(modelSelector(profiles, profiles[1]), "g2:shared");
  assert.equal(modelSelector([claudeProfile], claudeProfile), "my-claude");
});

test("openai-only models are not Claude Code profiles", () => {
  const rows = buildProfileRows(
    { environments: { acme: { name: "acme" } } },
    {
      environments: {
        acme: { profiles: [claudeProfile, openaiProfile] },
      },
    },
  );
  assert.deepEqual(rows.map((row) => row.id), ["official", "acme/my-claude"]);
});

test("live settings win over a stale pointer", () => {
  const rows = buildProfileRows(
    { environments: { acme: { name: "acme" } } },
    { environments: { acme: { profiles: [claudeProfile] } } },
  );
  const configured = {
    configured: true,
    baseUrl: claudeProfile.baseUrl,
    model: claudeProfile.clientModelId,
  };
  assert.equal(
    effectiveProfileId({ stored: "official", claudeStatus: configured, rows }),
    "acme/my-claude",
  );
  assert.equal(
    effectiveProfileId({
      stored: { env: "acme", model: "my-claude" },
      claudeStatus: { configured: false },
      rows,
    }),
    "official",
  );
  const marked = withActiveFlag(rows, "official");
  assert.equal(marked.find((row) => row.active).id, "official");
});

test("kong-harnesses is detected from its directory or executable, and absent otherwise", async () => {
  const home = "/tmp/kas-profiles-home";
  const absent = await detectKongHarnesses({
    home,
    pathEnv: "",
    platform: "linux",
    binaryDirs: [],
    stat: async () => {
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  });
  assert.equal(absent.detected, false);

  const dir = await detectKongHarnesses({
    home,
    pathEnv: "",
    platform: "linux",
    binaryDirs: [],
    stat: async (file) => {
      if (file === path.join(home, ".kong-harnesses")) return { isDirectory: () => true };
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  });
  assert.equal(dir.detected, true);
  assert.ok(dir.found[0].endsWith(".kong-harnesses"));

  const binDir = "/opt/fake/bin";
  const executable = await detectKongHarnesses({
    home,
    pathEnv: binDir,
    platform: "linux",
    binaryDirs: [],
    stat: async (file) => {
      if (file === path.join(binDir, "kong-harnesses")) {
        return { isDirectory: () => false, isFile: () => true, mode: 0o755 };
      }
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  });
  assert.equal(executable.detected, true);

  const notExecutable = await detectKongHarnesses({
    home,
    pathEnv: binDir,
    platform: "linux",
    binaryDirs: [],
    stat: async (file) => {
      if (file === path.join(binDir, "kong-harnesses")) {
        return { isDirectory: () => false, isFile: () => true, mode: 0o644 };
      }
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  });
  assert.equal(notExecutable.detected, false);
});

test("profile list starts on official and hides models Claude Code cannot call", async () => {
  const home = await scratchHome();
  await seedEnv(home, { profiles: [claudeProfile, openaiProfile] });
  const listed = cli(home, ["profile", "list", "--json"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.json.activeProfile.id, "official");
  assert.deepEqual(
    listed.json.profiles.map((row) => row.id),
    ["official", "acme/my-claude"],
  );
  assert.equal(listed.json.profiles[0].active, true);
  assert.equal(listed.json.agent, "claude-code");

  const human = cli(home, ["profile", "list"]);
  assert.match(human.stdout, /official/);
  assert.match(human.stdout, /routing modes, not saved snapshots/);
  assert.doesNotMatch(human.stdout, /my-gpt/);
});

test("profile use and use record the Kong profile; official clears only Switch-owned keys", async () => {
  const home = await scratchHome();
  await seedEnv(home, { profiles: [claudeProfile, slashedProfile, openaiProfile] });

  const used = cli(home, ["use", "my-claude", "--env", "acme", "--json"]);
  assert.equal(used.status, 0, used.stderr);
  assert.equal(used.json.activeProfile.id, "acme/my-claude");
  assert.equal(used.json.activeProfile.kind, "kong");

  const settingsPath = path.join(home, ".claude", "settings.json");
  const mid = JSON.parse(await readFile(settingsPath, "utf8"));
  mid.env.MY_VAR = "keep";
  mid.theme = "dark";
  await writeFile(settingsPath, JSON.stringify(mid) + "\n");

  const state = JSON.parse(await readFile(path.join(home, ".kong-ai-switch", "state.json"), "utf8"));
  assert.deepEqual(state.agents["claude-code"].activeProfile, { env: "acme", model: "my-claude" });

  const listed = cli(home, ["profile", "list", "--json"]);
  assert.equal(listed.json.activeProfile.id, "acme/my-claude");

  const slashed = cli(home, ["profile", "use", "acme/bedrock/opus", "--json"]);
  assert.equal(slashed.status, 0, slashed.stderr);
  assert.equal(slashed.json.model, "bedrock/opus");
  assert.equal(slashed.json.activeProfile.id, "acme/bedrock/opus");
  const afterSlash = JSON.parse(await readFile(settingsPath, "utf8"));
  assert.equal(afterSlash.env.ANTHROPIC_MODEL, "bedrock/opus");
  assert.equal(afterSlash.env.MY_VAR, "keep");
  assert.equal(afterSlash.theme, "dark");

  const official = cli(home, ["profile", "use", "anthropic", "--json"]);
  assert.equal(official.status, 0, official.stderr);
  assert.equal(official.json.activeProfile.id, "official");
  assert.equal(official.json.cleared, true);
  assert.ok(official.json.clearedKeys.includes("ANTHROPIC_BASE_URL"));
  const cleared = JSON.parse(await readFile(settingsPath, "utf8"));
  assert.equal(cleared.env.MY_VAR, "keep");
  assert.equal(cleared.env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(cleared.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(cleared.env.ANTHROPIC_MODEL, undefined);
  assert.equal(cleared.theme, "dark");

  const pointer = JSON.parse(await readFile(path.join(home, ".kong-ai-switch", "state.json"), "utf8"));
  assert.equal(pointer.agents["claude-code"].activeProfile, "official");

  const again = cli(home, ["profile", "use", "official", "--json"]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.json.cleared, false);
  assert.equal(again.json.activeProfile.id, "official");

  const back = cli(home, ["profile", "list", "--json"]);
  assert.equal(back.json.activeProfile.id, "official");
  assert.equal(back.json.profiles.find((row) => row.id === "acme/my-claude").active, false);
});

test("a stale official pointer does not hide a gateway Claude Code is still using", async () => {
  const home = await scratchHome();
  await seedEnv(home);
  await applyToAgent("claude-code", claudeProfile, { home });
  const statePath = path.join(home, ".kong-ai-switch", "state.json");
  const state = JSON.parse(await readFile(statePath, "utf8"));
  state.agents = { "claude-code": { activeProfile: "official" } };
  await writeFile(statePath, JSON.stringify(state));

  const listed = cli(home, ["profile", "list", "--json"]);
  assert.equal(listed.json.activeProfile.id, "acme/my-claude");
});

test("disconnect and clear are not commands", async () => {
  const home = await scratchHome();
  for (const command of ["disconnect", "clear"]) {
    const result = cli(home, [command, "--json"]);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, new RegExp(`Unknown command "${command}"`));
  }
});

test("profile use refuses other agents and an env flag that disagrees with the id", async () => {
  const home = await scratchHome();
  await seedEnv(home);
  const codex = cli(home, ["profile", "use", "official", "--agent", "codex", "--json"]);
  assert.equal(codex.status, 1);
  assert.match(codex.json.error, /Claude Code routing modes only/);

  const mismatch = cli(home, ["profile", "use", "acme/my-claude", "--env", "other", "--json"]);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.json.error, /not "other"/);
});

test("a detectable kong-harnesses install warns and does not block official", async () => {
  const home = await scratchHome();
  await seedEnv(home);
  await mkdir(path.join(home, ".kong-harnesses"), { recursive: true });
  const result = cli(home, ["profile", "use", "official", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.ok, true);
  assert.equal(result.json.activeProfile.id, "official");
  assert.equal(result.json.harnessesWarning, HARNESSES_WARNING);
  assert.match(result.stderr, /kong-harnesses/);
});
