#!/usr/bin/env node
// Slice S1 (Pyodide spike) — tiny static file server used to drive the spike
// page from Mobile Safari in the iOS Simulator (and reusable for any other
// manual/automated browser run). Serves the whole learn-runtime worktree so
// relative paths from spikes/learn-pyodide/index.html resolve.
//
// Usage:
//   node spikes/learn-pyodide/serve.mjs [--port N] [--isolated]
//
// --isolated adds Cross-Origin-Opener-Policy: same-origin and
// Cross-Origin-Embedder-Policy: require-corp to every response, to test
// whether crossOriginIsolated can be achieved over plain HTTP.
//
// The spike page POSTs its JSON result to /results — this server logs it to
// stdout as `SERVE_RESULT <json>` and, unless --keep-alive is passed, exits
// right after (so it can be driven from a script without manual steps).

import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", ".."); // learn-runtime worktree root

const args = process.argv.slice(2);
const isolated = args.includes("--isolated");
const keepAlive = args.includes("--keep-alive");
const portIdx = args.indexOf("--port");
const port = portIdx !== -1 ? Number(args[portIdx + 1]) : 0;

function mimeFor(p) {
  if (p.endsWith(".wasm")) return "application/wasm";
  if (p.endsWith(".mjs") || p.endsWith(".js")) return "text/javascript";
  if (p.endsWith(".json")) return "application/json";
  if (p.endsWith(".html")) return "text/html";
  if (p.endsWith(".zip")) return "application/zip";
  if (p.endsWith(".whl")) return "application/octet-stream";
  return "application/octet-stream";
}

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/results") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      console.log("SERVE_RESULT " + body);
      res.writeHead(204);
      res.end();
      if (!keepAlive) {
        server.close();
        setTimeout(() => process.exit(0), 100);
      }
    });
    return;
  }

  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const rel = urlPath === "/" ? "/spikes/learn-pyodide/index.html" : urlPath;
  const filePath = path.join(ROOT, rel);
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end();
    return;
  }

  readFile(filePath)
    .then((data) => {
      const headers = { "Content-Type": mimeFor(filePath) };
      if (isolated) {
        headers["Cross-Origin-Opener-Policy"] = "same-origin";
        headers["Cross-Origin-Embedder-Policy"] = "require-corp";
      }
      res.writeHead(200, headers);
      res.end(data);
    })
    .catch(() => {
      res.writeHead(404);
      res.end("not found: " + filePath);
    });
});

server.listen(port, "0.0.0.0", () => {
  const addr = server.address();
  console.log(
    `SERVE_LISTENING http://127.0.0.1:${addr.port}/spikes/learn-pyodide/index.html isolated=${isolated}`,
  );
});
