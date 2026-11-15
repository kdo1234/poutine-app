import { useId, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { RotatingVectorParams } from './spec'
import { angleBetween2, vecFromAngle } from './math'
import './viz.css'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'

export interface RotatingVectorProps {
  params: RotatingVectorParams
}

const WIDTH = 260
const HEIGHT = 260
const CENTER = { x: WIDTH / 2, y: HEIGHT / 2 }
const RADIUS = 100

function toScreen(v: { x: number; y: number }): { x: number; y: number } {
  return { x: CENTER.x + v.x * RADIUS, y: CENTER.y - v.y * RADIUS }
}

const ARROW_COLORS = ['var(--accent, #2f80ed)', 'var(--danger-text, #b91c1c)']

export function RotatingVector({ params }: RotatingVectorProps) {
  const frequency = params.frequency ?? 0.35
  const offset = params.offset ?? 3
  const maxPosition = params.maxPosition ?? 20
  const [position, setPosition] = useState(0)

  const angleA = position * frequency
  const angleB = (position + offset) * frequency
  const vecA = vecFromAngle(angleA)
  const vecB = vecFromAngle(angleB)
  const angleBetween = angleBetween2(vecA, vecB)
  const angleBetweenDeg = (angleBetween * 180) / Math.PI

  const posId = useId()

  const arrows = [vecA, vecB]

  return (
    <VizFrame className="learn-viz-rotating-vector">
      <div className="learn-viz-controls">
        <VizRange
          id={posId}
          label="Position"
          valueText={position}
          min={0}
          max={maxPosition}
          step={1}
          value={position}
          onChange={setPosition}
        />
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-hidden="true">
        <circle cx={CENTER.x} cy={CENTER.y} r={RADIUS} fill="none" stroke="var(--border, #d6c8b6)" strokeWidth={1} />
        {arrows.map((v, i) => {
          const tip = toScreen(v)
          return (
            <line
              key={i}
              x1={CENTER.x}
              y1={CENTER.y}
              x2={tip.x}
              y2={tip.y}
              stroke={ARROW_COLORS[i]}
              strokeWidth={3}
              markerEnd={`url(#rv-arrowhead-${i})`}
            />
          )
        })}
        <defs>
          {ARROW_COLORS.map((color, i) => (
            <marker key={i} id={`rv-arrowhead-${i}`} markerWidth={8} markerHeight={8} refX={6} refY={4} orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill={color} />
            </marker>
          ))}
        </defs>
      </svg>

      <p className="learn-viz-caption">
        Vector A is at position {position}, vector B is always {offset} positions ahead, at position {position + offset}. Both rotate by{' '}
        {formatNumber(frequency, 2)} radians per position.
      </p>
      <p className="learn-viz-caption">
        Angle between A and B: <strong>{formatNumber(angleBetweenDeg, 1)}°</strong> — this stays the same as you slide, because rotating two vectors by the
        same amount never changes the angle between them. That's what lets attention read relative position from RoPE.
      </p>

      <figcaption className="learn-viz-visually-hidden">
        Rotating vectors: A at position {position} (angle {formatNumber(((angleA * 180) / Math.PI), 1)} degrees), B at position {position + offset} (angle{' '}
        {formatNumber(((angleB * 180) / Math.PI), 1)} degrees). Angle between them: {formatNumber(angleBetweenDeg, 1)} degrees, constant for any position.
      </figcaption>
    </VizFrame>
  )
}
