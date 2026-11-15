import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installProblems } from './installProblems.mjs'

const dirs = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function checkout(locked, installed) {
  const dir = mkdtempSync(join(tmpdir(), 'poutine-install-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'node_modules'))
  if (locked) writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ packages: locked }))
  if (installed) writeFileSync(join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: installed }))
  return dir
}

describe('installProblems', () => {
  it('passes an install that matches the lockfile, ignoring optional and linked packages', () => {
    const dir = checkout({ '': {}, 'node_modules/a': { version: '1.0.0' }, 'node_modules/fsevents': { version: '2.0.0', optional: true }, 'node_modules/l': { link: true } }, { 'node_modules/a': { version: '1.0.0' } })
    expect(installProblems(dir)).toEqual([])
  })

  it('names a package installed at another version, and one that is not installed', () => {
    const dir = checkout({ 'node_modules/smol-toml': { version: '1.9.1' }, 'node_modules/b': { version: '2.0.0' } }, { 'node_modules/smol-toml': { version: '1.6.1' } })
    expect(installProblems(dir)).toEqual(['node_modules/smol-toml is installed at 1.6.1; package-lock.json wants 1.9.1', 'node_modules/b 2.0.0 is in package-lock.json and not installed'])
  })

  it('names a checkout with no install, and caps the list', () => {
    expect(installProblems(checkout({}, null))[0]).toContain('nothing is installed')
    const locked = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`node_modules/p${i}`, { version: '1.0.0' }]))
    const lines = installProblems(checkout(locked, {}), 3)
    expect(lines).toHaveLength(4)
    expect(lines[3]).toBe('and 9 more')
  })
})
