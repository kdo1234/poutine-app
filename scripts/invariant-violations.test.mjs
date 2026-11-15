import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'invariant-violations.mjs')
let vault = ''

function vaultWithLog(lines) {
  vault = temp.make('poutine-invariants-check-')
  mkdirSync(join(vault, '.poutine', 'diagnostics'), { recursive: true })
  writeFileSync(join(vault, '.poutine', 'diagnostics', 'runtime-debug.jsonl'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  return vault
}

function run(...args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 30_000 })
}

afterEach(() => {
  if (vault) rmSync(vault, { recursive: true, force: true })
  vault = ''
})

describe('npm run invariants:check', () => {
  it('reports the invariant entries of a vault diagnostics log and exits 1', () => {
    const root = vaultWithLog([
      { at: '2026-09-28T10:00:00.000Z', category: 'vault', event: 'refresh_done', details: {} },
      { at: '2026-09-28T10:00:05.000Z', category: 'invariant', event: 'blank-overwrite', details: { id: 'main-1-1', process: 'main', message: 'note/note_1.md: an existing note was replaced with a blank note' } },
    ])
    const result = run('--vault', root)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('[main] blank-overwrite: note/note_1.md: an existing note was replaced with a blank note')
    expect(result.stdout).toContain('1 violation(s)')
  })

  it('exits 0 with none, and --since leaves out earlier sessions', () => {
    const root = vaultWithLog([
      { at: '2026-09-28T10:00:05.000Z', category: 'invariant', event: 'idle-write', details: { process: 'renderer', message: 'appendFile x while the app was idle' } },
    ])
    const result = run('--vault', root, '--since', '2026-09-28T11:00:00Z')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('no violations')
  })

  it('reports a diagnostics line that is not JSON and exits 1', () => {
    const root = vaultWithLog([])
    writeFileSync(join(root, '.poutine', 'diagnostics', 'runtime-debug.jsonl'), 'not "invariant" json\n')
    const result = run('--vault', root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('[invariants]')
    expect(result.stderr).toContain('not JSON')
    expect(result.stdout).toContain('1 unreadable line(s)')
  })
})
