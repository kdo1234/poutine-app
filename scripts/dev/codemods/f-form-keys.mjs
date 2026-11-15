#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// Sets form keys on [[fields]] entries, from a JSON spec: { kind: { field: { key: value | null } } }.
//   node scripts/dev/codemods/f-form-keys.mjs scripts/dev/codemods/specs/F2.json [--dry-run]
// A key is written after the entry's `key =` line (in spec order), or replaces that key's line; null deletes it.
// `panelHidden: true` on an entry with no `aiVisible` line also writes `aiVisible = true`: AI visibility
// doesn't move in stage F (F-common.md section 1). Prints `gone: <field>` for a field the TOML no longer has.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const bareKey = /^[A-Za-z0-9_-]+$/u

export function tomlValue(value) {
  if (Array.isArray(value)) return `[${value.map((item) => JSON.stringify(item)).join(', ')}]`
  if (value && typeof value === 'object') {
    return `{ ${Object.entries(value).map(([key, item]) => `${bareKey.test(key) ? key : JSON.stringify(key)} = ${JSON.stringify(item)}`).join(', ')} }`
  }
  return JSON.stringify(value)
}

const hasKey = (line, key) => line.startsWith(`${key} =`) || line.startsWith(`${key}=`)

export function applyFieldKeys(text, fields, report = () => {}) {
  const lines = splitLines(text)
  for (const [field, spec] of Object.entries(fields)) {
    const at = lines.findIndex((line) => line.trim() === `key = "${field}"`)
    if (at < 0) {
      report(`gone: ${field}`)
      continue
    }
    const keys = { ...spec }
    if (keys.panelHidden === true) {
      let end = at + 1
      while (end < lines.length && !lines[end].startsWith('[')) end += 1
      if (!lines.slice(at + 1, end).some((line) => hasKey(line, 'aiVisible')) && !('aiVisible' in keys)) keys.aiVisible = true
    }
    let inserted = 0
    for (const [key, value] of Object.entries(keys)) {
      let end = at + 1
      while (end < lines.length && !lines[end].startsWith('[')) end += 1
      const existing = lines.slice(at + 1, end).findIndex((line) => hasKey(line, key))
      const line = `${key} = ${tomlValue(value)}`
      if (value === null) {
        if (existing >= 0) lines.splice(at + 1 + existing, 1)
      } else if (existing >= 0) {
        lines[at + 1 + existing] = line
      } else {
        lines.splice(at + 1 + inserted, 0, line)
        inserted += 1
      }
      report(`${field}: ${value === null ? `-${key}` : line}`)
    }
  }
  return lines.join('\n')
}

if (import.meta.main) {
  const dryRun = process.argv.includes('--dry-run')
  const specPath = process.argv.slice(2).find((arg) => !arg.startsWith('--'))
  if (!specPath) {
    console.error('usage: f-form-keys.mjs <spec.json> [--dry-run]')
    process.exit(2)
  }
  const root = path.join(import.meta.dirname, '..', '..', '..')
  const spec = JSON.parse(readFileSync(specPath, 'utf8'))
  for (const [kind, fields] of Object.entries(spec)) {
    const file = path.join(root, 'kinds', `${kind}.kind.toml`)
    const next = applyFieldKeys(readFileSync(file, 'utf8'), fields, (line) => console.log(`${kind}.${line}`))
    if (!dryRun) writeFileSync(file, next)
  }
}
