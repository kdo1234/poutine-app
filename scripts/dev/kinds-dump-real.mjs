#!/usr/bin/env node
// Spike p1: dump today's real per-kind values by running the app's own code (bundled with esbuild).
// Writes JSON to the path in argv[2] (default: kinds.real.json beside this script's cwd).
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '../..')
const out = path.resolve(process.argv[2] ?? 'kinds.real.json')
const tmp = path.join(path.dirname(out), 'real-bundle.mjs')
const entry = `
import { objectSchemas } from '/src/domain/objectSchemas'
import { normalObjectStorageConfigs } from '/src/domain/objectStorage'
import { __objectListKindConfigs, relatedObjectListEmptyLabels, objectListFilterDefaults, objectListSectionConfigs } from '/src/domain/objectListConfig'
import { poutineViewConfigs } from '/src/domain/poutineViewBlock'
import { objectKindNativeSymbol, objectKinds } from '/src/domain/objectKindConfig'
import { kindMergePolicies, fileMergePolicies, fallbackMergePolicy } from '/src/domain/mergePolicy.generated'
import { readModelConfigForKind, readModelKindConfigs } from '/src/services/readModel/config'
import { generatedRuleDefinitions, generatedSidebarItems } from '/src/domain/poutineRules'
export default { emptyLabels: relatedObjectListEmptyLabels, listFilterDefaults: objectListFilterDefaults, listSections: objectListSectionConfigs, poutineView: poutineViewConfigs, nativeSymbol: Object.fromEntries(objectKinds.map((k) => [k, objectKindNativeSymbol(k)])), objectSchemas, storage: normalObjectStorageConfigs, listConfigs: __objectListKindConfigs, kindMergePolicies, fileMergePolicies, fallbackMergePolicy,
  readModel: Object.fromEntries(readModelKindConfigs.map((c) => [c.kind, readModelConfigForKind(c.kind)])), rules: generatedRuleDefinitions, sidebarItems: generatedSidebarItems }
`
const resolveRoot = { name: 'root', setup(b) {
  b.onResolve({ filter: /^\/src\// }, (a) => ({ path: ['.ts', '.tsx', ''].map((e) => path.join(root, a.path) + e).find((p) => fs.existsSync(p) && fs.statSync(p).isFile()) }))
  // objectListConfig keeps its per-kind table private: expose it without touching the repo.
  b.onLoad({ filter: /objectListConfig\.ts$/ }, (a) => ({ contents: `${fs.readFileSync(a.path, 'utf8')}\nexport { objectListKindConfigs as __objectListKindConfigs }\n`, loader: 'ts', resolveDir: path.dirname(a.path) }))
} }
await build({ stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: tmp, plugins: [resolveRoot], logLevel: 'error',
  loader: { '.yaml': 'text', '.json': 'json' }, external: ['better-sqlite3', 'electron', 'node:*'] })
const real = (await import(pathToFileURL(tmp).href)).default
const plain = JSON.parse(JSON.stringify(real, (_k, v) => (v === undefined ? '<undefined>' : v instanceof RegExp ? `<regexp ${v.source}>` : typeof v === 'function' ? '<function>' : v)))
fs.writeFileSync(out, JSON.stringify(plain))
console.log(`wrote ${out}: ${Object.keys(plain.objectSchemas).length} kinds`)
