import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildModelPickerOptions,
  selectPublishBaseUrl,
  applyModelPicker,
  publishModelPicker,
  clearPublishedModelPicker,
  normalizeBaseUrl,
} from "../src/config/modelPicker.js";

const shared = "https://gw.example.com";

function profile(overrides) {
  return {
    name: "m",
    displayName: "M",
    format: "anthropic",
    formats: ["anthropic"],
    baseUrl: shared,
    clientModelId: "id/m",
    targets: [{ model: "upstream-m", provider: "p" }],
    claudeCode: { ok: true },
    ...overrides,
  };
}

test("normalizeBaseUrl strips trailing slashes", () => {
  assert.equal(normalizeBaseUrl("https://x/"), "https://x");
});

test("buildModelPickerOptions uses clientModelId and skips duplicates", () => {
  const options = buildModelPickerOptions([
    profile({ name: "a", displayName: "Alpha", clientModelId: "id/a" }),
    profile({ name: "a2", displayName: "Alpha2", clientModelId: "id/a" }),
    profile({ name: "b", displayName: "Beta", clientModelId: "id/b", targets: [] }),
  ]);
  assert.equal(options.length, 2);
  assert.equal(options[0].model, "id/a");
  assert.equal(options[0].label, "Alpha");
  assert.equal(options[0].description, "upstream-m");
  assert.equal(options[1].model, "id/b");
  assert.equal(options[1].description, undefined);
});

test("selectPublishBaseUrl prefers current Claude Code base URL", () => {
  const profiles = [
    profile({ name: "one", baseUrl: "https://a.example", clientModelId: "1" }),
    profile({ name: "two", baseUrl: "https://b.example", clientModelId: "2" }),
    profile({ name: "three", baseUrl: "https://b.example", clientModelId: "3" }),
  ];
  const selected = selectPublishBaseUrl(profiles, { currentBaseUrl: "https://a.example/" });
  assert.equal(selected.baseUrl, "https://a.example");
  assert.equal(selected.profiles.length, 1);
});

test("selectPublishBaseUrl falls back to the largest group", () => {
  const profiles = [
    profile({ name: "one", baseUrl: "https://a.example", clientModelId: "1" }),
    profile({ name: "two", baseUrl: "https://b.example", clientModelId: "2" }),
    profile({ name: "three", baseUrl: "https://b.example", clientModelId: "3" }),
  ];
  const selected = selectPublishBaseUrl(profiles);
  assert.equal(selected.baseUrl, "https://b.example");
  assert.equal(selected.profiles.length, 2);
});

test("openai-only profiles are excluded from the picker", () => {
  const profiles = [
    profile({
      name: "gpt",
      format: "openai",
      formats: ["openai"],
      clientModelId: "gpt",
      claudeCode: { ok: false },
    }),
    profile({ name: "opus", clientModelId: "opus" }),
  ];
  const selected = selectPublishBaseUrl(profiles);
  assert.equal(selected.profiles.length, 1);
  assert.equal(selected.profiles[0].name, "opus");
});

test("applyModelPicker writes modelPicker and aligns base URL", () => {
  const next = applyModelPicker(
    { theme: "dark", env: { MY: "1" } },
    {
      options: [{ model: "id/a", label: "A" }],
      baseUrl: shared,
      replaceBuiltInOptions: true,
    },
  );
  assert.equal(next.theme, "dark");
  assert.equal(next.env.MY, "1");
  assert.equal(next.env.ANTHROPIC_BASE_URL, shared);
  assert.equal(next.env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT, "1");
  assert.equal(next.env.ANTHROPIC_MODEL, "id/a");
  assert.deepEqual(next.modelPicker, {
    replaceBuiltInOptions: true,
    options: [{ model: "id/a", label: "A" }],
  });
});

