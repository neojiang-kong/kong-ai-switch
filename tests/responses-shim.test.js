import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createResponsesSseShimServer,
  responsesJsonToSse,
} from "../src/proxy/responsesSseShim.js";
import { ensureCodexResponsesShim, stopCodexResponsesShim } from "../src/proxy/shimControl.js";

test("responsesJsonToSse emits response.completed for Codex", () => {
  const sse = responsesJsonToSse({
    id: "resp_test",
    status: "completed",
    output: [
      {
        id: "msg_1",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "pong" }],
      },
    ],
  });
  assert.match(sse, /event: response\.created/);
  assert.match(sse, /event: response\.output_text\.delta/);
  assert.match(sse, /"delta":"pong"/);
  assert.match(sse, /event: response\.completed/);
  assert.match(sse, /"id":"resp_test"/);
});

test("shim converts upstream JSON /responses into SSE", async () => {
  const upstream = createServer((req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/responses");
    const body = JSON.stringify({
      id: "resp_up",
      status: "completed",
      output: [
        {
          id: "msg_1",
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "pong" }],
        },
      ],
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;

  const home = await mkdtemp(path.join(tmpdir(), "kas-shim-"));
  await mkdir(path.join(home, ".kong-ai-switch"), { recursive: true });
  const configPath = path.join(home, ".kong-ai-switch", "responses-shim.json");
  await writeFile(
    configPath,
    JSON.stringify({ upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}` }),
  );

  const shim = createResponsesSseShimServer({ configPath });
  await new Promise((resolve) => shim.listen(0, "127.0.0.1", resolve));
  const shimPort = shim.address().port;

  const res = await fetch(`http://127.0.0.1:${shimPort}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: "test-key" },
    body: JSON.stringify({ model: "openai", input: "hi", stream: true }),
  });
  assert.equal(res.status, 200);
  assert.match(String(res.headers.get("content-type")), /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /event: response\.completed/);
  assert.match(text, /pong/);

  await new Promise((resolve) => shim.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
});

test("ensureCodexResponsesShim starts a healthy listener", async () => {
  const probe = createServer(() => {});
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const upstream = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "resp_x", status: "completed", output: [] }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const home = await mkdtemp(path.join(tmpdir(), "kas-shim-ctl-"));

  const info = await ensureCodexResponsesShim(`http://127.0.0.1:${upstreamPort}`, {
    home,
    port,
  });
  assert.equal(info.listenUrl, `http://127.0.0.1:${port}`);
  const health = await fetch(`${info.listenUrl}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  await stopCodexResponsesShim({ home });
  await new Promise((resolve) => upstream.close(resolve));
});
