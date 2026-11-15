#!/usr/bin/env node
// Spike p1: parity between today's real values (kinds-dump-real.mjs output) and kinds.generated.json.
//   node scripts/dev/kinds-parity.mjs <real.json> <kinds.generated.json> [--all]
// Prints every difference as `<kind> <facet> <path>: real=<..> generated=<..>`; ends with counts per facet.
// Exit 1 on any difference. Arrays of keyed objects (schema fields, read-model columns) are matched by key.
import fs from 'node:fs'

const [realPath, genPath] = process.argv.slice(2)
/** Sort object keys recursively: key order never matters. */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).map((k) => [k, canon(v[k])])) : v)
const real = canon(JSON.parse(fs.readFileSync(realPath, 'utf8')))
const gen = canon(JSON.parse(fs.readFileSync(genPath, 'utf8')))

/** `undefined` was dumped as "<undefined>"; JSON drops such keys, so drop them on both sides. */
function clean(value) {
  if (Array.isArray(value)) return value.map(clean)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== '<undefined>').map(([k, v]) => [k, clean(v)]))
  return value
}
const show = (v) => (v === undefined ? '(absent)' : JSON.stringify(v))
const keyed = (arr) => Array.isArray(arr) && arr.length > 0 && arr.every((x) => x && typeof x === 'object' && typeof x.key === 'string' && !('storage' in x && false))

const lines = []
function diff(kind, facet, a, b, p = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return
  if (keyed(a) && keyed(b)) {
    const ak = new Map(a.map((x) => [x.key, x])), bk = new Map(b.map((x) => [x.key, x]))
    for (const key of new Set([...ak.keys(), ...bk.keys()])) diff(kind, facet, ak.get(key), bk.get(key), `${p}[${key}]`)
    const order = (m) => [...m.keys()].join(',')
    const common = (m, o) => [...m.keys()].filter((k) => o.has(k)).join(',')
    if (common(ak, bk) !== common(bk, ak)) lines.push({ kind, facet, text: `${kind} ${facet} ${p || '.'} (order): real=${common(ak, bk)} generated=${common(bk, ak)}` })
    return
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(kind, facet, a[k], b[k], `${p}.${k}`)
    return
  }
  lines.push({ kind, facet, text: `${kind} ${facet} ${p || '.'}: real=${show(a)} generated=${show(b)}` })
}

const sortObj = (o) => o
for (const kind of Object.keys(real.objectSchemas)) {
  const g = gen.kinds[kind]
  if (!g) { lines.push({ kind, facet: 'kind', text: `${kind}: no kind in generated JSON` }); continue }
  diff(kind, 'schema', clean(real.objectSchemas[kind]), g.schema)
  const st = { ...real.storage[kind] }; delete st.idPattern
  diff(kind, 'storage', st, g.storageConfig)
  diff(kind, 'navigation', real.rules.navigationRegistry.objects[g.pluralId], g.navigation)
  const sb = real.sidebarItems.find((s) => s.id === g.pluralId)
  diff(kind, 'sidebar', sb && { label: sb.label, iconName: sb.iconName, section: sb.section, sidebarOrder: sb.sidebarOrder, commandOrder: sb.commandOrder }, { label: g.navigation.display.label, iconName: g.navigation.display.icon, section: g.pluralId, sidebarOrder: g.navigation.navigation.sidebarOrder, commandOrder: g.navigation.navigation.commandOrder })
  diff(kind, 'actions', real.rules.objectActions.objects[kind], g.actions)
  diff(kind, 'panel', real.rules.objectPanels[kind], g.panel)
  // A kind with no preview items has no entry in preview-metadata.yaml today; the JSON holds [] (the reader must treat absent as []).
  diff(kind, 'preview', real.rules.previewMetadata[kind]?.items ?? [], g.preview)
  diff(kind, 'list', real.listConfigs[kind] ?? null, g.list)
  diff(kind, 'readModel', real.readModel[kind], g.readModel)
  diff(kind, 'poutineView', real.poutineView[kind] ?? null, g.poutineView)
  diff(kind, 'merge', real.kindMergePolicies[kind], g.merge)
  diff(kind, 'emptyLabels', real.emptyLabels[kind], g.emptyLabels)
  diff(kind, 'nativeSymbol', real.nativeSymbol[kind], g.sfSymbol)
  const sec = real.listSections.find((s) => s.kind === kind)
  diff(kind, 'listSection', sec && { section: sec.section, label: sec.label, emptyLabel: sec.emptyLabel }, { section: g.pluralId, label: g.labelPlural, emptyLabel: g.emptyLabels.emptyLabel })
  // Values the generated JSON has no home for yet:
  diff(kind, 'listFilterDefaults', real.listFilterDefaults[kind], g.listFilterDefaults)
}
diff('(files)', 'fileMergePolicies', real.fileMergePolicies, gen.mergeFiles)
diff('(fallback)', 'fallbackMergePolicy', real.fallbackMergePolicy, gen.mergeFallback)

// C1b fixes learnday's label in code. Vault-file merge comes from settings/*.settings.toml.
const ALLOWED = [/^learnday listSection \.(label|emptyLabel)/]
const isAllowed = (l) => ALLOWED.some((re) => re.test(`${l.text}`))
const allowed = lines.filter(isAllowed)
const others = lines.filter((l) => !isAllowed(l))
const counts = {}
for (const l of others) counts[`${l.facet}`] = (counts[`${l.facet}`] ?? 0) + 1
for (const l of others.slice(0, Number(process.env.PARITY_LINES ?? 60))) console.log(l.text.length > 230 ? `${l.text.slice(0, 227)}...` : l.text)
console.log(`\nallowed: ${allowed.length}${allowed.map((l) => `\n  ${l.text.slice(0, 100)}`).join('')}`)
console.log(`${others.length} other difference(s)${others.length ? ` in ${Object.keys(counts).length} facet(s): ${Object.entries(counts).map(([k, n]) => `${k}=${n}`).join(' ')}` : ''}`)
process.exit(others.length ? 1 : 0)
