import { useMemo, useState } from 'react'
import type { TokensVizParams } from './spec'
import './viz.css'
import { bytesToHex } from '../../domain/bytesToHex'

export interface TokensVizProps {
  params: TokensVizParams
}

function tokensFrom(params: TokensVizParams): string[] {
  if (params.tokens) return params.tokens
  if (params.text) return Array.from(params.text)
  return []
}

function bytesFrom(text: string): number[] {
  return Array.from(new TextEncoder().encode(text))
}

function BytesMode({ text }: { text: string }) {
  const bytes = useMemo(() => bytesFrom(text), [text])
  return (
    <div className="learn-viz-token-row">
      {bytes.map((b, i) => (
        <span key={i} className="learn-viz-token-chip" title={`byte ${i}`}>
          {bytesToHex([b]).toUpperCase()}
        </span>
      ))}
    </div>
  )
}

function BpeMode({ tokens }: { tokens: string[] }) {
  return (
    <div className="learn-viz-token-row">
      {tokens.map((t, i) => (
        <span key={i} className="learn-viz-token-chip" title={`token ${i}`}>
          {t === ' ' ? '·' : t}
        </span>
      ))}
    </div>
  )
}

function BatchMode({ tokens, blockSize, batchSize }: { tokens: string[]; blockSize: number; batchSize: number }) {
  const rows = useMemo(() => {
    const out: { input: string[]; target: string[] }[] = []
    for (let b = 0; b < batchSize; b++) {
      const start = b
      const input = tokens.slice(start, start + blockSize)
      const target = tokens.slice(start + 1, start + blockSize + 1)
      if (input.length === 0) break
      out.push({ input, target })
    }
    return out
  }, [tokens, blockSize, batchSize])

  return (
    <div>
      {rows.map((row, r) => (
        <div key={r}>
          <div className="learn-viz-token-batch-row">
            <span className="learn-viz-token-batch-label">batch {r} — input</span>
            <div className="learn-viz-token-row">
              {row.input.map((t, i) => (
                <span key={i} className="learn-viz-token-chip">
                  {t}
                </span>
              ))}
            </div>
          </div>
          <div className="learn-viz-token-batch-row">
            <span className="learn-viz-token-batch-label">batch {r} — target (shifted +1)</span>
            <div className="learn-viz-token-row">
              {row.target.map((t, i) => (
                <span key={i} className="learn-viz-token-chip">
                  {t}
                </span>
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

function GenerateMode({ tokens }: { tokens: string[] }) {
  const [count, setCount] = useState(Math.min(1, tokens.length))
  return (
    <div>
      <div className="learn-viz-token-row">
        {tokens.slice(0, count).map((t, i) => (
          <span key={i} className="learn-viz-token-chip">
            {t}
          </span>
        ))}
      </div>
      <div className="learn-viz-graph-stepper">
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Generate next token"
          disabled={count >= tokens.length}
          onClick={() => setCount((c) => Math.min(c + 1, tokens.length))}
        >
          Next token
        </button>
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Reset generation"
          disabled={count <= Math.min(1, tokens.length)}
          onClick={() => setCount(Math.min(1, tokens.length))}
        >
          Reset
        </button>
      </div>
    </div>
  )
}

export function TokensViz({ params }: TokensVizProps) {
  const { mode, text = '' } = params
  const tokens = useMemo(() => tokensFrom(params), [params])

  return (
    <div className="learn-viz-root learn-viz-tokens">
      {mode === 'bytes' && <BytesMode text={text || tokens.join('')} />}
      {mode === 'bpe' && <BpeMode tokens={tokens} />}
      {mode === 'batch' && (
        <BatchMode tokens={tokens} blockSize={params.blockSize ?? 4} batchSize={params.batchSize ?? 1} />
      )}
      {mode === 'generate' && <GenerateMode tokens={tokens} />}

      <p className="learn-viz-visually-hidden">
        Tokens visualization, mode {mode}, {tokens.length} tokens.
      </p>
    </div>
  )
}
