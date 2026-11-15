import { describe, expect, it } from 'vitest'
import { ratchetOutcome, unpinnedProblem } from './ratchetRecord'

describe('a ratchet with no pin', () => {
  it('fails, strict or size, naming the measured value and the config line to add', () => {
    for (const size of [new Set<string>(), new Set(['brand-new'])]) {
      const outcome = ratchetOutcome('X-1', 'brand-new', undefined, 7, size)
      expect(outcome.problem).toBe(unpinnedProblem('X-1', 'brand-new', 7))
      expect(outcome.problem).toContain('measured 7')
      expect(outcome.problem).toContain('`"brand-new": 7,` to config/principle-ratchets.json')
      expect(outcome.problem).toContain('"Ratchet `brand-new`: 7" to docs/technical-guide.md')
    }
  })

  it('fails at a measured 0 too, and a pinned ratchet still passes at its pin', () => {
    expect(ratchetOutcome('X-1', 'brand-new', undefined, 0).problem).toContain('measured 0')
    expect(ratchetOutcome('X-1', 'brand-new', 3, 3).problem).toBeNull()
  })
})
