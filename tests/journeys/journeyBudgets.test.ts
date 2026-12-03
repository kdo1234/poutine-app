import { describe, expect, it } from 'vitest'
import budgetFile from '../../config/journey-budgets.json' with { type: 'json' }
import { budgetProblems, type JourneyBudgets } from './journeyBudgets'
import { percentile } from './journeyMeter'

const budgets: JourneyBudgets = { objects: 10, targetsMs: {}, limitsMs: { linux: { type: 40 } } }
const typed = (p95: number) => ({ type: { p50: 1, p95, samples: 3 } })

describe('journey budgets (PERF-1)', () => {
  it('passes a run within its limits and names a journey over one', () => {
    expect(budgetProblems(budgets, 'linux', 10, typed(40))).toEqual([])
    expect(budgetProblems(budgets, 'linux', 10, typed(41))).toEqual(['"type" took 41 ms at p95; its limit on linux is 40 ms'])
  })

  it('fails a run that measured nothing for a limit, or has no limits to be held to', () => {
    expect(budgetProblems(budgets, 'linux', 10, {})).toEqual(['"type" has a limit and was not measured'])
    expect(budgetProblems(budgets, 'linux', 10, typed(Number.NaN))).toHaveLength(1)
    expect(budgetProblems(budgets, 'darwin', 10, typed(1))[0]).toMatch(/darwin has no limits yet/u)
    expect(budgetProblems(budgets, 'linux', 11, typed(1))[0]).toMatch(/limits are for 10 objects/u)
  })

  it('takes the 95th percentile as the sample 95 in 100 are at or under', () => {
    expect(percentile([5, 1, 4, 2, 3], 0.5)).toBe(3)
    expect(percentile(Array.from({ length: 100 }, (_, index) => index + 1), 0.95)).toBe(95)
    expect(percentile([], 0.95)).toBeNaN()
  })

  it('keeps every committed limit on a core journey at or under twice its target', () => {
    const committed = budgetFile as JourneyBudgets
    for (const limits of Object.values(committed.limitsMs)) {
      for (const [journey, target] of Object.entries(committed.targetsMs)) expect(limits![journey], journey).toBeLessThanOrEqual(target * 2)
    }
  })
})
