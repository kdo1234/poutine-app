import { describe, expect, it } from 'vitest'
import { chaosSteps, parseChaosArgs } from './chaos-campaign.mjs'

describe('chaos campaign (npm run test:chaos)', () => {
  it('covers every chaos suite, each under its own hard time limit', () => {
    expect(chaosSteps.map((step) => step.id)).toEqual(['vitest', 'lan', 'relay', 'capture', 'electron'])
    for (const step of chaosSteps) {
      expect(step.timeoutMs).toBeGreaterThan(0)
      expect(step.timeoutMs).toBeLessThanOrEqual(60 * 60_000)
    }
  })

  it('parses --only, --seeds and --minutes, with a 120-minute total limit by default', () => {
    expect(parseChaosArgs([])).toEqual({ only: [], seeds: undefined, minutes: 120, list: false })
    expect(parseChaosArgs(['--only', 'vitest,relay', '--seeds', '5', '--minutes', '30', '--list'])).toEqual({ only: ['vitest', 'relay'], seeds: 5, minutes: 30, list: true })
    expect(() => parseChaosArgs(['--only', 'nope'])).toThrow(/Unknown chaos step "nope"/u)
  })
})
