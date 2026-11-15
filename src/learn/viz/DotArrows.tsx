import { useId, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { DotArrowsParams } from './spec'
import { angleOf2, dot2, magnitude2, vecFromAngle, type Vec2 } from './math'
import './viz.css'
import { VizRange } from './VizControls'
import { clamp } from '../../domain/clamp'

export interface DotArrowsProps {
  params: DotArrowsParams
}

const WIDTH = 280
const HEIGHT = 280
const CENTER = { x: WIDTH / 2, y: HEIGHT / 2 }
const SCALE = 28
const MAX_RADIUS = 5

const ARROW_COLORS = ['var(--accent, #2f80ed)', 'var(--danger-text, #b91c1c)']

function toScreen(v: Vec2): { x: number; y: number } {
  return { x: CENTER.x + v.x * SCALE, y: CENTER.y - v.y * SCALE }
}

function toData(clientX: number, clientY: number, rect: DOMRect): Vec2 {
  const px = ((clientX - rect.left) / rect.width) * WIDTH
  const py = ((clientY - rect.top) / rect.height) * HEIGHT
  return { x: (px - CENTER.x) / SCALE, y: -(py - CENTER.y) / SCALE }
}

function classify(cos: number): { label: string; caption: string } {
  if (cos > 0.3) return { label: 'positive', caption: 'Pointing the same way → big positive.' }
  if (cos < -0.3) return { label: 'negative', caption: 'Pointing opposite ways → negative.' }
  return { label: 'near zero', caption: 'At right angles → zero.' }
}

export function DotArrows({ params }: DotArrowsProps) {
  const [a, setA] = useState<Vec2>(() => ({ x: params.a?.[0] ?? 3, y: params.a?.[1] ?? 1 }))
  const [b, setB] = useState<Vec2>(() => ({ x: params.b?.[0] ?? 1, y: params.b?.[1] ?? 3 }))
  const [dragging, setDragging] = useState<'a' | 'b' | null>(null)

  const dot = dot2(a, b)
  const magA = magnitude2(a)
  const magB = magnitude2(b)
  const cos = magA * magB > 1e-9 ? dot / (magA * magB) : 0
  const { caption } = classify(cos)
  // PLAN.md §21: B's shadow on A's line. Its signed length times A's length is the dot product.
  const shadow = magA > 1e-9 ? dot / magA : 0
  const unitA: Vec2 = magA > 1e-9 ? { x: a.x / magA, y: a.y / magA } : { x: 1, y: 0 }
  const foot = toScreen({ x: unitA.x * shadow, y: unitA.y * shadow })
  const lineStart = toScreen({ x: -unitA.x * 2 * MAX_RADIUS, y: -unitA.y * 2 * MAX_RADIUS })
  const lineEnd = toScreen({ x: unitA.x * 2 * MAX_RADIUS, y: unitA.y * 2 * MAX_RADIUS })

  const angleAId = useId()
  const lengthAId = useId()
  const angleBId = useId()
  const lengthBId = useId()

  const updateFromAngleLength = (which: 'a' | 'b', angleDeg: number, length: number) => {
    const v = vecFromAngle((angleDeg * Math.PI) / 180, length)
    if (which === 'a') setA(v)
    else setB(v)
  }

  const angleADeg = (angleOf2(a) * 180) / Math.PI
  const angleBDeg = (angleOf2(b) * 180) / Math.PI

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging) return
    const rect = e.currentTarget.getBoundingClientRect()
    const v = toData(e.clientX, e.clientY, rect)
    const clamped: Vec2 = {
      x: clamp(v.x, -MAX_RADIUS, MAX_RADIUS),
      y: clamp(v.y, -MAX_RADIUS, MAX_RADIUS),
    }
    if (dragging === 'a') setA(clamped)
    else setB(clamped)
  }

  return (
    <div className="learn-viz-root learn-viz-dot-arrows">
      <div className="learn-viz-controls">
        <VizRange
          id={angleAId}
          label="Arrow A angle"
          valueText={<>{formatNumber(angleADeg, 0)}°</>}
          min={-180}
          max={180}
          step={1}
          value={angleADeg}
          onChange={(next) => updateFromAngleLength('a', next, magnitude2(a) || 1)}
        />
        <VizRange
          id={lengthAId}
          label="Arrow A length"
          valueText={formatNumber(magA, 1)}
          min={0.2}
          max={MAX_RADIUS}
          step={0.1}
          value={magA}
          onChange={(next) => updateFromAngleLength('a', angleADeg, next)}
        />
        <VizRange
          id={angleBId}
          label="Arrow B angle"
          valueText={<>{formatNumber(angleBDeg, 0)}°</>}
          min={-180}
          max={180}
          step={1}
          value={angleBDeg}
          onChange={(next) => updateFromAngleLength('b', next, magnitude2(b) || 1)}
        />
        <VizRange
          id={lengthBId}
          label="Arrow B length"
          valueText={formatNumber(magB, 1)}
          min={0.2}
          max={MAX_RADIUS}
          step={0.1}
          value={magB}
          onChange={(next) => updateFromAngleLength('b', angleBDeg, next)}
        />
      </div>

      <svg
        className="learn-viz-line-svg"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="Two draggable arrows from the origin"
        onPointerMove={handlePointerMove}
        onPointerUp={() => setDragging(null)}
        onPointerLeave={() => setDragging(null)}
      >
        <line x1={0} y1={CENTER.y} x2={WIDTH} y2={CENTER.y} className="learn-viz-line-grid" />
        <line x1={CENTER.x} y1={0} x2={CENTER.x} y2={HEIGHT} className="learn-viz-line-grid" />
        {params.showProjection && (
          <g className="learn-viz-dot-projection">
            <line x1={lineStart.x} y1={lineStart.y} x2={lineEnd.x} y2={lineEnd.y} className="learn-viz-dot-a-line" />
            <line x1={toScreen(b).x} y1={toScreen(b).y} x2={foot.x} y2={foot.y} className="learn-viz-dot-drop" />
            <line
              x1={CENTER.x}
              y1={CENTER.y}
              x2={foot.x}
              y2={foot.y}
              className="learn-viz-dot-shadow"
              data-negative={shadow < 0 ? 'true' : 'false'}
            />
          </g>
        )}
        {[a, b].map((v, i) => {
          const tip = toScreen(v)
          return (
            <g key={i}>
              <line x1={CENTER.x} y1={CENTER.y} x2={tip.x} y2={tip.y} stroke={ARROW_COLORS[i]} strokeWidth={3} />
              <circle
                cx={tip.x}
                cy={tip.y}
                r={9}
                fill={ARROW_COLORS[i]}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  setDragging(i === 0 ? 'a' : 'b')
                }}
              />
            </g>
          )
        })}
      </svg>

      <p className="learn-viz-caption">
        A = ({formatNumber(a.x, 1)}, {formatNumber(a.y, 1)}), length {formatNumber(magA, 2)}. B = ({formatNumber(b.x, 1)}, {formatNumber(b.y, 1)}), length {formatNumber(magB, 2)}.
      </p>
      <p className="learn-viz-caption">
        Dot product A·B = <strong>{formatNumber(dot, 2)}</strong>. {caption}
      </p>
      {params.showProjection && (
        <p className="learn-viz-caption">
          B&apos;s shadow on A&apos;s line: {formatNumber(shadow, 2)}{shadow < 0 ? ' (pointing backwards)' : ''}. Shadow × A&apos;s length = {formatNumber(shadow, 2)} × {formatNumber(magA, 2)} = {formatNumber((shadow * magA), 2)}.
        </p>
      )}

      <p className="learn-viz-visually-hidden">
        Dot product demo. Arrow A at angle {formatNumber(angleADeg, 0)} degrees, length {formatNumber(magA, 2)}. Arrow B at angle {formatNumber(angleBDeg, 0)} degrees,
        length {formatNumber(magB, 2)}. Dot product {formatNumber(dot, 2)}. {caption}
      </p>
    </div>
  )
}
