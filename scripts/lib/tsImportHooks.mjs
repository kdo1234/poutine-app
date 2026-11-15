// Lets a plain `node` script import the app's TypeScript owner modules (electron/, src/)
// unchanged: Node strips the types itself; this hook adds what the bundler resolution
// in tsconfig gives the app (extensionless relative imports, JSON imports without an
// import attribute). Load it with `node --import ./scripts/lib/tsImportHooks.mjs <script>`.
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const hasExtension = /\.(?:[cm]?[jt]sx?|json)$/u

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//u.test(specifier) && !hasExtension.test(specifier) && context.parentURL?.endsWith('.ts')) {
      for (const suffix of ['.ts', '.tsx', '/index.ts']) {
        const url = new URL(specifier + suffix, context.parentURL)
        if (existsSync(fileURLToPath(url))) return next(url.href, context)
      }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.startsWith('file:') && url.endsWith('.json')) return next(url, { ...context, importAttributes: { ...context.importAttributes, type: 'json' } })
    return next(url, context)
  },
})
