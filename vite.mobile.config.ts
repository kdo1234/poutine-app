import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rendererCspPlugin } from './electron/rendererCsp'
import { devJsonImportAttributePlugin } from './tests/support/devJsonImportAttributePlugin'
import { devOptimizeEntries, unservedWatchGlobs } from './scripts/lib/viteDevServer'
import { deviceIndexHarnessPlugin } from './tests/support/deviceIndexHarnessPlugin'

const repoRoot = dirname(fileURLToPath(import.meta.url))

export const bundledGuideFiles = ['user-guide.md', 'technical-guide.md']

export function bundledMarkdownDocsPlugin(docsRoot = resolve(repoRoot, 'docs')): Plugin {
  return {
    name: 'poutine-bundled-markdown-docs',
    generateBundle() {
      for (const name of bundledGuideFiles) {
        this.emitFile({
          type: 'asset',
          fileName: `docs/${name}`,
          source: readFileSync(resolve(docsRoot, name), 'utf8'),
        })
      }
    },
  }
}

export default defineConfig({
  // The iOS WKWebView gets the renderer CSP as a meta (SEC-1, SEC-2): Capacitor's
  // asset handler sends no headers (src/domain/contentSecurityPolicy.ts).
  plugins: [react(), devJsonImportAttributePlugin(), rendererCspPlugin({ platform: 'mobile' }), bundledMarkdownDocsPlugin(), deviceIndexHarnessPlugin()],
  define: {
    __PLATFORM__: JSON.stringify('mobile'),
  },
  server: { watch: { ignored: unservedWatchGlobs } },
  optimizeDeps: { entries: devOptimizeEntries },
  build: {
    outDir: 'dist/mobile',
    rollupOptions: {
      input: resolve(repoRoot, 'index.html'),
    },
  },
})
