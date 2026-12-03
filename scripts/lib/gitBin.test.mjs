import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { gitBin } from './gitBin.mjs'

describe('gitBin', () => {
  it('is the git this platform runs, and that file is present', () => {
    expect(existsSync(gitBin)).toBe(true)
    if (process.platform === 'win32') expect(gitBin.toLowerCase().endsWith('git.exe')).toBe(true)
    else expect(gitBin).toBe('/usr/bin/git')
  })
})
