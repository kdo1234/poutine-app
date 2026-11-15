import { describe, expect, it } from 'vitest'
import { rowStarts, windowRange } from './listWindowModel'

function elapsedMs(start: number) {
  return performance.now() - start
}

describe('listWindowModel', () => {
  it('keeps virtualization range calculation bounded for long lists and logs', () => {
    const start = performance.now()
    const starts = rowStarts(Array.from({ length: 50_000 }, (_, index) => `row-${index}`), new Map(), 72)
    const ranges = Array.from({ length: 2_000 }, (_, index) => windowRange({
      starts,
      count: 50_000,
      scrollTop: index * 37,
      viewportHeight: 760,
      overscan: 8,
      unmeasured: { from: 'head', rows: 48 },
    }))
    const ms = elapsedMs(start)

    expect(ranges[0]).toEqual({ start: 0, end: 20 })
    expect(ranges.at(-1)?.end).toBeLessThanOrEqual(50_000)
    expect(ms, `virtual range stress took ${Math.round(ms)}ms, budget 150ms`).toBeLessThan(150)
  })
})
