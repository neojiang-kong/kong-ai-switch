/**
 * Local OpenAI Responses SSE adapter for Codex.
 *
 * Some Kong AI Gateway data planes accept POST /responses but answer with a
 * buffered application/json body even when `stream: true`. Codex's wire_api
 * expects text/event-stream ending in `response.completed`, so those gateways
 * fail with "stream closed before response.completed".
 *
 * This shim proxies /responses to the real gateway and, when the upstream
 * returns JSON, synthesizes the SSE event sequence Codex needs. Real SSE is
 * passed through unchanged.
 *
 * Usage:
 *   node src/proxy/responsesSseShim.js --listen 127.0.0.1:17832 \
 *     --config ~/.kong-ai-switch/responses-shim.json
 *
 * Config JSON: { "upstreamBaseUrl": "https://aigw.example" }
 */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

/** Turn a completed Responses JSON object into Codex-compatible SSE bytes. */
export function responsesJsonToSse(response) {
  const resp = response && typeof response === "object" ? response : {};
  const id = resp.id || `resp_local_${Date.now()}`;
  const output = Array.isArray(resp.output) ? resp.output : [];

  const events = [];
  const push = (type, data) => {
    events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  };

  const baseResponse = {
    ...resp,
    id,
    object: resp.object || "response",
    status: "in_progress",
    output: [],
  };

  push("response.created", { response: { ...baseResponse, status: "in_progress" } });
  push("response.in_progress", { response: { ...baseResponse, status: "in_progress" } });

  output.forEach((item, outputIndex) => {
    const itemId = item?.id || `item_${outputIndex}`;
    const content = Array.isArray(item?.content) ? item.content : [];

    push("response.output_item.added", {
      output_index: outputIndex,
      item: {
        ...item,
        id: itemId,
        status: "in_progress",
        content: item?.type === "message" ? [] : item?.content,
      },
    });

    content.forEach((part, contentIndex) => {
      if (part?.type === "output_text" || typeof part?.text === "string") {
        const text = String(part.text ?? "");
        push("response.content_part.added", {
          output_index: outputIndex,
          content_index: contentIndex,
          part: { type: "output_text", text: "" },
        });
        if (text) {
          push("response.output_text.delta", {
            output_index: outputIndex,
            content_index: contentIndex,
            delta: text,
          });
        }
        push("response.output_text.done", {
          output_index: outputIndex,
          content_index: contentIndex,
          text,
        });
        push("response.content_part.done", {
          output_index: outputIndex,
          content_index: contentIndex,
          part: { type: "output_text", text },
        });
      } else {
        push("response.content_part.added", {
          output_index: outputIndex,
          content_index: contentIndex,
          part,
        });
        push("response.content_part.done", {
          output_index: outputIndex,
          content_index: contentIndex,
          part,
        });
      }
    });

    push("response.output_item.done", {
      output_index: outputIndex,
      item: { ...item, id: itemId, status: item?.status || "completed" },
    });
  });

  push("response.completed", {
    response: { ...resp, id, status: resp.status || "completed", output },
  });

  return events.join("");
}

async function loadConfig(configPath) {
  const raw = await readFile(configPath, "utf8");
  const parsed = JSON.parse(raw);
  const upstreamBaseUrl = String(parsed.upstreamBaseUrl || "")
    .trim()
    .replace(/\/+$/, "");
  if (!upstreamBaseUrl) throw new Error("responses-shim config missing upstreamBaseUrl");
  return { upstreamBaseUrl };
}

function forwardHeaders(req) {
  const out = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    if (HOP_BY_HOP.has(key.toLowerCase())) continue;
    out[key] = value;
  }
  if (!out.accept) out.accept = "application/json";
  return out;
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function createResponsesSseShimServer({ configPath, fetchImpl = globalThis.fetch } = {}) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");

      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
        let upstreamBaseUrl = null;
        try {
          upstreamBaseUrl = (await loadConfig(configPath)).upstreamBaseUrl;
        } catch {
          upstreamBaseUrl = null;
        }
        return sendJson(res, 200, { ok: true, upstreamBaseUrl });
      }

      if (req.method !== "POST" || url.pathname !== "/responses") {
        return sendJson(res, 404, { error: { message: "not found" } });
      }

      const { upstreamBaseUrl } = await loadConfig(configPath);
      const bodyBuf = await readRequestBody(req);
      let bodyObj = null;
      try {
        bodyObj = JSON.parse(bodyBuf.toString("utf8") || "{}");
      } catch {
        bodyObj = null;
      }

      // Prefer a completed JSON response from upstream, then synthesize SSE.
      // Many Kong DPs ignore stream:true on /responses; forcing false avoids
      // half-open upstream streams that still arrive as application/json.
      const upstreamBody =
        bodyObj && typeof bodyObj === "object"
          ? Buffer.from(JSON.stringify({ ...bodyObj, stream: false }), "utf8")
          : bodyBuf;

      const upstream = await fetchImpl(`${upstreamBaseUrl}/responses`, {
        method: "POST",
        headers: {
          ...forwardHeaders(req),
          "content-type": "application/json",
          "content-length": String(upstreamBody.length),
        },
        body: upstreamBody,
      });

      const contentType = String(upstream.headers.get("content-type") || "").toLowerCase();
      const upstreamBuf = Buffer.from(await upstream.arrayBuffer());

      if (!upstream.ok) {
        res.writeHead(upstream.status, {
          "content-type": contentType || "application/json",
          "content-length": upstreamBuf.length,
        });
        res.end(upstreamBuf);
        return;
      }

      if (contentType.includes("text/event-stream")) {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.end(upstreamBuf);
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(upstreamBuf.toString("utf8"));
      } catch (cause) {
        return sendJson(res, 502, {
          error: { message: `upstream /responses was not JSON or SSE: ${cause.message}` },
        });
      }

      const sse = responsesJsonToSse(parsed);
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.end(sse);
    } catch (cause) {
      sendJson(res, 500, { error: { message: cause?.message || String(cause) } });
    }
  });
}

function parseArgs(argv) {
  const out = { listen: "127.0.0.1:17832", config: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--listen") out.listen = argv[++i];
    else if (arg === "--config") out.config = argv[++i];
  }
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (!args.config) {
    console.error("responses-sse-shim: --config <path> is required");
    process.exit(2);
  }
  const [host, portText] = String(args.listen).split(":");
  const port = Number(portText);
  if (!host || !Number.isFinite(port)) {
    console.error("responses-sse-shim: --listen must be host:port");
    process.exit(2);
  }

  const server = createResponsesSseShimServer({ configPath: args.config });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  console.error(`responses-sse-shim listening on http://${host}:${port}`);
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
