import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { newestFullRun } from './slow-tests.mjs'

const temp = useTempDirs('slow-tests-')

describe('newestFullRun', () => {
  it('returns the newest retained whole-suite vitest.json and ignores other runs', () => {
    const base = temp.make('logs-')
    const older = join(base, 'wt-older')
    const newer = join(base, 'wt-newer')
    const quick = join(base, 'wt-quick')
    for (const dir of [older, newer, quick]) mkdirSync(dir)
    writeFileSync(join(older, 'vitest.json'), '{"testResults":[]}')
    writeFileSync(join(older, 'mode.txt'), 'full: whole vitest suite: cold\n')
    writeFileSync(join(newer, 'vitest.json'), '{"testResults":[]}')
    writeFileSync(join(newer, 'mode.txt'), 'full: whole vitest suite: warm\n')
    writeFileSync(join(quick, 'vitest.json'), '{"testResults":[]}')
    writeFileSync(join(quick, 'mode.txt'), 'quick: related files\n')
    expect(newestFullRun(base)).toBe(join(newer, 'vitest.json'))
    expect(newestFullRun(join(base, 'missing'))).toBeNull()
  })
})