import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { deviceIndexHarnessPlugin } from './tests/support/deviceIndexHarnessPlugin'
import { devJsonImportAttributePlugin } from './tests/support/devJsonImportAttributePlugin'
import { devOptimizeEntries, unservedWatchGlobs } from './scripts/lib/viteDevServer'
import { readFileSync } from 'node:fs'

// The renderer's app version (buildInfo.appVersion): the vault-format gate compares a vault's
// minAppVersion with it (src/domain/vaultFormat.ts).
const appVersion = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version

// https://vite.dev/config/
export default defineConfig({
  // The browser harness's device index endpoint (dev server only, POUTINE_DEVICE_INDEX_HARNESS=1).
  plugins: [react(), devJsonImportAttributePlugin(), deviceIndexHarnessPlugin()],
  define: { 'import.meta.env.VITE_POUTINE_APP_VERSION': JSON.stringify(appVersion) },
  server: { watch: { ignored: unservedWatchGlobs } },
  optimizeDeps: { entries: devOptimizeEntries },
})
