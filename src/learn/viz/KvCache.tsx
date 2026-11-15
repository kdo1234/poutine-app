import { useEffect, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { KvCacheParams } from './spec'
import './viz.css'
import { numAt } from './math'

export interface KvCacheProps {
  params: KvCacheParams
}

const DEFAULT_TOKENS = ['The', 'quick', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog']
const PLAY_INTERVAL_MS = 700

/** Illustrative-only recency-weighted attention pattern (no model attached): most weight on the newest key, decaying toward older ones. */
function illustrativeWeights(count: number): number[] {
  const raw = Array.from({ length: count }, (_, i) => Math.exp(i * 0.5))
  const sum = raw.reduce((a, b) => a + b, 0)
  return raw.map((w) => w / sum)
}

function CacheBlock({ label, rows }: { label: string; rows: number }) {
  return (
    <div className="learn-viz-kv-block">
      <div className="learn-viz-kv-block-label">{label}</div>
      <div className="learn-viz-kv-block-rows">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="learn-viz-kv-row" data-new={i === rows - 1 ? 'true' : 'false'} />
        ))}
      </div>
    </div>
  )
}

export function KvCache({ params }: KvCacheProps) {
  const tokens = params.tokens && params.tokens.length > 0 ? params.tokens : DEFAULT_TOKENS
  const nHead = params.nHead ?? 4
  const headDim = params.headDim ?? 8
  const maxStep = tokens.length

  const [step, setStep] = useState(1)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    if (!playing) return
    if (step >= maxStep) {
      setPlaying(false)
      return
    }
    const id = window.setInterval(() => {
      setStep((s) => {
        if (s >= maxStep) return s
        return s + 1
      })
    }, PLAY_INTERVAL_MS)
    return () => window.clearInterval(id)
  }, [playing, step, maxStep])

  const totalWithoutCache = (step * (step + 1)) / 2
  const totalWithCache = step
  const weights = illustrativeWeights(step)

  return (
    <div className="learn-viz-root learn-viz-kv-cache">
      <p className="learn-viz-caption">
        Generating token by token from &quot;{tokens.slice(0, step).join(' ')}
        {step < maxStep ? '…' : ''}&quot; — step {step} / {maxStep}.
      </p>

      <div className="learn-viz-token-row">
        {tokens.slice(0, step).map((t, i) => (
          <span key={i} className="learn-viz-token-chip" data-new={i === step - 1 ? 'true' : 'false'}>
            {t}
          </span>
        ))}
      </div>

      <div className="learn-viz-graph-stepper">
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Step generation"
          disabled={step >= maxStep}
          onClick={() => setStep((s) => Math.min(maxStep, s + 1))}
        >
          Step
        </button>
        <button
          type="button"
          className="learn-viz-button"
          aria-label={playing ? 'Pause generation' : 'Play generation'}
          disabled={step >= maxStep && !playing}
          onClick={() => setPlaying((p) => !p)}
        >
          {playing ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Reset generation"
          disabled={step === 1 && !playing}
          onClick={() => {
            setPlaying(false)
            setStep(1)
          }}
        >
          Reset
        </button>
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 12 }}>
        Per-layer cache (representative layer — every layer keeps its own): K shape (1, {nHead}, {step}, {headDim}), V shape (1, {nHead}, {step}, {headDim}). New
        query: (1, {nHead}, 1, {headDim}).
      </p>

      <div className="learn-viz-kv-heads">
        {Array.from({ length: nHead }, (_, h) => (
          <div key={h} className="learn-viz-kv-head">
            <div className="learn-viz-caption">head {h}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <CacheBlock label="K" rows={step} />
              <CacheBlock label="V" rows={step} />
            </div>
          </div>
        ))}
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 12 }}>
        New query attends to all {step} cached key{step === 1 ? '' : 's'} (illustrative recency-weighted pattern — no model attached):
      </p>
      <div className="learn-viz-dist-bars">
        {tokens.slice(0, step).map((t, i) => (
          <div key={i} className="learn-viz-dist-row">
            <span className="learn-viz-dist-label">{t}</span>
            <span className="learn-viz-dist-track">
              <span className="learn-viz-dist-fill" style={{ width: `${(numAt(weights, i) / Math.max(...weights)) * 100}%` }} />
            </span>
            <span className="learn-viz-dist-value">{formatNumber(numAt(weights, i), 3)}</span>
          </div>
        ))}
      </div>

      <table className="learn-viz-matrix-table learn-viz-kv-tally" style={{ marginTop: 12 }}>
        <caption className="learn-viz-caption" style={{ textAlign: 'start' }}>
          Rows of K/V computed — without vs. with a cache
        </caption>
        <thead>
          <tr>
            <th scope="col">step</th>
            <th scope="col">without cache (recompute t rows)</th>
            <th scope="col">with cache (compute 1 row)</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: step }, (_, i) => i + 1).map((t) => (
            <tr key={t}>
              <th scope="row">{t}</th>
              <td>{t}</td>
              <td>1</td>
            </tr>
          ))}
          <tr>
            <th scope="row">total</th>
            <td>{totalWithoutCache}</td>
            <td>{totalWithCache}</td>
          </tr>
        </tbody>
      </table>

      <p className="learn-viz-visually-hidden">
        KV cache demo, step {step} of {maxStep}. Cache shape (1, {nHead}, {step}, {headDim}) per layer. Total rows computed so far: {totalWithoutCache}{' '}
        without a cache versus {totalWithCache} with a cache.
      </p>
    </div>
  )
}
