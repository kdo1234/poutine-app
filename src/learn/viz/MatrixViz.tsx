import { useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { MatrixVizParams } from './spec'
import type { ResolvedMatrix, ResolveSnapshot } from './resolver'
import { resolveSnapshotMatrix } from './snapshots'
import './viz.css'

export interface MatrixVizProps {
  params: MatrixVizParams
  /** Resolves a `source: "snapshot:<id>[:<selector>]"` id (§10.3) — bundled with the pack, no kernel needed. */
  resolveSnapshot?: ResolveSnapshot
}

function colorFor(value: number, min: number, max: number, diverging: boolean): string {
  if (diverging) {
    const maxAbs = Math.max(Math.abs(min), Math.abs(max), 1e-9)
    const pct = Math.round((Math.min(Math.abs(value), maxAbs) / maxAbs) * 100)
    return value >= 0
      ? `color-mix(in srgb, var(--accent, #2f80ed) ${pct}%, var(--panel, #fffefa))`
      : `color-mix(in srgb, var(--danger, #b91c1c) ${pct}%, var(--panel, #fffefa))`
  }
  const range = max - min || 1
  const pct = Math.round(((value - min) / range) * 100)
  return `color-mix(in srgb, var(--accent, #2f80ed) ${pct}%, var(--panel, #fffefa))`
}

export function MatrixViz({ params, resolveSnapshot }: MatrixVizProps) {
  const { source, mask, diverging = false, caption, hidden = [], showValues = false } = params
  const hiddenCells = new Set(hidden.map(([r, c]) => `${r},${c}`))
  const isSnapshotSource = source?.startsWith('snapshot:') ?? false

  // Snapshot sources (v8) resolve synchronously from the bundled pack — no loading state needed.
  const snapshotResult = useMemo(() => {
    if (!isSnapshotSource || !source) return null
    if (!resolveSnapshot) return { error: 'no snapshot resolver configured' as const }
    return resolveSnapshotMatrix(resolveSnapshot, source)
  }, [isSnapshotSource, source, resolveSnapshot])

  const [selected, setSelected] = useState<{ row: number; col: number; value: number } | null>(null)

  const effectiveResolved: ResolvedMatrix | null = params.data
    ? { data: params.data }
    : snapshotResult && 'data' in snapshotResult ? snapshotResult : null

  const rowLabels = params.rowLabels ?? effectiveResolved?.rowLabels
  const colLabels = params.colLabels ?? effectiveResolved?.colLabels

  if (isSnapshotSource && !params.data) {
    if (snapshotResult && 'error' in snapshotResult) {
      return (
        <div className="learn-viz-root learn-viz-matrix learn-viz-placeholder-box">
          <span>Unable to load {source}: {snapshotResult.error}</span>
        </div>
      )
    }
  }

  if (!effectiveResolved) {
    return (
      <div className="learn-viz-root learn-viz-matrix">
        <p>No matrix data.</p>
      </div>
    )
  }

  const matrix = effectiveResolved.data
  const values = matrix.flat()
  const min = Math.min(...values, 0)
  const max = Math.max(...values, 0)

  return (
    <div className="learn-viz-root learn-viz-matrix">
      {caption && <p className="learn-viz-caption">{caption}</p>}
      <div className="learn-viz-matrix-wrap">
        <table className="learn-viz-matrix-table">
          <thead>
            <tr>
              <td />
              {colLabels?.map((label, c) => (
                <th key={`col-${c}`} scope="col">
                  {label}
                </th>
              )) ??
                matrix[0]?.map((_, c) => (
                  <th key={`col-${c}`} scope="col">
                    {c}
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map((row, r) => (
              <tr key={`row-${r}`}>
                <th scope="row">{rowLabels?.[r] ?? r}</th>
                {row.map((value, c) => {
                  const masked = mask === 'causal' && c > r
                  const isHidden = hiddenCells.has(`${r},${c}`)
                  return (
                    <td key={`cell-${r}-${c}`} className="learn-viz-matrix-cell" data-masked={masked ? 'true' : 'false'} data-hidden={isHidden ? 'true' : undefined}>
                      <button
                        type="button"
                        disabled={masked}
                        aria-label={
                          masked
                            ? `row ${r}, column ${c}, masked`
                            : `row ${r}, column ${c}${isHidden ? ', hidden' : ''}, value ${formatNumber(value, 3)}`
                        }
                        style={{
                          width: '100%',
                          height: '100%',
                          border: 'none',
                          background: masked ? undefined : colorFor(value, min, max, diverging),
                          cursor: masked ? 'default' : 'pointer',
                        }}
                        onClick={() => !masked && setSelected({ row: r, col: c, value })}
                        onFocus={() => !masked && setSelected({ row: r, col: c, value })}
                      >
                        {showValues && !masked ? (
                          <span className="learn-viz-matrix-value">{formatNumber(value, { max: 2 })}</span>
                        ) : (
                          <span className="learn-viz-visually-hidden">{masked ? 'masked' : formatNumber(value, 3)}</span>
                        )}
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="learn-viz-matrix-readout" aria-live="polite">
        {selected ? `row ${selected.row}, column ${selected.col}: ${formatNumber(selected.value, 4)}` : 'Hover or select a cell to read its value.'}
      </p>
    </div>
  )
}
