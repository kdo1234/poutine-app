/**
 * Resolves the base URL the kernel worker fetches `pyodide/` and `learn/`
 * against (design doc §4). `public/pyodide/` and `public/learn/` are copied
 * verbatim next to `index.html` in every build (`dist/`, `dist/mobile/`,
 * electron-vite's renderer output) — see `docs/learn-module-design.md` §4
 * and `docs/archive/learn-pyodide-spike.md` "Kernel integration", which uses this
 * exact `new URL('.', location.href)` pattern in the S11 smoke harness.
 *
 * A function (not a plain string) so `getKernelClient` can resolve it lazily,
 * once, the first time a worker actually starts — `window.location` isn't
 * meaningful at module-eval time in a test environment.
 */
export function learnKernelBaseUrl(): string {
  return new URL('.', window.location.href).href
}
