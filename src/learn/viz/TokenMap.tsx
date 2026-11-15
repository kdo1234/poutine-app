import { useId, useMemo, useState } from 'react'
import type { TokenMapParams } from './spec'
import type { ResolveSnapshot } from './resolver'
import { isTokenMapSnapshot } from './snapshots'
import './viz.css'
import { VizSelect } from './VizControls'

export interface TokenMapProps {
  params: TokenMapParams
  /** Resolves `snapshot:token-map` (§10.3) — the only source of data for this component. */
  resolveSnapshot?: ResolveSnapshot
}

const WIDTH = 300
const HEIGHT = 260
const PAD = 16

function normalize(points: { text: string; x: number; y: number }[]): { text: string; x: number; y: number }[] {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = maxX - minX || 1
  const spanY = maxY - minY || 1
  return points.map((p) => ({
    text: p.text,
    x: PAD + ((p.x - minX) / spanX) * (WIDTH - 2 * PAD),
    y: HEIGHT - PAD - ((p.y - minY) / spanY) * (HEIGHT - 2 * PAD),
  }))
}

export function TokenMap({ params, resolveSnapshot }: TokenMapProps) {
  const [trained, setTrained] = useState(params.trained ?? true)
  const [selected, setSelected] = useState<string | null>(null)
  const toggleId = useId()

  const snapshot = useMemo(() => {
    if (!resolveSnapshot) return undefined
    const raw = resolveSnapshot('token-map')
    return isTokenMapSnapshot(raw) ? raw : undefined
  }, [resolveSnapshot])

  if (!snapshot) {
    return (
      <div className="learn-viz-root learn-viz-placeholder-box">
        <span>Token map needs the bundled token-map snapshot.</span>
      </div>
    )
  }

  const points = normalize(trained ? snapshot.trained : snapshot.untrained)

  return (
    <div className="learn-viz-root learn-viz-token-map">
      <div className="learn-viz-controls">
        <VizSelect
          id={toggleId}
          label="Model"
          valueText={trained ? 'trained' : 'untrained'}
          value={trained ? 'trained' : 'untrained'}
          onChange={(next) => setTrained(next === 'trained')}
        >
          <option value="untrained">untrained</option>
          <option value="trained">trained</option>
        </VizSelect>
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Token embedding map">
        {points.map((p, i) => (
          <circle
            key={p.text + i}
            cx={p.x}
            cy={p.y}
            r={selected === p.text ? 6 : 4}
            fill="var(--accent, #2f80ed)"
            stroke={selected === p.text ? 'var(--text, #1f1a14)' : 'none'}
            strokeWidth={2}
            style={{ cursor: 'pointer' }}
            onMouseEnter={() => setSelected(p.text)}
            onFocus={() => setSelected(p.text)}
            onClick={() => setSelected(p.text)}
            tabIndex={0}
            role="button"
            aria-label={`Token: ${p.text}`}
          />
        ))}
      </svg>

      <p className="learn-viz-caption" aria-live="polite">
        {selected ? `"${selected}"` : 'Hover or tap a point to see its token.'}
      </p>
      <p className="learn-viz-caption">
        {trained
          ? 'After training, similar tokens sit together.'
          : 'Before training, token positions are essentially random.'}
      </p>

      <p className="learn-viz-visually-hidden">
        Token embedding map, {trained ? 'trained' : 'untrained'} model, {points.length} tokens shown.{' '}
        {trained ? 'After training, similar tokens sit together.' : 'Before training, positions are essentially random.'}
      </p>
    </div>
  )
}
