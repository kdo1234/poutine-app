import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import { svgNumber } from './svgNumber'
import type { LineVizParams } from './spec'
import { evaluateLineFn, linspace, numAt, type LineFnParams } from './math'
import './viz.css'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'
import { lineVizSummary } from './lineVizSummary'

export interface LineVizProps {
  params: LineVizParams
}

const SERIES_COLORS = [
  'var(--accent, #2f80ed)',
  'var(--danger-text, #b91c1c)',
  'var(--success, #166534)',
  'var(--warning, #b45309)',
]

/** Series 2 and later are also told apart by their dash pattern, never by colour alone (A11-7). */
const SERIES_DASHES = [undefined, '6 3', '2 3', '8 3 2 3']

const WIDTH = 400
const HEIGHT = 200
const PAD = 28

interface Series {
  label: string
  x: number[]
  y: number[]
  color?: number
}

/** For fn plots with a `controls` entry, the adjustable fnParam and its slider range. */
const FN_CONTROLS: Partial<Record<string, { param: keyof LineFnParams; min: number; max: number; step: number; default: number }>> = {
  std: { param: 'std', min: 0.2, max: 3, step: 0.1, default: 1 },
  mean: { param: 'mean', min: -3, max: 3, step: 0.1, default: 0 },
  warmup: { param: 'warmup', min: 0, max: 50, step: 1, default: 10 },
}

function buildPath(series: Series, xMin: number, xMax: number, yMin: number, yMax: number): string {
  const xSpan = xMax - xMin || 1
  const ySpan = yMax - yMin || 1
  return series.x
    .map((x, i) => {
      const px = PAD + ((x - xMin) / xSpan) * (WIDTH - 2 * PAD)
      const py = HEIGHT - PAD - ((numAt(series.y, i) - yMin) / ySpan) * (HEIGHT - 2 * PAD)
      return `${i === 0 ? 'M' : 'L'}${svgNumber(px, 2)},${svgNumber(py, 2)}`
    })
    .join(' ')
}

