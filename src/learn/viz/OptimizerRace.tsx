import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react'
import { formatNumber } from '../../domain/appLocale'
import { svgNumber } from './svgNumber'
import type { OptimizerRaceParams } from './spec'
import { runOptimizerRace, type Point2 } from './optimizer'
import './viz.css'
import { VizRange } from './VizControls'
import { clamp } from '../../domain/clamp'

export interface OptimizerRaceProps {
  params: OptimizerRaceParams
}

const WIDTH = 320
const HEIGHT = 240
const PAD = 24
const X_RANGE: [number, number] = [-4, 4]
const Y_RANGE: [number, number] = [-3, 3]
const MAX_STEPS = 30
const PLAY_INTERVAL_MS = 150

function toScreen(p: Point2): { x: number; y: number } {
  const x = PAD + ((p.x - X_RANGE[0]) / (X_RANGE[1] - X_RANGE[0])) * (WIDTH - 2 * PAD)
  const y = HEIGHT - PAD - ((p.y - Y_RANGE[0]) / (Y_RANGE[1] - Y_RANGE[0])) * (HEIGHT - 2 * PAD)
  return { x, y }
}

/** A start point inside the plotted ranges. */
function clampToRanges(p: Point2): Point2 {
  return {
    x: clamp(p.x, X_RANGE[0], X_RANGE[1]),
    y: clamp(p.y, Y_RANGE[0], Y_RANGE[1]),
  }
}

function toData(clientX: number, clientY: number, rect: DOMRect): Point2 {
  const px = ((clientX - rect.left) / rect.width) * WIDTH
  const py = ((clientY - rect.top) / rect.height) * HEIGHT
  const x = X_RANGE[0] + ((px - PAD) / (WIDTH - 2 * PAD)) * (X_RANGE[1] - X_RANGE[0])
  const y = Y_RANGE[0] + ((HEIGHT - PAD - py) / (HEIGHT - 2 * PAD)) * (Y_RANGE[1] - Y_RANGE[0])
  return clampToRanges({ x, y })
}

/** Arrow keys nudge the start point (WCAG 2.5.7: dragging is never the only way); Shift moves further. */
const START_NUDGE = 0.1
const START_NUDGE_FAR = 0.5
const startNudges: Record<string, Point2> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: 1 }, ArrowDown: { x: 0, y: -1 } }

