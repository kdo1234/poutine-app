// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { moduleMapSites } from '../../scripts/dev/module-map-census.mjs'

// STORE-4 / APP-2: a module-level Map or Set lives as long as the app, so each one is either bounded by a
// closed key set, released by its owner, or a boundedCache (Y13). scripts/dev/module-map-census.allowlist.tsv
// lists every empty module-level `new Map()` / `new Set()` in src/ and electron/ with the reason it is bounded.
// A new one fails until it is listed (or made a boundedCache); a listed one that is gone fails until the row
// is removed, so the list stays true. Rows whose reason starts with `bounded:` were bare maps that now
// declare `boundedCache(` and so are not in the census; the test checks that declaration instead.

const root = join(__dirname, '../..')
type Row = { file: string; name: string; reason: string }
const rows: Row[] = readFileSync(join(root, 'scripts/dev/module-map-census.allowlist.tsv'), 'utf8')
  .split('\n').filter((line) => line.trim() && !line.startsWith('#'))
  .map((line) => { const [file = '', name = '', reason = ''] = line.split('\t'); return { file, name, reason } })
const key = (r: { file: string; name: string }) => `${r.file}:${r.name}`
const boundedRows = rows.filter((r) => r.reason.startsWith('bounded:'))
const censusRows = rows.filter((r) => !r.reason.startsWith('bounded:'))

describe('module-level Map and Set census', () => {
  it('lists every empty module-level new Map or new Set, each with a reason', () => {
    const found = moduleMapSites(root).map((s) => `${key(s)} (line ${s.line})`)
    const listed = new Set(censusRows.map(key))
    expect(found.filter((entry) => !listed.has(entry.replace(/ \(line \d+\)$/, '')))).toEqual([])
    expect(rows.filter((r) => !r.reason.trim() || r.reason.length < 20)).toEqual([])
  })

  it('lists no site that is gone, and no site twice', () => {
    const found = new Set(moduleMapSites(root).map(key))
    expect(censusRows.map(key).filter((entry) => !found.has(entry))).toEqual([])
    expect(new Set(rows.map(key)).size).toBe(rows.length)
  })

  it('keeps every newly bounded site a boundedCache of a fixed size', () => {
    const missing = boundedRows.filter((r) => {
      const text = readFileSync(join(root, r.file), 'utf8')
      return !new RegExp(`const ${r.name} = boundedCache<[^\\n]*>\\(\\d+\\)`).test(text)
    })
    expect(missing).toEqual([])
  })
})
