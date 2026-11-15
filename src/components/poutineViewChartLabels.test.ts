import { describe, expect, it } from 'vitest'
import { poutineViewSeriesColor, truncateChartLabel } from './poutineViewChartLabels'

describe('poutineViewChartLabels', () => {
  it('cycles the eight chart colour tokens', () => {
    expect(poutineViewSeriesColor(0)).toBe('var(--chart-1)')
    expect(poutineViewSeriesColor(8)).toBe('var(--chart-1)')
    expect(poutineViewSeriesColor(9)).toBe('var(--chart-2)')
  })

  it('shortens a long label with an ellipsis and keeps a short one', () => {
    expect(truncateChartLabel('short')).toBe('short')
    expect(truncateChartLabel('a very long label indeed', 8)).toBe('a very…')
    expect(truncateChartLabel('abcdef', 1)).toBe('a…')
  })
})
