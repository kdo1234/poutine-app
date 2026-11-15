// Slice S11 kernel integration smoke test build config. Bundles
// kernel-smoke.html + kernel-smoke-entry.ts with plain Vite (the same
// module-worker bundling electron-vite uses for the real app), and copies
// the real public/ (vendored Pyodide + staged Learn python) alongside it —
// see docs/archive/learn-pyodide-spike.md, "Kernel integration".
import { defineConfig } from 'vite'
import { resolve } from 'node:path'

export default defineConfig({
  root: resolve(__dirname),
  // electron-vite defaults the real app's renderer build to a relative
  // base (confirmed: dist/index.html references "./assets/..."), which is
  // what makes file:// work at all — plain Vite defaults to "/", which
  // resolves to the filesystem root under file:// and 404s everything.
  base: './',
  publicDir: resolve(__dirname, '../../public'),
  build: {
    outDir: resolve(__dirname, 'dist-kernel-smoke'),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(__dirname, 'kernel-smoke.html'),
    },
  },
})
