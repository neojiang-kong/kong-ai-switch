/**
 * Lifecycle helpers for the local Responses SSE shim used by Codex.
 */

import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_SHIM_PORT = 17832;
export const DEFAULT_SHIM_HOST = "127.0.0.1";

const SHIM_SCRIPT = fileURLToPath(new URL("./responsesSseShim.js", import.meta.url));

export function shimPaths(home = homedir()) {
  const root = path.join(home, ".kong-ai-switch");
  return {
    root,
    config: path.join(root, "responses-shim.json"),
    pid: path.join(root, "responses-shim.pid"),
  };
}

export function shimListenUrl(host = DEFAULT_SHIM_HOST, port = DEFAULT_SHIM_PORT) {
  return `http://${host}:${port}`;
}

async function readPid(pidPath) {
  try {
    const raw = (await readFile(pidPath, "utf8")).trim();
    const pid = Number(raw);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function health(listenUrl, { fetchImpl = globalThis.fetch, timeoutMs = 800 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${listenUrl}/health`, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function writeShimConfig(configPath, upstreamBaseUrl) {
  const payload = {
    upstreamBaseUrl: String(upstreamBaseUrl || "").replace(/\/+$/, ""),
    updatedAt: new Date().toISOString(),
  };
  await writeFile(configPath, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
  return payload;
}

async function startShim({ host, port, configPath, pidPath }) {
  const child = spawn(process.execPath, [SHIM_SCRIPT, "--listen", `${host}:${port}`, "--config", configPath], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
  if (!child.pid) throw new Error("failed to start responses SSE shim");
  await writeFile(pidPath, `${child.pid}\n`, { mode: 0o600 });
  return child.pid;
}

/**
 * Ensure a local Responses SSE shim is running for `upstreamBaseUrl`.
 * Returns the base URL Codex should use (`http://127.0.0.1:17832`).
 */
export async function ensureCodexResponsesShim(
  upstreamBaseUrl,
  {
    home = homedir(),
    host = DEFAULT_SHIM_HOST,
    port = DEFAULT_SHIM_PORT,
    fetchImpl = globalThis.fetch,
  } = {},
) {
  const origin = String(upstreamBaseUrl || "").trim().replace(/\/+$/, "");
  if (!origin) throw new Error("upstreamBaseUrl is required for the Responses SSE shim");

  const paths = shimPaths(home);
  await mkdir(paths.root, { recursive: true });
  await writeShimConfig(paths.config, origin);

  const listenUrl = shimListenUrl(host, port);
  const existingPid = await readPid(paths.pid);
  if (existingPid && pidAlive(existingPid)) {
    const ok = await health(listenUrl, { fetchImpl });
    if (ok?.ok) {
      return { listenUrl, port, host, pid: existingPid, reused: true, upstreamBaseUrl: origin };
    }
  }

  if (existingPid && pidAlive(existingPid)) {
    try {
      process.kill(existingPid, "SIGTERM");
    } catch {
      /* ignore */
    }
  }

  const pid = await startShim({ host, port, configPath: paths.config, pidPath: paths.pid });

  // Wait briefly for listen.
  let ready = null;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 50));
    ready = await health(listenUrl, { fetchImpl });
    if (ready?.ok) break;
  }
  if (!ready?.ok) {
    throw new Error(
      `responses SSE shim started (pid ${pid}) but did not become healthy on ${listenUrl}`,
    );
  }

  return { listenUrl, port, host, pid, reused: false, upstreamBaseUrl: origin };
}

/** Best-effort stop for tests / cleanup. */
export async function stopCodexResponsesShim({ home = homedir() } = {}) {
  const paths = shimPaths(home);
  const pid = await readPid(paths.pid);
  if (pid && pidAlive(pid)) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* ignore */
    }
  }
  try {
    await unlink(paths.pid);
  } catch {
    /* ignore */
  }
}

const LEGACY_ANTIGRAVITY_PROXY_PORT = 17833;
const LEGACY_ANTIGRAVITY_PROXY_SCRIPT = "antigravityChatShim.js";

/** Pids listening on a local TCP port whose command line runs `script`. */
async function listenersRunning(port, script) {
  const run = (cmd, args) =>
    new Promise((resolve) => {
      const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("error", () => resolve(""));
      child.on("close", () => resolve(out));
    });
  const pids = (await run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]))
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  const hits = [];
  for (const pid of pids) {
    const cmdline = await run("ps", ["-o", "command=", "-p", String(pid)]);
    if (cmdline.includes(script)) hits.push(pid);
  }
  return hits;
}

/**
 * Stop and forget the local Antigravity proxy that 0.2.22 pre-releases ran.
 * Antigravity now always talks straight to Kong; nothing here starts a proxy.
 * The port sweep only runs for the real home, since it is machine-wide.
 */
export async function stopLegacyAntigravityProxy({ home = homedir() } = {}) {
  const root = path.join(home, ".kong-ai-switch");
  const pidFile = path.join(root, "antigravity-chat-shim.pid");
  const configFile = path.join(root, "antigravity-chat-shim.json");
  const pids = new Set();
  const pid = await readPid(pidFile);
  if (pid && pidAlive(pid)) pids.add(pid);
  if (home === homedir()) {
    for (const p of await listenersRunning(
      LEGACY_ANTIGRAVITY_PROXY_PORT,
      LEGACY_ANTIGRAVITY_PROXY_SCRIPT,
    )) {
      pids.add(p);
    }
  }
  for (const p of pids) {
    try {
      process.kill(p, "SIGTERM");
    } catch {
      /* ignore */
    }
  }
  for (const f of [pidFile, configFile]) {
    try {
      await unlink(f);
    } catch {
      /* ignore */
    }
  }
  return { stopped: [...pids] };
}
