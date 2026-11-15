// S12a — Electron harness for the end-to-end Learn runtime smoke test.
// Same shape as electron-kernel-smoke.cjs (S11); loads
// dist-learn-runtime-smoke/learn-runtime-smoke.html under file:// or a
// local http server and captures LEARN_RUNTIME_SMOKE_RESULT.
//
// Usage:
//   electron spikes/learn-pyodide/electron-learn-runtime-smoke.cjs file
//   electron spikes/learn-pyodide/electron-learn-runtime-smoke.cjs http

const { app, BrowserWindow, session } = require("electron");
const path = require("node:path");
const http = require("node:http");
const fs = require("node:fs");

const MODE = process.argv[2] || "file";
const ROOT = path.resolve(__dirname, "..", "..");
const DIST_DIR = path.join(__dirname, "dist-learn-runtime-smoke");
const PAGE_REL = "spikes/learn-pyodide/dist-learn-runtime-smoke/learn-runtime-smoke.html";
const TIMEOUT_MS = 60_000;

function mimeFor(p) {
  if (p.endsWith(".wasm")) return "application/wasm";
  if (p.endsWith(".mjs") || p.endsWith(".js")) return "text/javascript";
  if (p.endsWith(".json")) return "application/json";
  if (p.endsWith(".html")) return "text/html";
  if (p.endsWith(".zip")) return "application/zip";
  if (p.endsWith(".whl")) return "application/octet-stream";
  if (p.endsWith(".npz")) return "application/octet-stream";
  return "application/octet-stream";
}

function startHttpServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      const filePath = path.join(DIST_DIR, urlPath === "/" ? "learn-runtime-smoke.html" : urlPath);
      if (!filePath.startsWith(DIST_DIR)) {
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
        res.writeHead(200, { "Content-Type": mimeFor(filePath) });
        res.end(data);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function main() {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error(
      `${DIST_DIR} not found — run: npx vite build --config spikes/learn-pyodide/vite.learn-runtime-smoke.config.ts`,
    );
  }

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
  } else if (MODE === "http") {
    httpServer = await startHttpServer();
    const { port } = httpServer.address();
    loadUrl = `http://127.0.0.1:${port}/learn-runtime-smoke.html`;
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
      const prefix = "LEARN_RUNTIME_SMOKE_RESULT ";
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

  const CDN_HOSTS = ["jsdelivr.net", "githubusercontent.com", "pyodide.org", "github.com"];
  const external = [...requestHosts].filter((h) => CDN_HOSTS.some((c) => h.includes(c)));

  console.log(
    "ELECTRON_LEARN_RUNTIME_SMOKE_RESULT " +
      JSON.stringify({ mode: MODE, result, requestHosts: [...requestHosts], externalCdnRequests: external }),
  );

  if (httpServer) httpServer.close();
  app.quit();
}

main().catch((err) => {
  console.error("ELECTRON_LEARN_RUNTIME_SMOKE_ERROR", (err && err.stack) || err);
  app.exit(1);
});
