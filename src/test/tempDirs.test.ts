// @vitest-environment node
import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from './tempDirs'

describe('useTempDirs (GH9)', () => {
  const temp = useTempDirs('temp-dirs-test-')
  let left = ''

  it.fails('makes a folder, and this test fails after it', () => {
    left = temp.make()
    expect(existsSync(left)).toBe(true)
    throw new Error('the test failed')
  })

  it('removed the failed test\'s folder after it', () => {
    expect(left).not.toBe('')
    expect(existsSync(left)).toBe(false)
  })
})
