import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sweepStaleE2eRoots } from './staleTempRoots'

describe('sweepStaleE2eRoots', () => {
  let tmp = ''
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

  it('removes poutine-e2e roots older than a day and leaves newer roots and other folders', () => {
    tmp = mkdtempSync(join(tmpdir(), 'sweep-test-'))
    const now = Date.now()
    const make = (name: string, ageMs: number) => {
      mkdirSync(join(tmp, name))
      writeFileSync(join(tmp, name, 'f.txt'), 'x')
      utimesSync(join(tmp, name), new Date(now - ageMs), new Date(now - ageMs))
    }
    make('poutine-e2e-old', 25 * 60 * 60_000)
    make('poutine-e2e-new', 60_000)
    make('other-old', 48 * 60 * 60_000)
    expect(sweepStaleE2eRoots(tmp, now)).toEqual(['poutine-e2e-old'])
    expect([existsSync(join(tmp, 'poutine-e2e-old')), existsSync(join(tmp, 'poutine-e2e-new')), existsSync(join(tmp, 'other-old'))]).toEqual([false, true, true])
  })
})
