import { useId, useMemo, useState } from 'react'
import type { LogitLensParams } from './spec'
import type { ResolveSnapshot } from './resolver'
import { isLogitLensSnapshot } from './snapshots'
import './viz.css'
import { VizRange } from './VizControls'

export interface LogitLensProps {
  params: LogitLensParams
  /** Resolves `snapshot:logit-lens` (§10.3) — the only source of data for this component. */
  resolveSnapshot?: ResolveSnapshot
}

function pct(p: number): string {
  return `${Math.round(p * 100)}%`
}

export function LogitLens({ resolveSnapshot }: LogitLensProps) {
  const snapshot = useMemo(() => {
    if (!resolveSnapshot) return undefined
    const raw = resolveSnapshot('logit-lens')
    return isLogitLensSnapshot(raw) ? raw : undefined
  }, [resolveSnapshot])

  const [position, setPosition] = useState(0)
  const posId = useId()

  if (!snapshot) {
    return (
      <div className="learn-viz-root learn-viz-placeholder-box">
        <span>Logit lens needs the bundled logit-lens snapshot.</span>
      </div>
    )
  }

  const { tokens, layers } = snapshot
  const clampedPosition = Math.min(position, Math.max(tokens.length - 1, 0))
  const guessesAtPosition = layers.map((layer) => layer.top[clampedPosition]?.[0])

  return (
    <div className="learn-viz-root learn-viz-logit-lens">
      <div className="learn-viz-controls">
        <VizRange
          id={posId}
          label="Position"
          valueText={tokens[clampedPosition]}
          min={0}
          max={Math.max(tokens.length - 1, 0)}
          step={1}
          value={clampedPosition}
          onChange={setPosition}
        />
      </div>

      <p className="learn-viz-caption">Each layer's best guess for what comes after &quot;{tokens[clampedPosition]}&quot;, sharpening as it goes deeper:</p>

      <div className="learn-viz-matrix-wrap">
        <table className="learn-viz-matrix-table">
          <thead>
            <tr>
              <td />
              {layers.map((_, l) => (
                <th key={l} scope="col">
                  layer {l}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">pos {clampedPosition}</th>
              {guessesAtPosition.map((guess, l) => {
                const p = guess?.p ?? 0
                const bg = `color-mix(in srgb, var(--accent, #2f80ed) ${Math.round(p * 100)}%, var(--panel, #fffefa))`
                return (
                  <td key={l} className="learn-viz-matrix-cell" style={{ width: 64, background: bg }}>
                    <span style={{ fontSize: 11 }}>
                      {guess?.token ?? '—'}
                      <br />
                      {guess ? pct(guess.p) : ''}
                    </span>
                  </td>
                )
              })}
            </tr>
          </tbody>
        </table>
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 8 }}>
        The guess sharpens from &quot;{guessesAtPosition[0]?.token}&quot; ({pct(guessesAtPosition[0]?.p ?? 0)}) at layer 0 to &quot;
        {guessesAtPosition[guessesAtPosition.length - 1]?.token}&quot; ({pct(guessesAtPosition[guessesAtPosition.length - 1]?.p ?? 0)}) at the final
        layer.
      </p>

      <p className="learn-viz-visually-hidden">
        Logit lens at position {clampedPosition} (token &quot;{tokens[clampedPosition]}&quot;):{' '}
        {guessesAtPosition.map((g, l) => `layer ${l}: ${g?.token} at ${pct(g?.p ?? 0)}`).join(', ')}.
      </p>
    </div>
  )
}
