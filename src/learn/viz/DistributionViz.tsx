import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { DistributionVizParams } from './spec'
import { combineMasks, softmax, topKMask, topPMask } from './math'
import type { ResolveSnapshot } from './resolver'
import { resolveSnapshotDistribution } from './snapshots'
import './viz.css'
import { VizRange } from './VizControls'

export interface DistributionVizProps {
  params: DistributionVizParams
  /** Resolves a `source: "snapshot:next-token:<promptIndex>"` id (§10.3) — bundled with the pack, no kernel needed. */
  resolveSnapshot?: ResolveSnapshot
}

function toLogits(logits: number[] | undefined, probs: number[] | undefined): number[] {
  if (logits) return logits
  // Recover pseudo-logits from probs so temperature can still be applied.
  return (probs ?? []).map((p) => Math.log(Math.max(p, 1e-12)))
}

export function DistributionViz({ params, resolveSnapshot }: DistributionVizProps) {
  const { source, controls = [] } = params

  // Snapshot sources (v8) resolve synchronously from the bundled pack — no loading state needed.
  const snapshotResult = useMemo(() => {
    if (!source) return null
    if (!resolveSnapshot) return { error: 'no snapshot resolver configured' as const }
    return resolveSnapshotDistribution(resolveSnapshot, source)
  }, [source, resolveSnapshot])

  const snapshotError: { error: string } | null =
    source && snapshotResult && 'error' in snapshotResult ? snapshotResult : null

  const labels = source && snapshotResult && 'labels' in snapshotResult ? snapshotResult.labels : (params.labels ?? [])
  const logitsInput =
    source && snapshotResult && 'logits' in snapshotResult ? snapshotResult.logits : params.logits

  // All hooks below must run unconditionally (rules of hooks) — the snapshot-error case is
  // rendered after them, from the placeholder branch near the bottom.
  const baseLogits = useMemo(() => toLogits(logitsInput, params.probs), [logitsInput, params.probs])
  const highlightSet = useMemo(() => {
    const h = params.highlight
    if (h === undefined) return new Set<number>()
    return new Set(Array.isArray(h) ? h : [h])
  }, [params.highlight])

  const showTemperature = controls.includes('temperature')
  const showTopK = controls.includes('topk')
  const showTopP = controls.includes('topp')

  const [temperature, setTemperature] = useState(1)
  const [topK, setTopK] = useState(labels.length)
  const [topP, setTopP] = useState(1)

  const probs = useMemo(
    () => (showTemperature ? softmax(baseLogits, temperature) : softmax(baseLogits, 1)),
    [baseLogits, temperature, showTemperature],
  )

  const kept = useMemo(() => {
    let mask = Array.from({ length: labels.length }, () => true)
    if (showTopK) mask = combineMasks(mask, topKMask(probs, topK))
    if (showTopP) mask = combineMasks(mask, topPMask(probs, topP))
    return mask
  }, [probs, showTopK, showTopP, topK, topP, labels.length])

  const maxProb = Math.max(...probs, 1e-9)
  const tempId = useId()
  const topKId = useId()
  const topPId = useId()

  if (snapshotError) {
    return (
      <div className="learn-viz-root learn-viz-distribution learn-viz-placeholder-box">
        <span>Unable to load {source}: {snapshotError.error}.</span>
      </div>
    )
  }

  return (
    <div className="learn-viz-root learn-viz-distribution">
      {(showTemperature || showTopK || showTopP) && (
        <div className="learn-viz-controls">
          {showTemperature && (
            <VizRange
              id={tempId}
              label="Temperature"
              valueText={formatNumber(temperature, 2)}
              min={0.1}
              max={2}
              step={0.05}
              value={temperature}
              onChange={setTemperature}
            />
          )}
          {showTopK && (
            <VizRange
              id={topKId}
              label="Top-k"
              valueText={topK}
              min={1}
              max={labels.length}
              step={1}
              value={topK}
              onChange={setTopK}
            />
          )}
          {showTopP && (
            <VizRange
              id={topPId}
              label="Top-p"
              valueText={formatNumber(topP, 2)}
              min={0}
              max={1}
              step={0.01}
              value={topP}
              onChange={setTopP}
            />
          )}
        </div>
      )}

      <div className="learn-viz-dist-bars">
        {labels.map((label, i) => {
          const p = probs[i] ?? 0
          const filtered = !kept[i]
          const highlighted = highlightSet.has(i)
          return (
            <div
              key={label + i}
              className="learn-viz-dist-row"
              data-filtered={filtered ? 'true' : 'false'}
              data-highlight={highlighted ? 'true' : 'false'}
            >
              <span className="learn-viz-dist-label">{label}</span>
              <span className="learn-viz-dist-track">
                <span
                  className="learn-viz-dist-fill"
                  style={{ width: `${(p / maxProb) * 100}%` }}
                />
              </span>
              <span className="learn-viz-dist-value">{formatNumber(p, 3)}</span>
            </div>
          )
        })}
      </div>

      <p className="learn-viz-visually-hidden">
        Probability distribution over {labels.join(', ')}.{' '}
        {labels
          .map((label, i) => `${label}: ${formatNumber((probs[i] ?? 0), 3)}${kept[i] ? '' : ' (filtered out)'}`)
          .join('; ')}
      </p>
    </div>
  )
}
