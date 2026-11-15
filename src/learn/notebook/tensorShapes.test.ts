// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { dtypeLabel, formatShape, hintDimNames, lastExpressionName } from './tensorShapes'
import { traceRows } from './traceModel'
import type { TraceStep } from '../kernel/kernelProtocol'

describe('tensor shape helpers', () => {
  it('formats shapes the way Python prints them', () => {
    expect(formatShape([2, 3, 4])).toBe('(2, 3, 4)')
    expect(formatShape([5])).toBe('(5,)')
    expect(formatShape([])).toBe('scalar')
    expect(dtypeLabel('torch.float32')).toBe('float32')
    expect(dtypeLabel('float64')).toBe('float64')
  })

  it('hints dim letters from conventional variable names and ranks', () => {
    expect(hintDimNames('x', 3)).toEqual(['B', 'T', 'C'])
    expect(hintDimNames('logits', 3)).toEqual(['B', 'T', 'V'])
    expect(hintDimNames('att', 4)).toEqual(['B', 'H', 'T', 'T'])
    expect(hintDimNames('q', 4)).toEqual(['B', 'H', 'T', 'D'])
    expect(hintDimNames('idx', 2)).toEqual(['B', 'T'])
    expect(hintDimNames('x', 5)).toBeUndefined()
    expect(hintDimNames('weights_of_something', 2)).toBeUndefined()
    expect(hintDimNames(undefined, 2)).toBeUndefined()
  })

  it('finds the variable a cell ends on', () => {
    expect(lastExpressionName('x = torch.ones(2, 3)\nx\n')).toBe('x')
    expect(lastExpressionName('logits  # (B, T, V)')).toBe('logits')
    expect(lastExpressionName('x = 1\nx + 1')).toBeUndefined()
    expect(lastExpressionName('')).toBeUndefined()
  })
})

describe('traceRows', () => {
  const n = (repr: string) => ({ repr, kind: 'number' as const })
  const steps: TraceStep[] = [
    { line: 1, locals: { a: n('1') } },
    { line: 2, locals: { a: n('1'), b: n('2') } },
    { line: 5, locals: { z: n('2') } }, // inside a function the cell called
    { line: 3, locals: { a: n('5'), b: n('2'), r: n('4') } },
  ]

  it('marks each variable new, changed or same', () => {
    expect(traceRows(steps, 0)).toEqual([{ name: 'a', value: n('1'), change: 'new' }])
    expect(traceRows(steps, 1).map((row) => [row.name, row.change])).toEqual([
      ['a', 'same'],
      ['b', 'new'],
    ])
    expect(traceRows(steps, 2).map((row) => [row.name, row.change])).toEqual([['z', 'new']])
  })

  it('compares the first step with the notebook before the cell ran, so leftovers are not new', () => {
    const first: TraceStep[] = [{ line: 1, locals: { a: n('1'), b: n('2') } }]
    expect(traceRows(first, 0, { a: n('1') })).toEqual([
      { name: 'a', value: n('1'), change: 'same' },
      { name: 'b', value: n('2'), change: 'new' },
    ])
  })

  it('compares against each name’s last value, across a function call', () => {
    expect(traceRows(steps, 3).map((row) => [row.name, row.change])).toEqual([
      ['a', 'changed'],
      ['b', 'same'],
      ['r', 'new'],
    ])
  })

  it('returns nothing for an out-of-range step', () => {
    expect(traceRows(steps, 9)).toEqual([])
  })
})
