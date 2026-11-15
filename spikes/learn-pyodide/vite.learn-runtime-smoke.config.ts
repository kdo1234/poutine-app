// S12a end-to-end smoke test build config — same shape as
// vite.kernel-smoke.config.ts (S11), pointed at learn-runtime-smoke.html.
import { defineConfig } from 'vite'
import { resolve } from 'node:path'

export default defineConfig({
  root: resolve(__dirname),
  // Relative base — see vite.kernel-smoke.config.ts's comment: plain Vite
  // defaults to "/", which 404s everything under file://.
  base: './',
  publicDir: resolve(__dirname, '../../public'),
  build: {
    outDir: resolve(__dirname, 'dist-learn-runtime-smoke'),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(__dirname, 'learn-runtime-smoke.html'),
    },
  },
})
