import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { MoeRouterParams } from './spec'
import { balanceStep, routeTokens } from './moeRouterMath'
import './viz.css'
import { VizSelect } from './VizControls'

export interface MoeRouterProps {
  params: MoeRouterParams
}

const TOP_K_OPTIONS = [1, 2, 3]

export function MoeRouter({ params }: MoeRouterProps) {
  const nTokens = params.nTokens ?? 6
  const nExperts = params.nExperts ?? 8
  const [topK, setTopK] = useState(params.topK ?? 2)
  const [bias, setBias] = useState<number[]>(() => Array.from({ length: nExperts }, () => 0))
  const [tokenIndex, setTokenIndex] = useState(0)

  const { scores, chosen, loads } = useMemo(() => routeTokens(nTokens, nExperts, topK, bias), [nTokens, nExperts, topK, bias])

  const maxLoad = Math.max(...loads, 1)
  const avgLoad = (nTokens * topK) / nExperts
  const overloadedExpert = loads.indexOf(maxLoad)
  const isOverloaded = maxLoad > avgLoad

  const topKId = useId()
  const tokenScores = scores[tokenIndex] ?? []
  const tokenChosen = new Set(chosen[tokenIndex] ?? [])
  const maxScore = Math.max(...tokenScores, 1e-9)

  return (
    <div className="learn-viz-root learn-viz-moe-router">
      <div className="learn-viz-controls">
        <VizSelect
          id={topKId}
          label="Top-k experts per token"
          valueText={topK}
          value={String(topK)}
          onChange={(next) => {
            setTopK(Number(next))
            setBias(new Array(nExperts).fill(0))
          }}
        >
          {TOP_K_OPTIONS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </VizSelect>
      </div>

      <p className="learn-viz-caption">Tap a token to see its router scores and which experts it goes to.</p>
      <div className="learn-viz-token-row" role="group" aria-label="Tokens">
        {Array.from({ length: nTokens }, (_, t) => (
          <button
            key={t}
            type="button"
            className="learn-viz-token-chip learn-viz-attn-token"
            data-selected={tokenIndex === t ? 'true' : 'false'}
            aria-label={`Token ${t}`}
            onClick={() => setTokenIndex(t)}
          >
            tok{t}
          </button>
        ))}
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 8 }}>
        Router scores for token {tokenIndex} (top {topK} highlighted):
      </p>
      <div className="learn-viz-dist-bars">
        {tokenScores.map((s, e) => (
          <div key={e} className="learn-viz-dist-row" data-highlight={tokenChosen.has(e) ? 'true' : 'false'}>
            <span className="learn-viz-dist-label">expert {e}</span>
            <span className="learn-viz-dist-track">
              <span className="learn-viz-dist-fill" style={{ width: `${(s / maxScore) * 100}%` }} />
            </span>
            <span className="learn-viz-dist-value">{formatNumber(s, 3)}</span>
          </div>
        ))}
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 12 }}>
        Load per expert, across all {nTokens} tokens:
      </p>
      <div className="learn-viz-dist-bars">
        {loads.map((load, e) => (
          <div key={e} className="learn-viz-dist-row" data-highlight={e === overloadedExpert && isOverloaded ? 'true' : 'false'}>
            <span className="learn-viz-dist-label">expert {e}</span>
            <span className="learn-viz-dist-track">
              <span className="learn-viz-dist-fill" style={{ width: `${(load / maxLoad) * 100}%` }} />
            </span>
            <span className="learn-viz-dist-value">{load}</span>
          </div>
        ))}
      </div>

      <div className="learn-viz-graph-stepper">
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Balance load across experts"
          disabled={!isOverloaded}
          onClick={() => setBias((b) => balanceStep(loads, b))}
        >
          Balance
        </button>
        <span className="learn-viz-caption">
          {isOverloaded
            ? `Expert ${overloadedExpert} is overloaded (${maxLoad} tokens, average is ${formatNumber(avgLoad, 1)}).`
            : 'Load is roughly balanced.'}
        </span>
      </div>

      <p className="learn-viz-visually-hidden">
        Mixture-of-experts router: {nTokens} tokens, {nExperts} experts, top-{topK} routing. Loads: {loads.join(', ')}. Most loaded expert:{' '}
        {overloadedExpert} with {maxLoad} tokens.
      </p>
    </div>
  )
}
