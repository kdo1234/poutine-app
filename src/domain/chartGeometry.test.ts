import { describe, expect, it } from 'vitest'
import {
  barChartRects,
  chartValueScaleMax,
  lineChartPoints,
  pieSliceArcs,
  svgPolylinePath,
} from './chartGeometry'
import { at } from '../test/at';

describe('chartValueScaleMax', () => {
  it('returns the max positive value and never zero', () => {
    expect(chartValueScaleMax([2, 8, 4])).toBe(8)
    expect(chartValueScaleMax([0, 0])).toBe(1)
    expect(chartValueScaleMax([])).toBe(1)
    expect(chartValueScaleMax([Number.NaN, 3])).toBe(3)
  })
})

describe('barChartRects', () => {
  it('lays out bars across the plot width with gaps', () => {
    const rects = barChartRects([10, 5], { width: 100, height: 50, gap: 10 })
    expect(rects).toEqual([
      { x: 0, y: 0, width: 45, height: 50 },
      { x: 55, y: 25, width: 45, height: 25 },
    ])
  })

  it('clamps negative values to zero-height bars', () => {
    const rects = barChartRects([-3, 6], { width: 90, height: 60, gap: 10 })
    expect(at(rects, 0).height).toBe(0)
    expect(at(rects, 0).y).toBe(60)
    expect(at(rects, 1).height).toBe(60)
  })

  it('returns no rects for an empty series', () => {
    expect(barChartRects([], { width: 100, height: 50 })).toEqual([])
  })
})

describe('lineChartPoints', () => {
  it('spaces points evenly and scales values to the plot height', () => {
    expect(lineChartPoints([0, 5, 10], { width: 100, height: 40 })).toEqual([
      { x: 0, y: 40 },
      { x: 50, y: 20 },
      { x: 100, y: 0 },
    ])
  })

  it('centers a single point', () => {
    expect(lineChartPoints([7], { width: 100, height: 40 })).toEqual([{ x: 50, y: 0 }])
  })
})

describe('svgPolylinePath', () => {
  it('builds a move/line path', () => {
    expect(svgPolylinePath([{ x: 0, y: 40 }, { x: 50, y: 20 }])).toBe('M 0 40 L 50 20')
    expect(svgPolylinePath([])).toBe('')
  })
})

describe('pieSliceArcs', () => {
  it('produces proportional slices starting at 12 o\'clock', () => {
    const firstSource = pieSliceArcs([1, 1], { cx: 50, cy: 50, r: 40 })
    const first = at(firstSource, 0)
    const second = at(firstSource, 1)
    expect(first.fraction).toBeCloseTo(0.5)
    expect(second.fraction).toBeCloseTo(0.5)
    // Half circle: from top (50,10) to bottom (50,90).
    expect(first.d).toContain('M 50 50')
    expect(first.d).toContain('L 50 10')
    expect(first.d).toContain('90')
    expect(first.midAngle).toBeCloseTo(Math.PI / 2)
    expect(second.midAngle).toBeCloseTo(Math.PI * 1.5)
  })

  it('uses the large-arc flag for slices over half the circle', () => {
    const bigSource = pieSliceArcs([3, 1], { cx: 0, cy: 0, r: 10 })
    const big = at(bigSource, 0)
    const small = at(bigSource, 1)
    expect(big.d).toContain('A 10 10 0 1 1')
    expect(small.d).toContain('A 10 10 0 0 1')
  })

  it('renders a single slice as a near-full circle', () => {
    const only = at(pieSliceArcs([5], { cx: 0, cy: 0, r: 10 }), 0)
    expect(only.fraction).toBe(1)
    expect(only.d).toContain('A 10 10 0 1 1')
    expect(only.d).not.toBe('')
  })

  it('handles zero totals and zero-value slices', () => {
    expect(pieSliceArcs([0, 0], { cx: 0, cy: 0, r: 10 })).toEqual([
      { d: '', fraction: 0, midAngle: 0 },
      { d: '', fraction: 0, midAngle: 0 },
    ])
    const slices = pieSliceArcs([2, 0, 2], { cx: 0, cy: 0, r: 10 })
    expect(at(slices, 1).d).toBe('')
    expect(at(slices, 1).fraction).toBe(0)
    expect(at(slices, 2).fraction).toBeCloseTo(0.5)
  })
})
