// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { balanceStep, routeTokens, routerScores, topKIndices } from './moeRouterMath'

describe('routerScores', () => {
  it('returns a probability distribution over experts', () => {
    const scores = routerScores(0, 8)
    expect(scores).toHaveLength(8)
    expect(scores.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10)
    expect(scores.every((s) => s >= 0)).toBe(true)
  })

  it('is deterministic for the same token/expert count', () => {
    expect(routerScores(3, 8)).toEqual(routerScores(3, 8))
  })

  it('different tokens generally get different scores', () => {
    expect(routerScores(0, 8)).not.toEqual(routerScores(1, 8))
  })
})

describe('topKIndices', () => {
  it('picks exactly k experts, highest score first', () => {
    const scores = [0.1, 0.5, 0.05, 0.3, 0.05]
    expect(topKIndices(scores, 2)).toEqual([1, 3])
  })

  it('clamps k to the number of experts', () => {
    expect(topKIndices([0.5, 0.5], 5)).toHaveLength(2)
  })
})

describe('routeTokens', () => {
  it('routes every token to exactly k experts and tallies load', () => {
    const nTokens = 6
    const nExperts = 8
    const k = 2
    const { chosen, loads } = routeTokens(nTokens, nExperts, k)
    expect(chosen).toHaveLength(nTokens)
    chosen.forEach((c) => expect(c).toHaveLength(k))
    expect(loads).toHaveLength(nExperts)
    expect(loads.reduce((a, b) => a + b, 0)).toBe(nTokens * k)
  })

  it('respects top-1 vs top-3', () => {
    const one = routeTokens(6, 8, 1)
    const three = routeTokens(6, 8, 3)
    expect(one.loads.reduce((a, b) => a + b, 0)).toBe(6)
    expect(three.loads.reduce((a, b) => a + b, 0)).toBe(18)
  })
})

describe('balanceStep', () => {
  it('nudges down the bias of the most-overloaded expert, reducing its load next round', () => {
    const nTokens = 6
    const nExperts = 8
    const k = 2
    const bias = new Array(nExperts).fill(0)
    const { loads } = routeTokens(nTokens, nExperts, k, bias)
    const maxLoad = Math.max(...loads)
    const overloaded = loads.indexOf(maxLoad)
    expect(maxLoad).toBeGreaterThan(nTokens * k / nExperts) // it really is above average

    const nudged = balanceStep(loads, bias)
    expect(nudged[overloaded]).toBeLessThan(bias[overloaded])

    const after = routeTokens(nTokens, nExperts, k, nudged)
    expect(after.loads[overloaded]).toBeLessThan(maxLoad)
  })

  it('is a no-op once load is already at or below average', () => {
    const loads = [2, 2, 2, 2]
    const bias = [0, 0, 0, 0]
    expect(balanceStep(loads, bias)).toEqual(bias)
  })
})
