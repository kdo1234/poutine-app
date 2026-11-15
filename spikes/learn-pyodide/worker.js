// Slice S1 (Pyodide spike) — module worker.
//
// Two modes, selected by the init message:
//   - mode: "full"       — cold start, load numpy, run all benchmarks,
//                           run the SharedArrayBuffer interrupt test.
//   - mode: "ready-only" — just loadPyodide() (core, no numpy) and report
//                           when ready. Used to time the terminate+reload
//                           fallback path with a warm HTTP/wasm-compile cache.
//
// All timing uses performance.now() (ms, DOMHighResTimeStamp).

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.cmd === "init") {
    try {
      if (msg.mode === "ready-only") {
        await runReadyOnly(msg.indexURL);
      } else {
        await runFull(msg.indexURL, msg.interruptBuffer);
      }
    } catch (err) {
      self.postMessage({ type: "error", message: String(err && err.stack || err) });
    }
  }
};

async function loadPyodideModule(indexURL) {
  // Dynamic import of the vendored, relative pyodide.mjs — no CDN reference
  // anywhere in this file.
  const { loadPyodide } = await import(`${indexURL}pyodide.mjs`);
  return loadPyodide({ indexURL });
}

async function runReadyOnly(indexURL) {
  const t0 = performance.now();
  await loadPyodideModule(indexURL);
  const t1 = performance.now();
  self.postMessage({ type: "ready", readyMs: t1 - t0 });
}

async function runFull(indexURL, interruptBuffer) {
  const t0 = performance.now();
  const pyodide = await loadPyodideModule(indexURL);
  const t1 = performance.now();
  const coldStartMs = t1 - t0;

  const t2 = performance.now();
  await pyodide.loadPackage("numpy");
  const t3 = performance.now();
  const numpyLoadMs = t3 - t2;

  const matmulMs = await pyodide.runPythonAsync(`
import numpy as np
import time

a = np.random.rand(256, 256).astype(np.float32)
b = np.random.rand(256, 256).astype(np.float32)
t0 = time.perf_counter()
for _ in range(100):
    c = a @ b
t1 = time.perf_counter()
(t1 - t0) * 1000
`);

  const pyLoopMs = await pyodide.runPythonAsync(`
import time
t0 = time.perf_counter()
s = 0
for i in range(1_000_000):
    s += i
t1 = time.perf_counter()
(t1 - t0) * 1000
`);

  const transformerProxyMs = await pyodide.runPythonAsync(`
import numpy as np
import time

def softmax(x):
    e = np.exp(x - np.max(x, axis=-1, keepdims=True))
    return e / np.sum(e, axis=-1, keepdims=True)

T = 64
n_embd = 64
n_layers = 2

# Pre-generate weights once (steady-state forward-pass cost, not RNG cost).
layers = []
for _ in range(n_layers):
    layers.append({
        "wqkv": np.random.rand(n_embd, 3 * n_embd).astype(np.float32),
        "wo": np.random.rand(n_embd, n_embd).astype(np.float32),
        "w1": np.random.rand(n_embd, 4 * n_embd).astype(np.float32),
        "w2": np.random.rand(4 * n_embd, n_embd).astype(np.float32),
    })

def layer_forward(x, w):
    qkv = x @ w["wqkv"]
    q, k, v = qkv[:, :n_embd], qkv[:, n_embd:2 * n_embd], qkv[:, 2 * n_embd:]
    scores = (q @ k.T) / np.sqrt(n_embd)
    attn = softmax(scores)
    out = (attn @ v) @ w["wo"]
    h = np.maximum(out @ w["w1"], 0) @ w["w2"]
    return x + out + h

x0 = np.random.rand(T, n_embd).astype(np.float32)
t0 = time.perf_counter()
for _ in range(100):
    xx = x0
    for w in layers:
        xx = layer_forward(xx, w)
t1 = time.perf_counter()
(t1 - t0) * 1000
`);

  const result = {
    coldStartMs,
    numpyLoadMs,
    matmulMs,
    pyLoopMs,
    transformerProxyMs,
    crossOriginIsolated: self.crossOriginIsolated === true,
    interrupt: { supported: false, tookMs: null, error: null },
  };

  if (self.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined" && interruptBuffer) {
    try {
      const interruptArray = new Int32Array(interruptBuffer);
      pyodide.setInterruptBuffer(interruptArray);
      self.postMessage({ type: "interruptBufferReady" });

      const startedAt = performance.now();
      let tookMs = null;
      try {
        await pyodide.runPythonAsync(`
while True:
    pass
`);
      } catch (err) {
        // Expect a KeyboardInterrupt-derived PythonError from the interrupt.
        tookMs = performance.now() - startedAt;
        result.interrupt = { supported: true, tookMs, error: String(err).slice(0, 200) };
      }
      if (tookMs === null) {
        result.interrupt = { supported: true, tookMs: null, error: "loop exited without interrupt" };
      }
    } catch (err) {
      result.interrupt = { supported: false, tookMs: null, error: String(err) };
    }
  } else {
    result.interrupt.error = "crossOriginIsolated=false or SharedArrayBuffer unavailable";
  }

  self.postMessage({ type: "full", result });
}
