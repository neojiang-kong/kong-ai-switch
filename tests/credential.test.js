/**
 * Tests for stored model credentials and auth-kind selection on switch.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  setModelCredential,
  getModelCredential,
  deleteModelCredential,
  setDefaultCredential,
  getDefaultCredential,
  deleteDefaultCredential,
  resolveModelCredential,
  _resetCredentialMemory,
} from "../src/config/secrets.js";
import { putEnvironmentState, writeState, readState } from "../src/config/store.js";
import { resolveProfile } from "../src/config/store.js";

const anthropicProfile = {
  id: "gw:claudecode",
  name: "claudecode",
  displayName: "Claude Code",
  format: "anthropic",
  baseUrl: "http://localhost:8000",
  clientModelId: "claudecode",
  requiresAuth: true,
  auth: {
    required: true,
    preferred: { kind: "key-auth", header: "apikey", storable: true },
    strategies: [{ kind: "key-auth", header: "apikey", storable: true }],
  },
};

test("a model credential round-trips through memory when keychain is off", async () => {
  _resetCredentialMemory();
  const backend = await setModelCredential("mine", "claudecode", "my-key", { keychain: false });
  assert.equal(backend, "file");
  assert.equal(await getModelCredential("mine", "claudecode", { keychain: false }), "my-key");
  assert.equal(await deleteModelCredential("mine", "claudecode", { keychain: false }), true);
  assert.equal(await getModelCredential("mine", "claudecode", { keychain: false }), null);
});

test("environment default key is used when no per-model override exists", async () => {
  _resetCredentialMemory();
  await setDefaultCredential("mine", "shared-key", { keychain: false });
  const resolved = await resolveModelCredential("mine", "claudecode", {
    kind: "key-auth",
    keychain: false,
  });
  assert.equal(resolved.credential, "shared-key");
  assert.equal(resolved.source, "default");

  await setModelCredential("mine", "claudecode", "override-key", { keychain: false });
  const overridden = await resolveModelCredential("mine", "claudecode", {
    kind: "key-auth",
    keychain: false,
  });
  assert.equal(overridden.credential, "override-key");
  assert.equal(overridden.source, "model");

  await deleteModelCredential("mine", "claudecode", { keychain: false });
  const again = await resolveModelCredential("mine", "other-model", {
    kind: "key-auth",
    keychain: false,
  });
  assert.equal(again.credential, "shared-key");
  assert.equal(again.source, "default");

  assert.equal(await getDefaultCredential("mine", { keychain: false }), "shared-key");
  await deleteDefaultCredential("mine", { keychain: false });
  assert.equal(await getDefaultCredential("mine", { keychain: false }), null);
});

test("resolveModelCredential prefers explicit, then env, then storage", async () => {
  _resetCredentialMemory();
  const prev = process.env.KONG_AI_TOKEN;
  process.env.KONG_AI_TOKEN = "from-env";
  try {
    const resolved = await resolveModelCredential("mine", "claudecode", {
      explicit: "explicit-key",
      kind: "key-auth",
      keychain: false,
    });
    assert.equal(resolved.credential, "explicit-key");
    assert.equal(resolved.source, "explicit");

    const fromEnv = await resolveModelCredential("mine", "claudecode", {
      kind: "key-auth",
      keychain: false,
    });
    assert.equal(fromEnv.credential, "from-env");
    assert.equal(fromEnv.source, "KONG_AI_TOKEN");
  } finally {
    if (prev === undefined) delete process.env.KONG_AI_TOKEN;
    else process.env.KONG_AI_TOKEN = prev;
  }
});

test("OIDC models never read a stored key", async () => {
  _resetCredentialMemory();
  await setDefaultCredential("mine", "shared-key", { keychain: false });
  const resolved = await resolveModelCredential("mine", "claudecode", {
    kind: "openid-connect",
    keychain: false,
  });
  assert.equal(resolved.credential, null);
  assert.equal(resolved.expiring, true);
});

test("resolveProfile finds a model by name from cached state", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kong-cred-"));
  const statePath = path.join(dir, "state.json");
  await mkdir(dir, { recursive: true });
  await writeState(
    putEnvironmentState({}, "mine", {
      syncedAt: new Date().toISOString(),
      region: "us",
      gateways: [],
      profiles: [anthropicProfile],
      current: null,
    }),
    statePath,
  );

  const state = await readState(statePath);
  const entry = state.environments.mine;
  const { profile, error } = resolveProfile(entry.profiles, "claudecode");
  assert.equal(error, null);
  assert.equal(profile.name, "claudecode");
});