export function LineViz({ params }: LineVizProps) {
  const { fn, series: providedSeries, xRange, controls = [], fnParams: initialFnParams, points = [], arrows = [], bars = [], axes, equalAspect, yFromZero = true } = params
  const markerId = useId().replace(/:/g, '')
  const controlKey = fn ? controls.find((c) => c in FN_CONTROLS) : undefined
  const controlSpec = controlKey ? FN_CONTROLS[controlKey] : undefined

  const [controlValue, setControlValue] = useState(
    controlSpec ? (initialFnParams?.[controlSpec.param] ?? controlSpec.default) : 0,
  )
  const controlId = useId()

  const series: Series[] = useMemo(() => {
    if (providedSeries) return providedSeries
    if (!fn) return []
    const [min, max] = xRange ?? [-5, 5]
    const xs = linspace(min, max, 120)
    const fnParams: LineFnParams = controlSpec ? { ...initialFnParams, [controlSpec.param]: controlValue } : (initialFnParams ?? {})
    const ys = evaluateLineFn(fn, xs, fnParams)
    return [{ label: fn, x: xs, y: ys }]
  }, [providedSeries, fn, xRange, controlSpec, controlValue, initialFnParams])

  // Bars need half a slot of room on each side of their x values.
  const barXs = [...new Set(bars.flatMap((b) => b.x))].sort((p, q) => p - q)
  const barFirst = barXs[0] ?? 0
  const barLast = barXs.at(-1) ?? 0
  const barSpan = barXs.length > 1 ? barLast - barFirst : 1
  const barSlot = barXs.length > 1 ? Math.min(barSpan / 3, ...barXs.slice(1).map((x, i) => x - numAt(barXs, i))) : 1
  const allX = [
    ...series.flatMap((s) => s.x),
    ...points.map((p) => p.x),
    ...arrows.flatMap((a) => [a.from[0], a.to[0]]),
    ...(barXs.length > 0 ? [barFirst - barSlot / 2, barLast + barSlot / 2] : []),
  ]
  const allY = [...series.flatMap((s) => s.y), ...points.map((p) => p.y), ...arrows.flatMap((a) => [a.from[1], a.to[1]]), ...bars.flatMap((b) => b.y)].filter((y) => Number.isFinite(y))
  let xMin = Math.min(...allX)
  let xMax = Math.max(...allX)
  // The data's own extents, for the axis end values (the plot area adds padding around them).
  const xData: [number, number] = [xMin, xMax]
  const yData: [number, number] = [yFromZero ? Math.min(...allY, 0) : Math.min(...allY), yFromZero ? Math.max(...allY, 0) : Math.max(...allY)]
  const yMinRaw = yFromZero ? Math.min(...allY, 0) : Math.min(...allY)
  const yMaxRaw = yFromZero ? Math.max(...allY, 0) : Math.max(...allY)
  const yPad = (yMaxRaw - yMinRaw) * 0.1 || 1
  let yMin = yMinRaw - yPad
  let yMax = yMaxRaw + yPad
  if (points.length > 0 || arrows.length > 0) {
    // Room for dots and arrowheads at the edges.
    const xPad = (xMax - xMin) * 0.08 || 1
    xMin -= xPad
    xMax += xPad
  }
  if (equalAspect) {
    // Widen whichever axis is short so one unit spans the same pixels on both.
    const unitsPerPx = Math.max((xMax - xMin) / (WIDTH - 2 * PAD), (yMax - yMin) / (HEIGHT - 2 * PAD))
    const xMid = (xMin + xMax) / 2
    const yMid = (yMin + yMax) / 2
    xMin = xMid - (unitsPerPx * (WIDTH - 2 * PAD)) / 2
    xMax = xMid + (unitsPerPx * (WIDTH - 2 * PAD)) / 2
    yMin = yMid - (unitsPerPx * (HEIGHT - 2 * PAD)) / 2
    yMax = yMid + (unitsPerPx * (HEIGHT - 2 * PAD)) / 2
  }
  const px = (x: number) => PAD + ((x - xMin) / (xMax - xMin || 1)) * (WIDTH - 2 * PAD)
  const py = (y: number) => HEIGHT - PAD - ((y - yMin) / (yMax - yMin || 1)) * (HEIGHT - 2 * PAD)
  const tick = (v: number) => (Math.abs(v) >= 100 ? formatNumber(v, 0) : formatNumber(v, { max: 2 }))
  // Point labels sit above their dot, or below it when an earlier label is already there.
  const placed: Array<{ x: number; y: number }> = []
  const pointLabels = points.map((p) => {
    const x = px(p.x) + 5
    let y = py(p.y) - 6
    if (p.label && placed.some((q) => Math.abs(q.y - y) < 12 && Math.abs(q.x - x) < p.label!.length * 5.5 + 8)) y = py(p.y) + 14
    if (p.label) placed.push({ x, y })
    return { x, y }
  })
  // An arrow's label goes just past its tip, on the side it points to, so the head never covers it.
  const arrowLabel = (a: { from: [number, number]; to: [number, number] }) => {
    const dx = px(a.to[0]) - px(a.from[0])
    const dy = py(a.to[1]) - py(a.from[1])
    const len = Math.hypot(dx, dy) || 1
    return { x: px(a.to[0]) + (dx / len) * 9, y: py(a.to[1]) + (dy / len) * 9 + 4, anchor: dx < -1 ? ('end' as const) : dx > 1 ? ('start' as const) : ('middle' as const) }
  }

  const zeroX = xMin <= 0 && xMax >= 0 ? PAD + ((0 - xMin) / (xMax - xMin || 1)) * (WIDTH - 2 * PAD) : null
  const zeroY = yMin <= 0 && yMax >= 0 ? HEIGHT - PAD - ((0 - yMin) / (yMax - yMin || 1)) * (HEIGHT - 2 * PAD) : null

  return (
    <VizFrame className="learn-viz-line">
      {controlSpec && (
        <div className="learn-viz-controls">
          <VizRange
            id={controlId}
            label={controlKey}
            valueText={formatNumber(controlValue, 2)}
            min={controlSpec.min}
            max={controlSpec.max}
            step={controlSpec.step}
            value={controlValue}
            onChange={setControlValue}
          />
        </div>
      )}

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-hidden="true">
        <line x1={PAD} y1={HEIGHT - PAD} x2={WIDTH - PAD} y2={HEIGHT - PAD} className="learn-viz-line-axis" />
        <line x1={PAD} y1={PAD} x2={PAD} y2={HEIGHT - PAD} className="learn-viz-line-axis" />
        {zeroX !== null && <line x1={zeroX} y1={PAD} x2={zeroX} y2={HEIGHT - PAD} className="learn-viz-line-grid" />}
        {zeroY !== null && <line x1={PAD} y1={zeroY} x2={WIDTH - PAD} y2={zeroY} className="learn-viz-line-grid" />}
        {bars.map((group, g) =>
          group.x.map((x, j) => {
            const slotPx = px(x + barSlot / 2) - px(x - barSlot / 2)
            const w = (slotPx * 0.8) / bars.length
            const left = px(x - barSlot / 2) + slotPx * 0.1 + g * w
            const top = py(Math.max(numAt(group.y, j), 0))
            const bottom = py(Math.min(numAt(group.y, j), 0))
            return (
              <rect
                key={`bar-${g}-${j}`}
                x={left}
                y={top}
                width={Math.max(1, w - 1)}
                height={Math.max(0.5, bottom - top)}
                className="learn-viz-line-bar"
                style={{ fill: SERIES_COLORS[(g + series.length) % SERIES_COLORS.length] }}
              />
            )
          }),
        )}
        {series.map((s, i) => (
          <path
            key={s.label + i}
            d={buildPath(s, xMin, xMax, yMin, yMax)}
            className="learn-viz-line-path"
            strokeDasharray={SERIES_DASHES[i % SERIES_DASHES.length]}
            style={{ stroke: SERIES_COLORS[(s.color ?? i) % SERIES_COLORS.length] }}
          />
        ))}
        {arrows.length > 0 && (
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="learn-viz-line-arrowhead" />
            </marker>
          </defs>
        )}
        {arrows.map((a, i) => (
          <g key={`arrow-${i}`}>
            <line
              x1={px(a.from[0])}
              y1={py(a.from[1])}
              x2={px(a.to[0])}
              y2={py(a.to[1])}
              className="learn-viz-line-arrow"
              strokeDasharray={a.dashed ? '4 3' : undefined}
              markerEnd={`url(#${markerId})`}
            />
            {a.label && (
              <text x={arrowLabel(a).x} y={arrowLabel(a).y} textAnchor={arrowLabel(a).anchor} className="learn-viz-line-label">
                {a.label}
              </text>
            )}
          </g>
        ))}
        {points.map((p, i) => (
          <g key={`point-${i}`}>
            <circle cx={px(p.x)} cy={py(p.y)} r={3.5} className="learn-viz-line-point" />
            {p.label && (
              <text x={pointLabels[i]?.x} y={pointLabels[i]?.y} className="learn-viz-line-label">
                {p.label}
              </text>
            )}
          </g>
        ))}
        {axes?.x && (
          <>
            <text x={px(xData[0])} y={HEIGHT - PAD + 12} textAnchor="middle" className="learn-viz-line-tick">{tick(xData[0])}</text>
            <text x={px(xData[1])} y={HEIGHT - PAD + 12} textAnchor="middle" className="learn-viz-line-tick">{tick(xData[1])}</text>
            <text x={WIDTH / 2} y={HEIGHT - 4} textAnchor="middle" className="learn-viz-line-axis-name">{axes.x}</text>
          </>
        )}
        {axes?.y && (
          <>
            <text x={PAD - 3} y={py(yData[1]) + 3} textAnchor="end" className="learn-viz-line-tick">{tick(yData[1])}</text>
            <text x={PAD - 3} y={py(yData[0]) + 3} textAnchor="end" className="learn-viz-line-tick">{tick(yData[0])}</text>
            <text x={PAD + 4} y={PAD - 8} className="learn-viz-line-axis-name">{axes.y}</text>
          </>
        )}
      </svg>

      {new Set(series.map((s) => s.label)).size + bars.length > 1 && (
        <div className="learn-viz-line-legend">
          {series.map((s, i) =>
            series.findIndex((other) => other.label === s.label) !== i ? null : (
              <span key={s.label + i}>
                <svg className="learn-viz-line-legend-dash" viewBox="0 0 18 4" aria-hidden="true">
                  <line x1="0" y1="2" x2="18" y2="2" strokeDasharray={SERIES_DASHES[i % SERIES_DASHES.length]} style={{ stroke: SERIES_COLORS[(s.color ?? i) % SERIES_COLORS.length] }} />
                </svg>
                {s.label}
              </span>
            ),
          )}
          {bars.map((b, g) => (
            <span key={`bars-${b.label}-${g}`}>
              <span className="learn-viz-line-legend-swatch" style={{ background: SERIES_COLORS[(g + series.length) % SERIES_COLORS.length] }} />
              {b.label}
            </span>
          ))}
        </div>
      )}

      <figcaption className="learn-viz-visually-hidden">
        {lineVizSummary({ fn, seriesLabels: series.map((item) => item.label), barLabels: bars.map((bar) => bar.label), xRange: xData, yRange: yData, points, arrows, axes })}
      </figcaption>
    </VizFrame>
  )
}
