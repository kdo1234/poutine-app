/**
 * Hand-rolled SVG chart primitives for poutine-view blocks (bar/line/pie).
 * Geometry comes from the pure helpers in src/domain/chartGeometry.ts;
 * colors are theme tokens only, no animation, sized via viewBox.
 * See docs/object-table-block-design.md and docs/ui-component-strategy.md.
 */
import { barChartRects, lineChartPoints, pieSliceArcs, svgPolylinePath } from '../domain/chartGeometry'
import { poutineViewNumberText, type PoutineViewChartPoint } from '../domain/poutineViewRollups'
import { EmptyState } from './FormAtoms'
import { poutineViewSeriesColor, truncateChartLabel } from './poutineViewChartLabels'

// Dedicated categorical palette (theme.css --chart-1…8, finding 5) — the
// semantic status tokens this used to borrow (--warning, --overdue, …)
// repeat hues and are literally identical in dark mode for some pairs.
type ChartProps = {
  series: PoutineViewChartPoint[]
  ariaLabel: string
}

const plotWidth = 300
const plotHeight = 120
const plotLeft = 10
const plotTop = 18
const labelBand = 16
const chartWidth = plotWidth + plotLeft * 2
const chartHeight = plotTop + plotHeight + labelBand + 6

function ChartEmpty() {
  return <EmptyState className="poutine-view-chart-empty">No data to chart.</EmptyState>
}

/**
 * Text alternative for bar/line charts (finding 6): the SVG's <title>
 * tooltips are unreachable by keyboard or touch, so screen-reader and
 * keyboard users had no way to read the values at all. A visually-hidden
 * table (the pie chart's legend is already visible text, so it doesn't
 * need one) carries exactly what the chart shows.
 */
function ChartDataTable({ series, ariaLabel }: ChartProps) {
  return (
    <table className="sr-only" aria-label={ariaLabel}>
      <thead>
        <tr><th>Category</th><th>Value</th></tr>
      </thead>
      <tbody>
        {series.map((point, index) => (
          <tr key={`${point.label}-${index}`}>
            <td>{point.label}</td>
            <td>{poutineViewNumberText(point.value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** A chart point's value above its mark and its (truncated, titled) label under the axis. */
function ChartPointTexts({ x, valueY, point }: { x: number; valueY: number; point: { label: string; value: number } }) {
  return (
    <>
      <text x={x} y={valueY} textAnchor="middle" fontSize={10} fill="var(--type-color-secondary)">
        {poutineViewNumberText(point.value)}
      </text>
      <text x={x} y={plotTop + plotHeight + 12} textAnchor="middle" fontSize={10} fill="var(--type-color-secondary)">
        <title>{point.label}</title>
        {truncateChartLabel(point.label)}
      </text>
    </>
  )
}

export function PoutineViewBarChart({ series, ariaLabel }: ChartProps) {
  if (series.length === 0) return <ChartEmpty />
  const rects = barChartRects(series.map((point) => point.value), { width: plotWidth, height: plotHeight, gap: 8 })
  return (
    <>
    <ChartDataTable series={series} ariaLabel={ariaLabel} />
    <svg className="poutine-view-chart" viewBox={`0 0 ${chartWidth} ${chartHeight}`} role="img" aria-label={ariaLabel}>
      <line x1={plotLeft} y1={plotTop + plotHeight} x2={plotLeft + plotWidth} y2={plotTop + plotHeight} stroke="var(--table-border)" strokeWidth={1} />
      {series.map((point, index) => {
        const rect = rects[index]
        if (!rect) return null
        const centerX = plotLeft + rect.x + rect.width / 2
        return (
          <g key={`${point.label}-${index}`}>
            <rect x={plotLeft + rect.x} y={plotTop + rect.y} width={rect.width} height={rect.height} fill={poutineViewSeriesColor(index)} rx={2}>
              <title>{`${point.label}: ${poutineViewNumberText(point.value)}`}</title>
            </rect>
            <ChartPointTexts x={centerX} valueY={plotTop + rect.y - 4} point={point} />
          </g>
        )
      })}
    </svg>
    </>
  )
}

export function PoutineViewLineChart({ series, ariaLabel }: ChartProps) {
  if (series.length === 0) return <ChartEmpty />
  const points = lineChartPoints(series.map((point) => point.value), { width: plotWidth, height: plotHeight })
  const path = svgPolylinePath(points.map((point) => ({ x: plotLeft + point.x, y: plotTop + point.y })))
  return (
    <>
    <ChartDataTable series={series} ariaLabel={ariaLabel} />
    <svg className="poutine-view-chart" viewBox={`0 0 ${chartWidth} ${chartHeight}`} role="img" aria-label={ariaLabel}>
      <line x1={plotLeft} y1={plotTop + plotHeight} x2={plotLeft + plotWidth} y2={plotTop + plotHeight} stroke="var(--table-border)" strokeWidth={1} />
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} />
      {series.map((point, index) => {
        const at = points[index]
        if (!at) return null
        return (
          <g key={`${point.label}-${index}`}>
            <circle cx={plotLeft + at.x} cy={plotTop + at.y} r={3} fill="var(--accent)">
              <title>{`${point.label}: ${poutineViewNumberText(point.value)}`}</title>
            </circle>
            <ChartPointTexts x={plotLeft + at.x} valueY={plotTop + at.y - 6} point={point} />
          </g>
        )
      })}
    </svg>
    </>
  )
}

export function PoutineViewPieChart({ series, ariaLabel }: ChartProps) {
  if (series.length === 0) return <ChartEmpty />
  const slices = pieSliceArcs(series.map((point) => point.value), { cx: 70, cy: 70, r: 60 })
  const total = series.reduce((sum, point) => sum + Math.max(0, point.value), 0)
  return (
    <div className="poutine-view-pie">
      <svg className="poutine-view-chart poutine-view-chart-pie" viewBox="0 0 140 140" role="img" aria-label={ariaLabel}>
        {slices.map((slice, index) => (slice.d ? (
          <path key={`${series[index]?.label}-${index}`} d={slice.d} fill={poutineViewSeriesColor(index)} stroke="var(--panel)" strokeWidth={1}>
            <title>{`${series[index]?.label ?? ''}: ${poutineViewNumberText(series[index]?.value ?? 0)}`}</title>
          </path>
        ) : null))}
      </svg>
      <ul className="poutine-view-legend">
        {series.map((point, index) => (
          <li key={`${point.label}-${index}`}>
            <span className="poutine-view-legend-swatch" style={{ background: poutineViewSeriesColor(index) }} aria-hidden="true" />
            <span className="poutine-view-legend-label">{point.label}</span>
            <span className="poutine-view-legend-value">
              {poutineViewNumberText(point.value)}
              {total > 0 ? ` (${Math.round(Math.max(0, point.value) / total * 100)}%)` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
