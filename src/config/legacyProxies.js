/**
 * Cleanup for local proxies that earlier releases ran between agents and Kong.
 * Every agent now talks straight to Kong AI Gateway; nothing here starts one.
 */

import { spawn } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

async function readPid(pidPath) {
  try {
    const raw = (await readFile(pidPath, "utf8")).trim();
    const pid = Number(raw);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(out));
  });
}

/** True when `pid` is alive and its command line runs `script`. */
async function runsScript(pid, script) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return (await run("ps", ["-o", "command=", "-p", String(pid)])).includes(script);
}

/** Pids listening on a local TCP port whose command line runs `script`. */
async function listenersRunning(port, script) {
  const pids = (await run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]))
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  const hits = [];
  for (const pid of pids) {
    if (await runsScript(pid, script)) hits.push(pid);
  }
  return hits;
}

/**
 * Stop a legacy proxy and remove its pid/config files. Only processes running
 * the old script are signalled. The port sweep only runs for the real home,
 * since it is machine-wide.
 */
async function stopLegacyProxy({ home, port, script, files }) {
  const root = path.join(home, ".kong-ai-switch");
  const [pidFile, configFile] = files.map((f) => path.join(root, f));
  const pids = new Set();
  const pid = await readPid(pidFile);
  if (pid && (await runsScript(pid, script))) pids.add(pid);
  if (home === homedir()) {
    for (const p of await listenersRunning(port, script)) pids.add(p);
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

/** Stop and forget the local Antigravity proxy that 0.2.22 pre-releases ran. */
export function stopLegacyAntigravityProxy({ home = homedir() } = {}) {
  return stopLegacyProxy({
    home,
    port: 17833,
    script: "antigravityChatShim.js",
    files: ["antigravity-chat-shim.pid", "antigravity-chat-shim.json"],
  });
}

/** Stop and forget the local Codex Responses proxy that 0.2.17–0.2.22 ran. */
export function stopLegacyCodexProxy({ home = homedir() } = {}) {
  return stopLegacyProxy({
    home,
    port: 17832,
    script: "responsesSseShim.js",
    files: ["responses-shim.pid", "responses-shim.json"],
  });
}