test("applyModelPicker strips conflicting CUSTOM_/DEFAULT_ aliases when replacing", () => {
  const next = applyModelPicker(
    {
      env: {
        ANTHROPIC_BASE_URL: "https://old.example",
        ANTHROPIC_AUTH_TOKEN: "keep-me",
        ANTHROPIC_CUSTOM_HEADERS: "X-API-Key: secret",
        ANTHROPIC_CUSTOM_MODEL_OPTION: "claudecode",
        ANTHROPIC_CUSTOM_MODEL_OPTION_NAME: "Claude via Gateway",
        ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION: "old",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "claudecode",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "claudecode",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "claudecode",
        ANTHROPIC_SMALL_FAST_MODEL: "claudecode",
        ANTHROPIC_MODEL: "not-in-list",
        CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: "1",
      },
    },
    {
      options: [
        { model: "kong/a", label: "A" },
        { model: "kong/b", label: "B" },
      ],
      baseUrl: shared,
      replaceBuiltInOptions: true,
    },
  );
  assert.equal(next.env.ANTHROPIC_AUTH_TOKEN, "keep-me");
  assert.equal(next.env.ANTHROPIC_CUSTOM_HEADERS, "X-API-Key: secret");
  assert.equal(next.env.ANTHROPIC_BASE_URL, shared);
  assert.equal(next.env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT, "1");
  assert.equal(next.env.ANTHROPIC_MODEL, "kong/a");
  assert.equal(next.env.ANTHROPIC_CUSTOM_MODEL_OPTION, undefined);
  assert.equal(next.env.ANTHROPIC_CUSTOM_MODEL_OPTION_NAME, undefined);
  assert.equal(next.env.ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION, undefined);
  assert.equal(next.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, undefined);
  assert.equal(next.env.ANTHROPIC_DEFAULT_OPUS_MODEL, undefined);
  assert.equal(next.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined);
  assert.equal(next.env.ANTHROPIC_SMALL_FAST_MODEL, undefined);
});

test("applyModelPicker keeps ANTHROPIC_MODEL when it is already a published option", () => {
  const next = applyModelPicker(
    { env: { ANTHROPIC_MODEL: "kong/b" } },
    {
      options: [
        { model: "kong/a", label: "A" },
        { model: "kong/b", label: "B" },
      ],
      baseUrl: shared,
      replaceBuiltInOptions: true,
    },
  );
  assert.equal(next.env.ANTHROPIC_MODEL, "kong/b");
});

test("applyModelPicker leaves aliases alone when not replacing built-ins", () => {
  const next = applyModelPicker(
    {
      env: {
        ANTHROPIC_CUSTOM_MODEL_OPTION: "claudecode",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "claudecode",
        ANTHROPIC_MODEL: "keep",
      },
    },
    {
      options: [{ model: "kong/a", label: "A" }],
      baseUrl: shared,
      replaceBuiltInOptions: false,
    },
  );
  assert.equal(next.env.ANTHROPIC_CUSTOM_MODEL_OPTION, "claudecode");
  assert.equal(next.env.ANTHROPIC_DEFAULT_SONNET_MODEL, "claudecode");
  assert.equal(next.env.ANTHROPIC_MODEL, "keep");
});

test("publishModelPicker writes settings and clear removes it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kong-ai-picker-"));
  const file = path.join(dir, "settings.json");
  const result = await publishModelPicker(
    [
      profile({ name: "opus", displayName: "Opus", clientModelId: "bedrock/opus" }),
      profile({ name: "glm", displayName: "GLM", clientModelId: "zai/glm" }),
    ],
    { file, replaceBuiltInOptions: true },
  );
  assert.equal(result.options.length, 2);
  assert.equal(result.baseUrl, shared);

  const written = JSON.parse(await readFile(file, "utf8"));
  assert.equal(written.modelPicker.options.length, 2);
  assert.equal(written.env.ANTHROPIC_BASE_URL, shared);

  const cleared = await clearPublishedModelPicker({ file });
  assert.equal(cleared.cleared, true);
  const after = JSON.parse(await readFile(file, "utf8"));
  assert.equal(after.modelPicker, undefined);
});

test("clearPublishedModelPicker also strips conflicting aliases", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kong-ai-picker-"));
  const file = path.join(dir, "settings.json");
  await publishModelPicker([profile({ name: "opus", clientModelId: "bedrock/opus" })], { file });
  const mid = JSON.parse(await readFile(file, "utf8"));
  mid.env.ANTHROPIC_CUSTOM_MODEL_OPTION = "claudecode";
  mid.env.ANTHROPIC_DEFAULT_SONNET_MODEL = "claudecode";
  await writeFile(file, JSON.stringify(mid, null, 2));
  await clearPublishedModelPicker({ file });
  const after = JSON.parse(await readFile(file, "utf8"));
  assert.equal(after.modelPicker, undefined);
  assert.equal(after.env.ANTHROPIC_CUSTOM_MODEL_OPTION, undefined);
  assert.equal(after.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined);
  assert.equal(after.env.ANTHROPIC_BASE_URL, shared);
});
