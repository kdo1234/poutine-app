// Slice S1 (Pyodide spike) — standalone Electron harness.
//
// Runs spikes/learn-pyodide/index.html in a BrowserWindow under one of three
// loading strategies, and captures the page's JSON result automatically via
// the 'console-message' event (the page does `console.log("PYODIDE_SPIKE_RESULT " + json)`).
// No manual clicking required — prints one JSON line to stdout and exits.
//
// Usage:
//   electron spikes/learn-pyodide/electron-main.cjs file           # plain file://
//   electron spikes/learn-pyodide/electron-main.cjs file-headers   # file:// + webRequest COOP/COEP injection
//   electron spikes/learn-pyodide/electron-main.cjs http           # local http server + COOP/COEP headers
//
// Each mode also records every outgoing request host, so we can confirm no
// requests escape to a CDN (jsdelivr/github/pyodide.org) at runtime.

const { app, BrowserWindow, session } = require("electron");
const path = require("node:path");
const http = require("node:http");
const fs = require("node:fs");

const MODE = process.argv[2] || "file";
const ROOT = path.resolve(__dirname, "..", ".."); // learn-runtime worktree root
const PAGE_REL = "spikes/learn-pyodide/index.html";
const TIMEOUT_MS = 60_000;

const CDN_HOSTS = ["jsdelivr.net", "githubusercontent.com", "pyodide.org", "github.com"];

function mimeFor(p) {
  if (p.endsWith(".wasm")) return "application/wasm";
  if (p.endsWith(".mjs") || p.endsWith(".js")) return "text/javascript";
  if (p.endsWith(".json")) return "application/json";
  if (p.endsWith(".html")) return "text/html";
  if (p.endsWith(".zip")) return "application/zip";
  if (p.endsWith(".whl")) return "application/octet-stream";
  return "application/octet-stream";
}

function startHttpServer(withIsolationHeaders) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      const rel = urlPath === "/" ? "/" + PAGE_REL : urlPath;
      const filePath = path.join(ROOT, rel);
      if (!filePath.startsWith(ROOT)) {
        res.writeHead(403);
        res.end();
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end("not found: " + filePath);
          return;
        }
        const headers = { "Content-Type": mimeFor(filePath) };
        if (withIsolationHeaders) {
          headers["Cross-Origin-Opener-Policy"] = "same-origin";
          headers["Cross-Origin-Embedder-Policy"] = "require-corp";
        }
        res.writeHead(200, headers);
        res.end(data);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function main() {
  await app.whenReady();

  const requestHosts = new Set();
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    try {
      requestHosts.add(new URL(details.url).host || details.url.split(":")[0]);
    } catch {
      requestHosts.add(details.url);
    }
    callback({ cancel: false });
  });

  let httpServer = null;
  let loadUrl;

  if (MODE === "file") {
    loadUrl = "file://" + path.join(ROOT, PAGE_REL);
  } else if (MODE === "file-headers") {
    // Test whether Electron's session-level header injection can retrofit
    // COOP/COEP onto file:// responses (it's the mechanism recommended for
    // the real Electron build, applied here to the more restrictive file:
    // protocol to see if it still works).
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Cross-Origin-Opener-Policy": ["same-origin"],
          "Cross-Origin-Embedder-Policy": ["require-corp"],
        },
      });
    });
    loadUrl = "file://" + path.join(ROOT, PAGE_REL);
  } else if (MODE === "http") {
    httpServer = await startHttpServer(true);
    const { port } = httpServer.address();
    loadUrl = `http://127.0.0.1:${port}/${PAGE_REL}`;
  } else {
    throw new Error(`unknown mode: ${MODE}`);
  }

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const resultPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout waiting for result")), TIMEOUT_MS);
    win.webContents.on("console-message", (event, level, message) => {
      if (process.env.SPIKE_DEBUG) console.error("CONSOLE:", level, message);
      const prefix = "PYODIDE_SPIKE_RESULT ";
      const idx = message.indexOf(prefix);
      if (idx !== -1) {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(message.slice(idx + prefix.length)));
        } catch (err) {
          reject(err);
        }
      }
    });
  });

  await win.loadURL(loadUrl);
  const result = await resultPromise;

  const external = [...requestHosts].filter((h) => CDN_HOSTS.some((c) => h.includes(c)));

  console.log(
    "ELECTRON_SPIKE_RESULT " +
      JSON.stringify({ mode: MODE, result, requestHosts: [...requestHosts], externalCdnRequests: external }),
  );

  if (httpServer) httpServer.close();
  app.quit();
}

main().catch((err) => {
  console.error("ELECTRON_SPIKE_ERROR", err);
  app.exit(1);
});
