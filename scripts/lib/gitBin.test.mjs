import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { gitBin } from './gitBin.mjs'

describe('gitBin', () => {
  it('is the fixed absolute git, and that file is present', () => {
    expect(gitBin).toBe('/usr/bin/git')
    expect(existsSync(gitBin)).toBe(true)
  })
})
