import type { Plugin } from 'vite'

// Source carries `import('./x.json', { with: { type: 'json' } })` (Node's ESM loader needs it, see
// src/tests/jsonImportAttribute.test.ts). The dev server answers `./x.json?import` with a JavaScript
// module, so the browser refuses the attribute ("Expected a JSON module script"). Dev only: the
// production build bundles the JSON and needs no change.
const dynamicJsonAttribute = /(\bimport\(\s*['"][^'"]*\.json['"])\s*,\s*\{\s*with\s*:\s*\{\s*type\s*:\s*['"]json['"]\s*\}\s*,?\s*\}\s*\)/g

export function devJsonImportAttributePlugin(): Plugin {
  return {
    name: 'poutine-dev-json-import-attribute',
    apply: 'serve',
    enforce: 'pre',
    transform(code, id) {
      if (!/\.[cm]?[jt]sx?$/.test(id.replace(/\?.*$/, '')) || !code.includes('.json')) return null
      const next = code.replace(dynamicJsonAttribute, '$1)')
      return next === code ? null : { code: next, map: null }
    },
  }
}
