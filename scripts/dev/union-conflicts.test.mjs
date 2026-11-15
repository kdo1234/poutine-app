import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'union-conflicts.mjs')
const dir = temp.make('union-conflicts-')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('union-conflicts', () => {
  it('turns append-only id lists and plain hunks into their union, in order, with no markers', () => {
    const file = join(dir, 'owners.ts')
    writeFileSync(file, [
      'const owners = [',
      "  'a', 'b',",
      '<<<<<<< HEAD',
      "  'c', 'd',",
      '=======',
      "  'd', 'e',",
      '>>>>>>> theirs',
      ']',
      'const rows = [',
      '<<<<<<< HEAD',
      '  ours(),',
      '=======',
      '  theirs(),',
      '>>>>>>> theirs',
      ']',
      '',
    ].join('\n'))
    const r = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
    expect(r.stdout).toContain('2 hunks resolved')
    expect(readFileSync(file, 'utf8')).toBe(
      ["const owners = [", "  'a', 'b',", "  'c', 'd', 'e',", ']', 'const rows = [', '  ours(),', '  theirs(),', ']', ''].join('\n'),
    )
  })
})
