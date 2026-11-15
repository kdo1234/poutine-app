import { useId, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { SpeculativeDraftParams } from './spec'
import { speculativeStep, type SpeculativeStepResult } from './speculative'
import './viz.css'
import { VizRange } from './VizControls'

export interface SpeculativeDraftProps {
  params: SpeculativeDraftParams
}

export function SpeculativeDraft({ params }: SpeculativeDraftProps) {
  const [k, setK] = useState(params.k ?? 4)
  const [acceptanceRate, setAcceptanceRate] = useState(params.acceptanceRate ?? 0.6)
  const [round, setRound] = useState(0)
  const [history, setHistory] = useState<SpeculativeStepResult[]>([])

  const totalSaved = history.reduce((sum, r) => sum + r.passesSaved, 0)
  const last = history[history.length - 1]

  const kId = useId()
  const rateId = useId()

  const reset = () => {
    setRound(0)
    setHistory([])
  }

  return (
    <div className="learn-viz-root learn-viz-speculative-draft">
      <div className="learn-viz-controls">
        <VizRange
          id={kId}
          label="Draft length (k)"
          valueText={k}
          min={1}
          max={8}
          step={1}
          value={k}
          onChange={(next) => {
            setK(next)
            reset()
          }}
        />
        <VizRange
          id={rateId}
          label="Acceptance rate"
          valueText={formatNumber(acceptanceRate, 2)}
          min={0}
          max={1}
          step={0.05}
          value={acceptanceRate}
          onChange={(next) => {
            setAcceptanceRate(next)
            reset()
          }}
        />
      </div>

      <p className="learn-viz-caption">
        A small draft model proposes {k} tokens; the big model checks all of them in one pass and accepts a prefix.
      </p>

      {last ? (
        <div className="learn-viz-token-row" role="group" aria-label="Draft tokens this round">
          {last.accepts.map((accepted, i) => (
            <span key={i} className="learn-viz-token-chip" data-accepted={accepted ? 'true' : 'false'}>
              draft {i + 1} {accepted ? '✓' : '✗'}
            </span>
          ))}
          <span className="learn-viz-token-chip" data-new="true">
            +1 from the big model
          </span>
        </div>
      ) : (
        <p className="learn-viz-caption">Press Step to run a round.</p>
      )}

      <div className="learn-viz-graph-stepper">
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Step one speculative-decoding round"
          onClick={() => {
            const result = speculativeStep(round, k, acceptanceRate)
            setHistory((h) => [...h, result])
            setRound((r) => r + 1)
          }}
        >
          Step
        </button>
        <button type="button" className="learn-viz-button" aria-label="Reset speculative decoding" disabled={round === 0} onClick={reset}>
          Reset
        </button>
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 8 }}>
        {last ? (
          <>
            This round: {last.acceptedCount} of {k} drafted tokens accepted, {last.tokensProduced} tokens produced in 1 big-model pass.
          </>
        ) : (
          'No rounds run yet.'
        )}
      </p>
      <p className="learn-viz-caption">
        Big-model passes saved so far: <strong>{totalSaved}</strong> (compared to one pass per token without a draft model).
      </p>

      <p className="learn-viz-visually-hidden">
        Speculative decoding demo. Draft length {k}, acceptance rate {formatNumber(acceptanceRate, 2)}, {round} round{round === 1 ? '' : 's'} run.{' '}
        {totalSaved} big-model passes saved in total.
      </p>
    </div>
  )
}
