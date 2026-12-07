import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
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
  assert.deepEqual(next.modelPicker, {
    replaceBuiltInOptions: true,
    options: [{ model: "id/a", label: "A" }],
  });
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
