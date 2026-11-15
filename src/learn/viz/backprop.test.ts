// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildBackpropGraph, gradsAtStep } from './backprop'
import { at } from '../../test/at';

describe('buildBackpropGraph: a*b+c', () => {
  const graph = buildBackpropGraph('a*b+c', { a: 2, b: -3, c: 10 })

  it('computes the forward pass', () => {
    const t1 = graph.nodes.find((n) => n.label === 'a*b')
    const out = graph.nodes.find((n) => n.label === 'a*b+c')
    expect(t1?.value).toBe(-6)
    expect(out?.value).toBe(4)
  })

  it('computes the classic micrograd gradients: a=-3, b=2, c=1', () => {
    expect(graph.finalGrads.a).toBe(-3)
    expect(graph.finalGrads.b).toBe(2)
    expect(graph.finalGrads.c).toBe(1)
  })

  it('steps backward one node at a time, output first', () => {
    expect(graph.steps.map((s) => s.nodeLabel)).toEqual(['a*b+c', 'a*b'])
  })

  it('writes out the local * upstream = contribution arithmetic for each step', () => {
    const outStep = at(graph.steps, 0)
    const mulStep = at(graph.steps, 1)
    expect(outStep.contributions).toEqual([
      { toId: expect.any(String), toLabel: 'a*b', localGrad: 1, upstreamGrad: 1, contribution: 1 },
      { toId: expect.any(String), toLabel: 'c', localGrad: 1, upstreamGrad: 1, contribution: 1 },
    ])
    expect(mulStep.contributions).toEqual([
      { toId: expect.any(String), toLabel: 'a', localGrad: -3, upstreamGrad: 1, contribution: -3 },
      { toId: expect.any(String), toLabel: 'b', localGrad: 2, upstreamGrad: 1, contribution: 2 },
    ])
  })

  it('gradsAtStep accumulates incrementally', () => {
    expect(gradsAtStep(graph, 0)).toEqual({ [graph.outputId]: 1 })
    const afterFirst = gradsAtStep(graph, 1)
    const aId = graph.nodes.find((n) => n.label === 'a*b')!.id
    const cId = graph.nodes.find((n) => n.label === 'c')!.id
    expect(afterFirst[aId]).toBe(1)
    expect(afterFirst[cId]).toBe(1)
    const final = gradsAtStep(graph, graph.steps.length)
    const byLabel = Object.fromEntries(graph.nodes.map((n) => [n.label, final[n.id]]))
    expect(byLabel.a).toBe(-3)
    expect(byLabel.b).toBe(2)
    expect(byLabel.c).toBe(1)
  })
})

describe('buildBackpropGraph: tanh(a*b+c)', () => {
  it('applies the tanh local gradient (1 - tanh(x)^2)', () => {
    const graph = buildBackpropGraph('tanh(a*b+c)', { a: 2, b: -3, c: 10 })
    const out = graph.nodes.find((n) => n.label === 'tanh(a*b+c)')!
    const tanhStep = graph.steps.find((s) => s.nodeLabel === 'tanh(a*b+c)')!
    expect(at(tanhStep.contributions, 0).localGrad).toBeCloseTo(1 - out.value * out.value, 10)
  })
})

describe('buildBackpropGraph: (a+b)*(a-b)', () => {
  it('accumulates gradient for a shared input from both branches', () => {
    const graph = buildBackpropGraph('(a+b)*(a-b)', { a: 3, b: 2 })
    // d/da[(a+b)(a-b)] = d/da[a^2-b^2] = 2a = 6; d/db = -2b = -4.
    expect(graph.finalGrads.a).toBeCloseTo(6, 10)
    expect(graph.finalGrads.b).toBeCloseTo(-4, 10)
  })
})
