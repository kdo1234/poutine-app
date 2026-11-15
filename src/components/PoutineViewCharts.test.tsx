import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  PoutineViewBarChart,
  PoutineViewLineChart,
  PoutineViewPieChart
} from './PoutineViewCharts'
import { poutineViewSeriesColor, truncateChartLabel } from './poutineViewChartLabels'

const series = [
  { label: 'open', value: 3 },
  { label: 'done', value: 1 },
]

describe('poutineViewSeriesColor', () => {
  it('cycles through the dedicated chart palette (finding 5), not semantic status tokens', () => {
    expect(poutineViewSeriesColor(0)).toBe('var(--chart-1)')
    expect(poutineViewSeriesColor(1)).toBe('var(--chart-2)')
    expect(poutineViewSeriesColor(8)).toBe('var(--chart-1)')
  })

  it('never repeats a token across all 8 series', () => {
    const tokens = new Set(Array.from({ length: 8 }, (_, index) => poutineViewSeriesColor(index)))
    expect(tokens.size).toBe(8)
  })
})

describe('truncateChartLabel', () => {
  it('truncates long labels with an ellipsis', () => {
    expect(truncateChartLabel('short')).toBe('short')
    expect(truncateChartLabel('a very long group label', 8)).toBe('a very…')
  })
})

describe('chart components', () => {
  it('renders a bar chart with one rect per point', () => {
    const { container } = render(<PoutineViewBarChart series={series} ariaLabel="Tasks by status" />)
    expect(screen.getByRole('img', { name: 'Tasks by status' })).toBeInTheDocument()
    expect(container.querySelectorAll('rect')).toHaveLength(2)
  })

  it('renders a line chart with a path and point markers', () => {
    const { container } = render(<PoutineViewLineChart series={series} ariaLabel="Trend" />)
    expect(container.querySelector('path')?.getAttribute('d')).toContain('M ')
    expect(container.querySelectorAll('circle')).toHaveLength(2)
  })

  it('renders a pie chart with slices and a legend with percentages', () => {
    const { container } = render(<PoutineViewPieChart series={series} ariaLabel="Share" />)
    expect(container.querySelectorAll('path')).toHaveLength(2)
    expect(screen.getByText('open')).toBeInTheDocument()
    expect(screen.getByText('3 (75%)')).toBeInTheDocument()
    expect(screen.getByText('1 (25%)')).toBeInTheDocument()
  })

  it('renders an empty notice for empty series', () => {
    render(<PoutineViewBarChart series={[]} ariaLabel="Empty" />)
    expect(screen.getByText('No data to chart.')).toBeInTheDocument()
  })

  it('gives the bar chart a text alternative table (finding 6) — values reachable without hover/touch', () => {
    render(<PoutineViewBarChart series={series} ariaLabel="Tasks by status" />)
    const table = screen.getByRole('table', { name: 'Tasks by status' })
    expect(table.querySelectorAll('tr')).toHaveLength(series.length + 1) // header + one row per point
    expect(screen.getByRole('row', { name: /open\s+3/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /done\s+1/ })).toBeInTheDocument()
  })

  it('gives the line chart a text alternative table too', () => {
    render(<PoutineViewLineChart series={series} ariaLabel="Trend" />)
    const table = screen.getByRole('table', { name: 'Trend' })
    expect(table.querySelectorAll('tr')).toHaveLength(series.length + 1)
  })
})

describe('chart point texts', () => {
  const longSeries = [
    { label: 'open', value: 3 },
    { label: 'a very long label indeed here', value: 1 },
  ]
  const textsOf = (container: HTMLElement) => [...container.querySelectorAll('svg text')].map((node) => `${node.getAttribute('x')},${node.getAttribute('y')}`)

  it.each([
    ['bar', PoutineViewBarChart, ['83,14', '83,150', '237,94', '237,150']],
    ['line', PoutineViewLineChart, ['10,12', '10,150', '310,92', '310,150']],
  ])('puts the %s chart value above its mark and the label on the axis line', (_name, Chart, positions) => {
    const { container } = render(<Chart series={longSeries} ariaLabel="c" />)
    expect(textsOf(container)).toEqual(positions)
    expect([...container.querySelectorAll('svg text')].map((node) => node.firstChild?.textContent)).toEqual(['3', 'open', '1', 'a very long label indeed here'])
    expect(container.querySelectorAll('svg text title')[1]?.textContent).toBe('a very long label indeed here')
  })
})

