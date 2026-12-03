import { describe, expect, it } from 'vitest'
import { fastestOf } from './fastestOf'

describe('fastestOf', () => {
  it('runs the work the given number of times and reports the fastest run', () => {
    let calls = 0
    const best = fastestOf(3, () => { calls++ })
    expect(calls).toBe(3)
    expect(best).toBeGreaterThanOrEqual(0)
  })
})
