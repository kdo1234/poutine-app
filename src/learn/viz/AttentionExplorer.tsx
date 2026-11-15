import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { ResolvedMatrix, ResolveSnapshot } from './resolver'
import { resolveSnapshotMatrix } from './snapshots'
import type { AttentionExplorerParams } from './spec'
import './viz.css'
import { VizSelect } from './VizControls'
import { clamp } from '../../domain/clamp'

export interface AttentionExplorerProps {
  params: AttentionExplorerParams
  /** Resolves `snapshot:attention:<layer>:<head>` (§10.3) from the bundled pack — no kernel needed. */
  resolveSnapshot?: ResolveSnapshot
}

const LAYERS = [0, 1, 2, 3]
const HEADS = [0, 1, 2, 3]
const DEFAULT_TEXT = 'the cat sat on the mat'

export function AttentionExplorer({ params, resolveSnapshot }: AttentionExplorerProps) {
  const [layer, setLayer] = useState(params.layer ?? 0)
  const [head, setHead] = useState(params.head ?? 0)
  const text = params.text ?? DEFAULT_TEXT
  const source = `snapshot:attention:${layer}:${head}`

  // Resolves synchronously from the bundled pack, no kernel needed.
  const snapshotResult = useMemo(() => {
    if (!resolveSnapshot) return null
    return resolveSnapshotMatrix(resolveSnapshot, source)
  }, [resolveSnapshot, source])

  const [queryIndex, setQueryIndex] = useState<number | null>(null)
  const layerId = useId()
  const headId = useId()

  if (!snapshotResult || 'error' in snapshotResult) {
    return (
      <div className="learn-viz-root learn-viz-placeholder-box">
        <span>
          Unable to load {source}
          {snapshotResult ? `: ${snapshotResult.error}` : ''}.
        </span>
      </div>
    )
  }

  const effectiveResolved: ResolvedMatrix = snapshotResult
  const tokens = effectiveResolved.colLabels ?? effectiveResolved.rowLabels ?? Array.from(text)

  const controls = (
    <div className="learn-viz-controls">
      <VizSelect id={layerId} label="Layer" valueText={layer} value={String(layer)} onChange={(next) => setLayer(Number(next))}>
        {LAYERS.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </VizSelect>
      <VizSelect id={headId} label="Head" valueText={head} value={String(head)} onChange={(next) => setHead(Number(next))}>
        {HEADS.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </VizSelect>
    </div>
  )

  const matrix = effectiveResolved.data
  const selected = queryIndex ?? 0
  const selectedRow = matrix[selected] ?? []
  const maxWeight = Math.max(...selectedRow, 1e-9)

  return (
    <div className="learn-viz-root learn-viz-attention">
      {controls}

      <p className="learn-viz-caption">Tap a query token to see what it attends to (causal — only itself and earlier tokens).</p>
      <div className="learn-viz-token-row" role="group" aria-label="Query tokens">
        {tokens.map((t, i) => (
          <button
            key={i}
            type="button"
            className="learn-viz-token-chip learn-viz-attn-token"
            data-selected={selected === i ? 'true' : 'false'}
            aria-label={`Attend from token ${i}: ${t}`}
            onMouseEnter={() => setQueryIndex(i)}
            onFocus={() => setQueryIndex(i)}
            onClick={() => setQueryIndex(i)}
          >
            {t === ' ' ? '·' : t}
          </button>
        ))}
      </div>

      <div className="learn-viz-attn-bars">
        {tokens.map((t, c) => {
          if (c > selected) return null
          const w = selectedRow[c] ?? 0
          return (
            <div key={c} className="learn-viz-dist-row">
              <span className="learn-viz-dist-label">{t === ' ' ? '·' : t}</span>
              <span className="learn-viz-dist-track">
                <span className="learn-viz-dist-fill" style={{ width: `${(w / maxWeight) * 100}%` }} />
              </span>
              <span className="learn-viz-dist-value">{formatNumber(w, 3)}</span>
            </div>
          )
        })}
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 12 }}>
        Full attention pattern, layer {layer} head {head} (causal mask below the diagonal):
      </p>
      <div className="learn-viz-matrix-wrap">
        <table className="learn-viz-matrix-table">
          <thead>
            <tr>
              <td />
              {tokens.map((t, c) => (
                <th key={`col-${c}`} scope="col">
                  {t === ' ' ? '·' : t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map((row, r) => (
              <tr key={`row-${r}`}>
                <th scope="row">{tokens[r] === ' ' ? '·' : (tokens[r] ?? r)}</th>
                {row.map((value, c) => {
                  const masked = c > r
                  const pct = Math.round(clamp(value, 0, 1) * 100)
                  return (
                    <td
                      key={`cell-${r}-${c}`}
                      className="learn-viz-matrix-cell"
                      data-masked={masked ? 'true' : 'false'}
                      style={{
                        background: masked ? undefined : `color-mix(in srgb, var(--accent, #2f80ed) ${pct}%, var(--panel, #fffefa))`,
                      }}
                    >
                      <span className="learn-viz-visually-hidden">{masked ? 'masked' : formatNumber(value, 3)}</span>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="learn-viz-visually-hidden">
        Attention explorer, layer {layer}, head {head}. Query token {selected} ({tokens[selected]}) attends to{' '}
        {selectedRow.slice(0, selected + 1).map((w, c) => `${tokens[c]}: ${formatNumber(w, 3)}`).join(', ')}.
      </p>
    </div>
  )
}
