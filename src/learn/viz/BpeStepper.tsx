import { useMemo, useState } from 'react'
import { runBpe, runBpeChunked, type BpeStep } from './bpe'
import type { BpeStepperParams } from './spec'
import './viz.css'

export interface BpeStepperProps {
  params: BpeStepperParams
}

/** A space shows as "·" so " cat" reads as "·cat". */
const showSpaces = (token: string) => token.replace(/ /g, '·')

function TokenRow({ tokens }: { tokens: string[] }) {
  return (
    <div className="learn-viz-token-row">
      {tokens.map((t, i) => (
        <span key={i} className="learn-viz-token-chip">
          {showSpaces(t)}
        </span>
      ))}
    </div>
  )
}

/** Chunked mode: each GPT-2 chunk boxed on its own, so a merge visibly stays inside one. */
function ChunkRow({ chunks }: { chunks: string[][] }) {
  return (
    <div className="learn-viz-token-row learn-viz-bpe-chunks">
      {chunks.map((chunk, c) => (
        <span key={c} className="learn-viz-bpe-chunk" aria-label={`chunk ${c + 1}`}>
          {chunk.map((t, i) => (
            <span key={i} className="learn-viz-token-chip">
              {showSpaces(t)}
            </span>
          ))}
        </span>
      ))}
    </div>
  )
}

export function BpeStepper({ params }: BpeStepperProps) {
  const text = params.text ?? ''
  const chunked = params.chunks === true
  const steps: BpeStep[] = useMemo(
    () => (chunked ? runBpeChunked(text, params.merges ?? Infinity) : runBpe(text, params.merges ?? Infinity)),
    [text, params.merges, chunked],
  )
  const [stepIndex, setStepIndex] = useState(0)
  const clampedIndex = Math.min(stepIndex, steps.length - 1)
  const current = steps[clampedIndex]
  const nextMerge = steps[clampedIndex + 1]?.merge
  const canGoNext = clampedIndex < steps.length - 1
  const canGoPrev = clampedIndex > 0
  if (!current) return null

  return (
    <div className="learn-viz-root learn-viz-bpe">
      <p className="learn-viz-caption">
        Byte-pair encoding of &quot;{text}&quot; — {current.tokens.length} token{current.tokens.length === 1 ? '' : 's'} after{' '}
        {clampedIndex} merge{clampedIndex === 1 ? '' : 's'}.
      </p>

      {'chunks' in current ? <ChunkRow chunks={(current as BpeStep & { chunks: string[][] }).chunks} /> : <TokenRow tokens={current.tokens} />}

      <div className="learn-viz-graph-stepper">
        <button type="button" className="learn-viz-button" aria-label="Previous merge" disabled={!canGoPrev} onClick={() => setStepIndex((s) => Math.max(0, s - 1))}>
          Previous
        </button>
        <button type="button" className="learn-viz-button" aria-label="Next merge" disabled={!canGoNext} onClick={() => setStepIndex((s) => Math.min(steps.length - 1, s + 1))}>
          Next merge
        </button>
        <button type="button" className="learn-viz-button" aria-label="Reset stepper" disabled={clampedIndex === 0} onClick={() => setStepIndex(0)}>
          Reset
        </button>
        <span className="learn-viz-caption">
          {clampedIndex} / {steps.length - 1} merges
        </span>
      </div>

      <table className="learn-viz-matrix-table learn-viz-bpe-pairs">
        <caption className="learn-viz-caption" style={{ textAlign: 'start' }}>
          Pair counts{nextMerge ? ' (most frequent pair highlighted — this is the next merge)' : ' (no pair repeats — nothing left to merge)'}
        </caption>
        <thead>
          <tr>
            <th scope="col">pair</th>
            <th scope="col">count</th>
          </tr>
        </thead>
        <tbody>
          {current.pairCounts.slice(0, 8).map((pc, i) => {
            const isTop = i === 0 && !!nextMerge
            return (
              <tr key={`${pc.a}-${pc.b}-${pc.firstIndex}`} data-highlight={isTop ? 'true' : 'false'}>
                <th scope="row" style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 400, textAlign: 'start' }}>
                  &quot;{pc.a}&quot; + &quot;{pc.b}&quot;
                </th>
                <td style={{ textAlign: 'start', fontVariantNumeric: 'tabular-nums' }}>{pc.count}</td>
              </tr>
            )
          })}
          {current.pairCounts.length === 0 && (
            <tr>
              <td colSpan={2}>no adjacent pairs (single token)</td>
            </tr>
          )}
        </tbody>
      </table>

      {steps.length > 1 && (
        <div>
          <p className="learn-viz-caption" style={{ marginBottom: 4 }}>
            Merges applied so far:
          </p>
          <ol className="learn-viz-bpe-merges">
            {steps.slice(1, clampedIndex + 1).map((s, i) => (
              <li key={i}>
                &quot;{s.merge!.a}&quot; + &quot;{s.merge!.b}&quot; → {s.merge!.newToken} (count {s.merge!.count})
              </li>
            ))}
            {clampedIndex === 0 && <li>none yet</li>}
          </ol>
        </div>
      )}

      <p className="learn-viz-visually-hidden">
        BPE stepper for &quot;{text}&quot;. {clampedIndex} of {steps.length - 1} possible merges applied. Current sequence:{' '}
        {current.tokens.join(' ')}.{' '}
        {nextMerge
          ? `Next merge would combine "${nextMerge.a}" and "${nextMerge.b}" into "${nextMerge.newToken}" (count ${nextMerge.count}).`
          : 'No further merges are possible.'}
      </p>
    </div>
  )
}
