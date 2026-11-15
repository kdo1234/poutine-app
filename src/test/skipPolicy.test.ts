// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { describeOptIn, describeUnlessMissing, itUnlessMissing, noteRequiredSkip, optedIn, runningInCi, skipTestIfMissing } from './skipPolicy'

describe('the test skip policy (Y11)', () => {
  it.each([
    [{}, false],
    [{ CI: '' }, false],
    [{ CI: '0' }, false],
    [{ CI: 'false' }, false],
    [{ CI: '1' }, true],
    [{ CI: 'true' }, true],
  ])('reads CI from %j as %s', (env, expected) => {
    expect(runningInCi(env)).toBe(expected)
  })

  it('prints a missing requirement locally and fails under CI', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    noteRequiredSkip('tar is not installed', {})
    expect(warn).toHaveBeenCalledWith('[skipped] tar is not installed')
    warn.mockRestore()
    expect(() => noteRequiredSkip('tar is not installed', { CI: '1' })).toThrow(/skipped under CI: tar is not installed/u)
    expect(() => noteRequiredSkip('runtime missing', { POUTINE_GATE_FULL: '1' }, true)).toThrow(/skipped under the full gate: runtime missing/u)
    noteRequiredSkip('runtime missing', { POUTINE_GATE_FULL: '1' })
    noteRequiredSkip('runtime missing', {}, true)
  })

  it('runs a suite or test when nothing is missing, and skips it visibly otherwise', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ci = process.env.CI
    delete process.env.CI
    try {
      expect(describeUnlessMissing(false)).toBe(describe)
      expect(itUnlessMissing(undefined)).toBe(it)
      expect(describeUnlessMissing('no helper')).not.toBe(describe)
      expect(itUnlessMissing('no helper')).not.toBe(it)
      const ctx = { skip: vi.fn() }
      expect(skipTestIfMissing(ctx, false)).toBe(false)
      expect(skipTestIfMissing(ctx, 'no tar')).toBe(true)
      expect(ctx.skip).toHaveBeenCalledWith('no tar')
      expect(warn).toHaveBeenCalledTimes(3)
    } finally {
      if (ci !== undefined) process.env.CI = ci
      warn.mockRestore()
    }
  })

  it('skips an opt-in suite with how to opt in, and checks its requirements once opted in', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(optedIn('POUTINE_X', {})).toBe(false)
    expect(optedIn('POUTINE_X', { POUTINE_X: '1' })).toBe(true)
    expect(describeOptIn(false, 'set POUTINE_X=1', () => 'never asked')).not.toBe(describe)
    expect(info).toHaveBeenCalledWith('[opt-in, skipped] set POUTINE_X=1')
    expect(describeOptIn(true, 'set POUTINE_X=1', () => false)).toBe(describe)
    info.mockRestore()
  })
})
