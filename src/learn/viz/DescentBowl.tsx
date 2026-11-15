import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import { svgNumber } from './svgNumber'
import type { DescentBowlParams } from './spec'
import { bowlLoss, bowlStep, classifyBowlStep, type BowlStepClass } from './optimizer'
import { linspace } from './math'
import './viz.css'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'
import { clamp } from '../../domain/clamp'

export interface DescentBowlProps {
  params: DescentBowlParams
}

const WIDTH = 320
const HEIGHT = 220
const PAD = 28
const X_RANGE: [number, number] = [-5, 5]
const Y_MAX = bowlLoss(X_RANGE[0])

function toScreenX(x: number): number {
  return PAD + ((x - X_RANGE[0]) / (X_RANGE[1] - X_RANGE[0])) * (WIDTH - 2 * PAD)
}
function toScreenY(y: number): number {
  return HEIGHT - PAD - (y / Y_MAX) * (HEIGHT - 2 * PAD)
}

const CLASS_CAPTION: Record<BowlStepClass, string> = {
  'too-small': 'Too small — the ball crawls toward the bottom.',
  'just-right': 'Just right — the ball settles at the bottom in a step or two.',
  overshoot: 'Too big — the ball overshoots the bottom and rocks back and forth before settling.',
  diverge: 'Way too big — the ball overshoots further every step and never settles.',
}

export function DescentBowl({ params }: DescentBowlProps) {
  const start = params.start ?? -4
  const [x, setX] = useState(start)
  const [stepSize, setStepSize] = useState(params.stepSize ?? 0.1)
  const [steps, setSteps] = useState(0)

  const curve = useMemo(() => linspace(X_RANGE[0], X_RANGE[1], 80).map((cx) => ({ x: cx, y: bowlLoss(cx) })), [])
  const pathD = curve.map((p, i) => `${i === 0 ? 'M' : 'L'}${svgNumber(toScreenX(p.x), 2)},${svgNumber(toScreenY(p.y), 2)}`).join(' ')

  const stepClass = classifyBowlStep(stepSize)
  const stepId = useId()

  const diverged = Math.abs(x) > X_RANGE[1] * 1.5

  return (
    <VizFrame className="learn-viz-descent-bowl">
      <div className="learn-viz-controls">
        <VizRange
          id={stepId}
          label="Step size"
          valueText={formatNumber(stepSize, 2)}
          min={0}
          max={1.2}
          step={0.01}
          value={stepSize}
          onChange={setStepSize}
        />
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-hidden="true">
        <path d={pathD} className="learn-viz-line-path" style={{ stroke: 'var(--accent, #2f80ed)' }} />
        {!diverged && (
          <circle
            cx={toScreenX(clamp(x, X_RANGE[0], X_RANGE[1]))}
            cy={toScreenY(Math.min(bowlLoss(x), Y_MAX))}
            r={6}
            fill="var(--danger-text, #b91c1c)"
          />
        )}
      </svg>

      <div className="learn-viz-graph-stepper">
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Step the ball down the bowl"
          onClick={() => {
            setX((prev) => bowlStep(prev, stepSize))
            setSteps((s) => s + 1)
          }}
        >
          Step
        </button>
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Reset the ball"
          disabled={steps === 0}
          onClick={() => {
            setX(start)
            setSteps(0)
          }}
        >
          Reset
        </button>
        <span className="learn-viz-caption">
          x = {Number.isFinite(x) ? formatNumber(x, 3) : '∞'} after {steps} step{steps === 1 ? '' : 's'}
        </span>
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 8 }}>
        {CLASS_CAPTION[stepClass]}
      </p>

      <figcaption className="learn-viz-visually-hidden">
        Gradient descent on loss(x) = x squared. Step size {formatNumber(stepSize, 2)}, classified as {stepClass}. Ball position x is now{' '}
        {Number.isFinite(x) ? formatNumber(x, 3) : 'diverging'}; {steps} steps taken so far.
      </figcaption>
    </VizFrame>
  )
}
