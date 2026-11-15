import type { Plugin } from 'vite'

/**
 * The browser harness's device index endpoint on the dev server (READ-6): `/__poutine-index/`
 * answers the fetch protocol the iOS owner's scheme speaks (tests/support/deviceIndexDevServer.ts,
 * loaded through the dev server so it runs the app's own TypeScript). Only with
 * POUTINE_DEVICE_INDEX_HARNESS=1 (the Playwright web servers set it): a plain `npm run dev`
 * serves no index.
 */
export function deviceIndexHarnessPlugin(): Plugin {
  return {
    name: 'poutine-device-index-harness',
    apply: 'serve',
    configureServer(server) {
      if (process.env.POUTINE_DEVICE_INDEX_HARNESS !== '1') return
      server.middlewares.use('/__poutine-index', (req, res) => {
        void server.ssrLoadModule('/tests/support/deviceIndexDevServer.ts')
          .then((module) => (module as typeof import('./deviceIndexDevServer')).handleDeviceIndexRequest(req, res))
          .catch((error: unknown) => {
            res.statusCode = 500
            res.end(error instanceof Error ? error.stack ?? error.message : String(error))
          })
      })
    },
  }
}
