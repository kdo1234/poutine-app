// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { bowlDiverges, bowlStep, classifyBowlStep, distanceToOrigin, runOptimizerRace, signFlips } from './optimizer'
import { at } from '../../test/at';

describe('bowlStep / bowlDiverges (descent-bowl)', () => {
  it('a small step size crawls toward the minimum without diverging', () => {
    expect(bowlDiverges(0.05)).toBe(false)
    let x = 4
    for (let i = 0; i < 5; i++) x = bowlStep(x, 0.05)
    expect(Math.abs(x)).toBeLessThan(4)
    expect(Math.abs(x)).toBeGreaterThan(1) // still far from 0 after only 5 tiny steps
  })

  it('a well-chosen step size settles at the minimum', () => {
    expect(bowlDiverges(0.5)).toBe(false)
    let x = 4
    for (let i = 0; i < 3; i++) x = bowlStep(x, 0.5)
    expect(Math.abs(x)).toBeLessThan(1e-9)
  })

  it('a too-large step size overshoots and diverges', () => {
    expect(bowlDiverges(1.05)).toBe(true)
    let x = 4
    for (let i = 0; i < 5; i++) x = bowlStep(x, 1.05)
    expect(Math.abs(x)).toBeGreaterThan(4) // grows rather than settling
  })

  it('bowlDiverges is exactly the |1 - 2*stepSize| > 1 threshold', () => {
    expect(bowlDiverges(0)).toBe(false)
    expect(bowlDiverges(1)).toBe(false)
    expect(bowlDiverges(1 + 1e-6)).toBe(true)
    expect(bowlDiverges(-1e-6)).toBe(true)
  })
})

describe('runOptimizerRace (optimizer-race)', () => {
  const start = { x: -3, y: 2 }
  const steps = 30
  const race = runOptimizerRace(start, steps)

  it('every trajectory starts at the given start point and has steps+1 points', () => {
    for (const path of [race.sgd, race.momentum, race.adam]) {
      expect(path[0]).toEqual(start)
      expect(path).toHaveLength(steps + 1)
    }
  })

  it('plain gradient descent zig-zags along the steep axis (many sign flips)', () => {
    expect(signFlips(race.sgd, 'y')).toBeGreaterThan(steps * 0.8)
  })

  it('momentum zig-zags less than plain gradient descent', () => {
    expect(signFlips(race.momentum, 'y')).toBeLessThan(signFlips(race.sgd, 'y'))
  })

  it('Adam walks toward the minimum with (almost) no zig-zag', () => {
    expect(signFlips(race.adam, 'y')).toBeLessThanOrEqual(1)
    expect(signFlips(race.adam, 'y')).toBeLessThan(signFlips(race.momentum, 'y'))
  })

  it('all three optimizers make progress toward the minimum', () => {
    const startDist = distanceToOrigin(start)
    expect(distanceToOrigin(at(race.sgd, steps))).toBeLessThan(startDist)
    expect(distanceToOrigin(at(race.momentum, steps))).toBeLessThan(startDist)
    expect(distanceToOrigin(at(race.adam, steps))).toBeLessThan(startDist)
  })
})

describe('classifyBowlStep', () => {
  it('classifies a small step size as too-small (crawls, no sign flip)', () => {
    expect(classifyBowlStep(0.05)).toBe('too-small')
  })

  it('classifies the optimal step size as just-right', () => {
    expect(classifyBowlStep(0.5)).toBe('just-right')
  })

  it('classifies an oscillating-but-convergent step size as overshoot', () => {
    expect(classifyBowlStep(0.9)).toBe('overshoot')
  })

  it('classifies a divergent step size as diverge', () => {
    expect(classifyBowlStep(1.2)).toBe('diverge')
  })
})
