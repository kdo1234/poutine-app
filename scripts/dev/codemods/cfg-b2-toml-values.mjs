#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// CFG-B2: add the keys the kind TOML gains, filled from today's real values (real.json from kinds-dump-real.mjs):
// field `merge`, `[merge.clockGroups.*]`, `[[list.filters]]` and `writer = "machine"`. Text append only, in kinds/ in place.
//   node scripts/dev/codemods/cfg-b2-toml-values.mjs <real.json> [--dry]
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'smol-toml'

const [realPath] = process.argv.slice(2)
const dry = process.argv.includes('--dry')
const real = JSON.parse(fs.readFileSync(realPath, 'utf8'))
const kindsDir = path.resolve(import.meta.dirname, '../../../kinds')
const MACHINE = { task: ['sourceId', 'sourceQuoteText', 'sourceChatId', 'sourcePaperId', 'sourcePaperRowId', 'recurrenceSourceId', 'recurrenceSuccessorDate', 'statusBeforeCheck', 'sequence', 'sourceChatMessageId'], routine: ['enabledAt'], project: ['system'] }
const FILTER_KINDS = new Set(['person', 'project', 'task', 'note', 'transcript', 'paper'])
const filterType = (v) => (typeof v === 'boolean' ? 'boolean' : Array.isArray(v) ? 'string[]' : 'string')
const typeDefault = { id: 'scalar', string: 'scalar', text: 'text', number: 'scalar', boolean: 'scalar', enum: 'scalar', date: 'scalar', datetime: 'scalar', 'id[]': 'set', 'string[]': 'set', table: 'fields', 'paperRow[]': 'rows', 'taskSuggestion[]': 'rows' }
const tomlValue = (v) => (typeof v === 'string' ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(tomlValue).join(', ')}]` : v && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)} = ${tomlValue(x)}`).join(', ')} }` : String(v))
let added = { merge: 0, rows: 0, keys: 0, clockGroups: 0, filters: 0, machine: 0 }
for (const file of fs.readdirSync(kindsDir).filter((f) => f.endsWith('.kind.toml'))) {
  const text = fs.readFileSync(path.join(kindsDir, file), 'utf8')
  const raw = parse(text)
  const kind = raw.kind
  const policy = real.kindMergePolicies[kind]
  const schemaType = Object.fromEntries(real.objectSchemas[kind].fields.map((f) => [f.key, f.type]))
  const insertAfterTypeLine = {}
  const add = (key, line) => { insertAfterTypeLine[key] = [...(insertAfterTypeLine[key] ?? []), line] }
  for (const f of raw.fields) {
    const t = schemaType[f.key]
    const own = policy.fields[f.key]
    if (own !== undefined && own !== typeDefault[t]) { add(f.key, `merge = ${tomlValue(own)}`); added.merge++ }
    if (policy.rows[f.key]) { add(f.key, `merge = { rowKey = ${tomlValue(policy.rows[f.key].key)}, fields = ${tomlValue(policy.rows[f.key].fields)} }`); added.rows++ }
    if (MACHINE[kind]?.includes(f.key)) { add(f.key, 'writer = "machine"'); added.machine++ }
    const keys = Object.entries(policy.fields).filter(([k]) => k.startsWith(`${f.key}.`)).map(([k, v]) => [k.slice(f.key.length + 1), v])
    if (keys.length) { add(f.key, `merge = { keys = ${tomlValue(Object.fromEntries(keys))} }`); added.keys++ }
  }
  const out = []
  for (const line of splitLines(text)) {
    out.push(line)
    const m = line.match(/^key = "([^"]+)"/)
    if (m && insertAfterTypeLine[m[1]]) { out.push(...insertAfterTypeLine[m[1]]); delete insertAfterTypeLine[m[1]] }
  }
  let body = out.join('\n')
  if (!body.endsWith('\n')) body += '\n'
  for (const g of policy.clockGroups) { body += `\n[merge.clockGroups.${g.name}]\nclock = ${tomlValue(g.clock)}\nmembers = ${tomlValue(g.members)}\n`; added.clockGroups++ }
  if (FILTER_KINDS.has(kind)) {
    for (const [key, value] of Object.entries(real.listFilterDefaults[kind]).filter(([key]) => key !== 'archive')) {
      body += `\n[[list.filters]]\nkey = ${tomlValue(key)}\ntype = ${tomlValue(filterType(value))}\ndefault = ${tomlValue(value)}\n`
      added.filters++
    }
  }
  if (Object.keys(insertAfterTypeLine).length) throw new Error(`${file}: fields not found: ${Object.keys(insertAfterTypeLine).join(', ')}`)
  if (!dry) fs.writeFileSync(path.join(kindsDir, file), body)
}
console.log(`${dry ? 'would add' : 'added'} ${JSON.stringify(added)}`)
