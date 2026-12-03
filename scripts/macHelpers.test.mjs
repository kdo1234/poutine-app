import { describe, expect, it } from 'vitest'
import { shouldBuildMacHelpers } from './macHelpers.mjs'

describe('Mac helper builds', () => {
  it('runs on Darwin only', () => {
    expect(shouldBuildMacHelpers('darwin')).toBe(true)
    expect(shouldBuildMacHelpers('win32')).toBe(false)
    expect(shouldBuildMacHelpers('linux')).toBe(false)
  })
})
