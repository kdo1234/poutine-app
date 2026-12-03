import { statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { gateLogRoot } from './gateLogRoot.mjs'

const temp = useTempDirs('gate-log-root-')

describe('gateLogRoot', () => {
  it('creates an owner-only directory under the home cache, not a shared temp name', () => {
    const home = temp.make('home-')
    const dir = gateLogRoot(home)
    expect(dir).toBe(join(home, '.cache', 'poutine', 'gate-logs'))
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700)
    if (process.platform !== 'win32') expect(statSync(join(home, '.cache', 'poutine')).mode & 0o777).toBe(0o700)
  })
})
