/**
 * Pure SVG geometry for the hand-rolled poutine-view chart primitives
 * (bar/line/pie). No DOM, no theming — components in
 * src/components/PoutineViewCharts.tsx map these shapes onto themed SVG.
 */

export type ChartRect = {
  x: number
  y: number
  width: number
  height: number
}

export type ChartPoint = {
  x: number
  y: number
}

export type PieSlice = {
  d: string
  fraction: number
  /** Midpoint angle in radians (for label placement), measured from 12 o'clock clockwise. */
  midAngle: number
}

/** Upper bound used to normalize values into the plot area (never zero). */
export function chartValueScaleMax(values: readonly number[]): number {
  const max = Math.max(0, ...values.map((value) => (Number.isFinite(value) ? value : 0)))
  return max > 0 ? max : 1
}

/**
 * Vertical bar layout. Bars share the plot area equally with `gap` spacing;
 * negative values clamp to zero height (rollup counts/sums are >= 0 in v1).
 */
export function barChartRects(
  values: readonly number[],
  plot: { width: number; height: number; gap?: number },
): ChartRect[] {
  if (values.length === 0) return []
  const gap = plot.gap ?? 8
  const max = chartValueScaleMax(values)
  const barWidth = Math.max(1, (plot.width - gap * (values.length - 1)) / values.length)
  return values.map((value, index) => {
    const height = Math.max(0, value) / max * plot.height
    return {
      x: index * (barWidth + gap),
      y: plot.height - height,
      width: barWidth,
      height,
    }
  })
}

/** Evenly spaced line points; a single value renders centered. */
export function lineChartPoints(
  values: readonly number[],
  plot: { width: number; height: number },
): ChartPoint[] {
  if (values.length === 0) return []
  const max = chartValueScaleMax(values)
  const step = values.length > 1 ? plot.width / (values.length - 1) : 0
  return values.map((value, index) => ({
    x: values.length > 1 ? index * step : plot.width / 2,
    y: plot.height - Math.max(0, value) / max * plot.height,
  }))
}

export function svgPolylinePath(points: readonly ChartPoint[]): string {
  if (points.length === 0) return ''
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${round(point.x)} ${round(point.y)}`)
    .join(' ')
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function pointOnCircle(cx: number, cy: number, r: number, angle: number): ChartPoint {
  // Angle measured from 12 o'clock, clockwise.
  return {
    x: cx + r * Math.sin(angle),
    y: cy - r * Math.cos(angle),
  }
}

const fullTurn = Math.PI * 2
// A full-circle arc with coincident endpoints renders as nothing; cap just short.
const maxSweep = fullTurn - 0.0001

/**
 * Pie slice arc paths. Slices are proportional to each value's share of the
 * total, starting at 12 o'clock and proceeding clockwise. Zero/negative
 * values produce zero-fraction slices with an empty path.
 */
export function pieSliceArcs(
  values: readonly number[],
  circle: { cx: number; cy: number; r: number },
): PieSlice[] {
  const positive = values.map((value) => (Number.isFinite(value) && value > 0 ? value : 0))
  const total = positive.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return values.map(() => ({ d: '', fraction: 0, midAngle: 0 }))
  const { cx, cy, r } = circle
  let angle = 0
  return positive.map((value) => {
    const fraction = value / total
    const sweep = Math.min(fraction * fullTurn, maxSweep)
    const start = angle
    const end = start + sweep
    angle = start + fraction * fullTurn
    if (sweep <= 0) return { d: '', fraction, midAngle: start }
    const from = pointOnCircle(cx, cy, r, start)
    const to = pointOnCircle(cx, cy, r, end)
    const largeArc = sweep > Math.PI ? 1 : 0
    return {
      d: `M ${round(cx)} ${round(cy)} L ${round(from.x)} ${round(from.y)} A ${r} ${r} 0 ${largeArc} 1 ${round(to.x)} ${round(to.y)} Z`,
      fraction,
      midAngle: start + sweep / 2,
    }
  })
}
