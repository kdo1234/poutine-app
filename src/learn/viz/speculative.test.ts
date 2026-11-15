// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { acceptedPrefixLength, runSpeculativeSteps, speculativeStep } from './speculative'

describe('acceptedPrefixLength', () => {
  it('stops at the first rejection', () => {
    expect(acceptedPrefixLength([true, true, false, true])).toBe(2)
  })

  it('is the full length when nothing is rejected', () => {
    expect(acceptedPrefixLength([true, true, true])).toBe(3)
  })

  it('is 0 when the first token is rejected', () => {
    expect(acceptedPrefixLength([false, true, true])).toBe(0)
  })
})

describe('speculativeStep', () => {
  it('always uses exactly one big-model pass, however many tokens are produced', () => {
    const result = speculativeStep(0, 4, 0.6)
    expect(result.bigModelPasses).toBe(1)
    expect(result.tokensProduced).toBe(result.acceptedCount + 1)
    expect(result.passesSaved).toBe(result.tokensProduced - 1)
  })

  it('acceptanceRate 1 accepts the whole draft plus a bonus token', () => {
    const result = speculativeStep(0, 4, 1)
    expect(result.accepts.every(Boolean)).toBe(true)
    expect(result.acceptedCount).toBe(4)
    expect(result.tokensProduced).toBe(5)
    expect(result.passesSaved).toBe(4)
  })

  it('acceptanceRate 0 rejects immediately, saving nothing', () => {
    const result = speculativeStep(0, 4, 0)
    expect(result.acceptedCount).toBe(0)
    expect(result.tokensProduced).toBe(1)
    expect(result.passesSaved).toBe(0)
  })

  it('is deterministic for the same (round, k, acceptanceRate)', () => {
    expect(speculativeStep(2, 4, 0.5)).toEqual(speculativeStep(2, 4, 0.5))
  })
})

describe('runSpeculativeSteps', () => {
  it('higher acceptance rate saves at least as many big-model passes overall', () => {
    const totalSaved = (rate: number) =>
      runSpeculativeSteps(20, 4, rate).reduce((sum, r) => sum + r.passesSaved, 0)
    expect(totalSaved(0)).toBe(0)
    expect(totalSaved(0.9)).toBeGreaterThan(totalSaved(0.3))
    expect(totalSaved(1)).toBeGreaterThanOrEqual(totalSaved(0.9))
  })
})