function pathFor(points: Point2[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${svgNumber(toScreen(p).x, 2)},${svgNumber(toScreen(p).y, 2)}`).join(' ')
}

const CONTOUR_LEVELS = [0.3, 1, 2.5, 5]

const OPTIMIZERS = [
  { key: 'sgd', label: 'Plain gradient descent', color: 'var(--danger-text, #b91c1c)' },
  { key: 'momentum', label: 'Momentum', color: 'var(--warning, #b45309)' },
  { key: 'adam', label: 'Adam', color: 'var(--accent, #2f80ed)' },
] as const

export function OptimizerRace({ params }: OptimizerRaceProps) {
  const defaultStart: Point2 = { x: params.start?.[0] ?? -3, y: params.start?.[1] ?? 2 }
  const [start, setStart] = useState<Point2>(defaultStart)
  const [revealSteps, setRevealSteps] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [dragging, setDragging] = useState(false)

  const race = useMemo(() => runOptimizerRace(start, MAX_STEPS), [start])

  useEffect(() => {
    if (!playing) return
    if (revealSteps >= MAX_STEPS) {
      setPlaying(false)
      return
    }
    const id = window.setInterval(() => {
      setRevealSteps((s) => Math.min(MAX_STEPS, s + 1))
    }, PLAY_INTERVAL_MS)
    return () => window.clearInterval(id)
  }, [playing, revealSteps])

  // Every way of moving the start (drag, arrow keys, the x/y sliders) restarts the race from it.
  const moveStart = (next: Point2) => {
    setStart(clampToRanges(next))
    setRevealSteps(0)
    setPlaying(false)
  }
  const startXId = useId()
  const startYId = useId()

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging) return
    moveStart(toData(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()))
  }

  const handleStartKey = (e: KeyboardEvent<SVGCircleElement>) => {
    const nudge = startNudges[e.key]
    if (!nudge) return
    e.preventDefault()
    const by = e.shiftKey ? START_NUDGE_FAR : START_NUDGE
    moveStart({ x: start.x + nudge.x * by, y: start.y + nudge.y * by })
  }

  const startScreen = toScreen(start)

  return (
    <div className="learn-viz-root learn-viz-optimizer-race">
      <p className="learn-viz-caption">Drag the start point (or move it with the arrow keys or the sliders), then Play — plain gradient descent zig-zags across the narrow valley, momentum smooths it out, Adam heads almost straight for the bottom.</p>

      <div className="learn-viz-controls">
        <VizRange id={startXId} label="Start x" valueText={formatNumber(start.x, 1)} min={X_RANGE[0]} max={X_RANGE[1]} step={START_NUDGE} value={start.x} onChange={(x) => moveStart({ ...start, x })} />
        <VizRange id={startYId} label="Start y" valueText={formatNumber(start.y, 1)} min={Y_RANGE[0]} max={Y_RANGE[1]} step={START_NUDGE} value={start.y} onChange={(y) => moveStart({ ...start, y })} />
      </div>

      <svg
        className="learn-viz-line-svg"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="group"
        aria-label="An elongated valley with three optimizers racing to the bottom"
        onPointerMove={handlePointerMove}
        onPointerUp={() => setDragging(false)}
        onPointerLeave={() => setDragging(false)}
      >
        {CONTOUR_LEVELS.map((level, i) => {
          const rx = Math.sqrt(level / 0.2) * ((WIDTH - 2 * PAD) / (X_RANGE[1] - X_RANGE[0]))
          const ry = Math.sqrt(level / 3.0) * ((HEIGHT - 2 * PAD) / (Y_RANGE[1] - Y_RANGE[0]))
          const center = toScreen({ x: 0, y: 0 })
          return <ellipse key={i} cx={center.x} cy={center.y} rx={rx} ry={ry} fill="none" stroke="var(--border, #d6c8b6)" strokeWidth={1} />
        })}

        {OPTIMIZERS.map((opt) => {
          const points = race[opt.key].slice(0, revealSteps + 1)
          const current = points.at(-1)
          if (!current) return null
          const cur = toScreen(current)
          return (
            <g key={opt.key}>
              <path d={pathFor(points)} fill="none" stroke={opt.color} strokeWidth={2} />
              <circle cx={cur.x} cy={cur.y} r={5} fill={opt.color} />
            </g>
          )
        })}

        <circle
          cx={startScreen.x}
          cy={startScreen.y}
          r={8}
          fill="none"
          stroke="var(--text, #1f1a14)"
          strokeWidth={2}
          style={{ cursor: 'grab' }}
          tabIndex={0}
          role="button"
          aria-label={`Start point (${formatNumber(start.x, 1)}, ${formatNumber(start.y, 1)}): arrow keys move it`}
          onKeyDown={handleStartKey}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            setDragging(true)
          }}
        />
      </svg>

      <div className="learn-viz-line-legend">
        {OPTIMIZERS.map((opt) => (
          <span key={opt.key}>
            <span className="learn-viz-line-legend-swatch" style={{ background: opt.color }} />
            {opt.label}
          </span>
        ))}
      </div>

      <div className="learn-viz-graph-stepper">
        <button
          type="button"
          className="learn-viz-button"
          aria-label={playing ? 'Pause the optimizer race' : 'Play the optimizer race'}
          disabled={revealSteps >= MAX_STEPS && !playing}
          onClick={() => setPlaying((p) => !p)}
        >
          {playing ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Reset the optimizer race"
          disabled={revealSteps === 0 && !playing}
          onClick={() => {
            setPlaying(false)
            setRevealSteps(0)
          }}
        >
          Reset
        </button>
        <span className="learn-viz-caption">
          {revealSteps} / {MAX_STEPS} steps
        </span>
      </div>

      <p className="learn-viz-visually-hidden">
        Optimizer race from start ({formatNumber(start.x, 1)}, {formatNumber(start.y, 1)}), {revealSteps} of {MAX_STEPS} steps shown.{' '}
        {OPTIMIZERS.map((opt) => {
          const p = race[opt.key][revealSteps] ?? race[opt.key].at(-1)
          if (!p) return ''
          return `${opt.label} is now at (${formatNumber(p.x, 2)}, ${formatNumber(p.y, 2)})`
        }).join('; ')}
        .
      </p>
    </div>
  )
}
