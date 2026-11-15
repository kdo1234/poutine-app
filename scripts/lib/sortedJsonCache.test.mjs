import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadJsonCache, saveJsonCache } from './sortedJsonCache.mjs'

const dirs = []
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sorted-json-cache-'))
  dirs.push(dir)
  return join(dir, 'cache.json')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('sortedJsonCache', () => {
  it('starts empty for a missing or unreadable file', () => {
    const path = tempFile()
    expect(loadJsonCache(path)).toEqual({})
    writeFileSync(path, '{not json')
    expect(loadJsonCache(path)).toEqual({})
  })

  it('saves sorted keys with a trailing newline and loads them back', () => {
    const path = tempFile()
    saveJsonCache(path, { b: { ok: true }, a: { ok: false } })
    expect(readFileSync(path, 'utf8')).toBe('{\n  "a": {\n    "ok": false\n  },\n  "b": {\n    "ok": true\n  }\n}\n')
    expect(loadJsonCache(path)).toEqual({ a: { ok: false }, b: { ok: true } })
  })
})
