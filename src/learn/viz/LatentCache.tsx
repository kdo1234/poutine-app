import { useId, useState } from 'react'
import { formatBytes, formatNumber } from '../../domain/appLocale'
import type { LatentCacheParams } from './spec'
import { cacheMemory } from './latentCacheMemory'
import './viz.css'
import { VizRange } from './VizControls'

export interface LatentCacheProps {
  params: LatentCacheParams
}


export function LatentCache({ params }: LatentCacheProps) {
  const maxSeqLen = params.maxSeqLen ?? 64
  const nHead = params.nHead ?? 4
  const headDim = params.headDim ?? 8
  const latentDim = params.latentDim ?? 16
  const [seqLen, setSeqLen] = useState(params.seqLen ?? Math.round(maxSeqLen / 2))

  const mem = cacheMemory(seqLen, nHead, headDim, latentDim)
  const maxMem = cacheMemory(maxSeqLen, nHead, headDim, latentDim)
  const fullPct = maxMem.fullTotalBytes > 0 ? (mem.fullTotalBytes / maxMem.fullTotalBytes) * 100 : 0
  const latentPct = maxMem.fullTotalBytes > 0 ? (mem.latentTotalBytes / maxMem.fullTotalBytes) * 100 : 0

  const seqId = useId()

  return (
    <div className="learn-viz-root learn-viz-latent-cache">
      <div className="learn-viz-controls">
        <VizRange
          id={seqId}
          label="Sequence length"
          valueText={<>{seqLen} tokens</>}
          min={0}
          max={maxSeqLen}
          step={1}
          value={seqLen}
          onChange={setSeqLen}
        />
      </div>

      <p className="learn-viz-caption">Memory to cache per token: full keys+values ({formatBytes(mem.fullBytesPerToken)}) vs. one latent ({formatBytes(mem.latentBytesPerToken)}).</p>

      <div className="learn-viz-dist-bars">
        <div className="learn-viz-dist-row">
          <span className="learn-viz-dist-label">Full KV cache</span>
          <span className="learn-viz-dist-track">
            <span className="learn-viz-dist-fill" style={{ width: `${fullPct}%` }} />
          </span>
          <span className="learn-viz-dist-value">{formatBytes(mem.fullTotalBytes)}</span>
        </div>
        <div className="learn-viz-dist-row">
          <span className="learn-viz-dist-label">Latent cache</span>
          <span className="learn-viz-dist-track">
            <span className="learn-viz-dist-fill" style={{ width: `${latentPct}%`, background: 'var(--success, #166534)' }} />
          </span>
          <span className="learn-viz-dist-value">{formatBytes(mem.latentTotalBytes)}</span>
        </div>
      </div>

      <p className="learn-viz-caption" style={{ marginTop: 8 }}>
        At {seqLen} tokens, the full cache uses {formatBytes(mem.fullTotalBytes)}; the latent cache uses only {formatBytes(mem.latentTotalBytes)} — about{' '}
        {mem.latentTotalBytes > 0 ? formatNumber(mem.fullTotalBytes / mem.latentTotalBytes, 1) : '∞'}× smaller.
      </p>

      <p className="learn-viz-visually-hidden">
        Latent attention memory comparison at sequence length {seqLen}: full KV cache {formatBytes(mem.fullTotalBytes)}, latent cache{' '}
        {formatBytes(mem.latentTotalBytes)}.
      </p>
    </div>
  )
}
