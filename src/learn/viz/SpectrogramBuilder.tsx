import { useId, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { SpectrogramBuilderParams } from './spec'
import { spectrogramOf, twoTone } from './multimodalMath'
import './viz.css'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'

export interface SpectrogramBuilderProps {
  params: SpectrogramBuilderParams
}

const FRAME = 16
const N_FRAMES = 4
const W = 320
const H = 80

function heat(value: number, max: number): string {
  const pct = Math.round((value / (max || 1)) * 100)
  return `color-mix(in srgb, var(--accent, #2f80ed) ${pct}%, var(--panel, #fffefa))`
}

/**
 * spectrogram (PLAN.md §15.4): a low note then a high note. Each frame of samples is dotted with
 * cosine and sine waves of 0..8 cycles; the strengths become one row of the picture. Change a
 * note's pitch and watch its bright cell move.
 */
export function SpectrogramBuilder({ params }: SpectrogramBuilderProps) {
  const [k1, setK1] = useState(params.k1 ?? 2)
  const [k2, setK2] = useState(params.k2 ?? 5)
  const k1Id = useId()
  const k2Id = useId()
  const probeId = useId()
  const [probe, setProbe] = useState(params.k1 ?? 2)

  const signal = twoTone(FRAME, N_FRAMES, k1, k2)
  const spec = spectrogramOf(signal, FRAME)
  const max = Math.max(...spec.flat())
  const loudest = spec.map((row) => row.indexOf(Math.max(...row)))

  // PLAN.md §21: frame 1 times a test wave, sample by sample. A match keeps every product positive, so
  // they pile up; any other pitch leaves positives and negatives that cancel.
  const products = signal.slice(0, FRAME).map((v, j) => v * Math.cos((2 * Math.PI * probe * j) / FRAME))
  const rawSum = products.reduce((total, v) => total + v, 0)
  const productSum = Math.abs(rawSum) < 0.05 ? 0 : rawSum // no "−0.0" from rounding
  const wave = signal.map((v, i) => `${(i / (signal.length - 1)) * W},${H / 2 - v * (H / 2 - 6)}`).join(' ')

  return (
    <VizFrame className="learn-viz-spectrogram-builder">
      <div className="learn-viz-controls">
        {([['First note', k1Id, k1, setK1], ['Second note', k2Id, k2, setK2]] as const).map(([label, id, value, set]) => (
          <VizRange
            key={label}
            id={id}
            label={label}
            valueText={`${value} cycles per frame`}
            min={0}
            max={FRAME / 2}
            step={1}
            value={value}
            onChange={set}
          />
        ))}
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
        {Array.from({ length: N_FRAMES - 1 }, (_, i) => (
          <line key={i} x1={((i + 1) * W) / N_FRAMES} y1={0} x2={((i + 1) * W) / N_FRAMES} y2={H} stroke="var(--border, #d6c8b6)" strokeDasharray="3 3" />
        ))}
        <polyline points={wave} fill="none" stroke="var(--accent, #2f80ed)" strokeWidth={1.5} />
      </svg>
      <p className="learn-viz-caption">The sound: 64 air-pressure samples, cut into 4 frames of 16.</p>

      <div className="learn-viz-matrix-wrap">
        <table className="learn-viz-matrix-table">
          <thead>
            <tr>
              <th scope="col">Frame</th>
              {(spec[0] ?? []).map((_, k) => (
                <th key={k} scope="col">{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spec.map((row, f) => (
              <tr key={f}>
                <th scope="row">{f + 1}</th>
                {row.map((value, k) => (
                  <td
                    key={k}
                    className="learn-viz-matrix-cell"
                    data-diagonal={k === loudest[f] && value > 1e-6}
                    style={{ background: heat(value, max) }}
                    title={`frame ${f + 1}, ${k} cycles: ${formatNumber(value, 1)}`}
                  >
                    {Math.round(value)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {params.showProducts ? (
        <div className="learn-viz-spectrogram-products">
          <VizRange
            id={probeId}
            label="Test wave for frame 1"
            valueText={`${probe} cycles`}
            min={0}
            max={FRAME / 2}
            step={1}
            value={probe}
            onChange={setProbe}
          />
          <div className="learn-viz-product-strip" role="img" aria-label={`Frame 1 times a ${probe}-cycle wave: products sum to ${formatNumber(productSum, 1)}`}>
            {products.map((v, j) => (
              <span
                key={j}
                className="learn-viz-product-cell"
                data-sign={v > 1e-9 ? 'plus' : v < -1e-9 ? 'minus' : 'zero'}
                style={{ opacity: 0.25 + 0.75 * Math.min(1, Math.abs(v)) }}
                title={`sample ${j}: ${formatNumber(v, 2)}`}
              >
                {v > 1e-9 ? '+' : v < -1e-9 ? '−' : '0'}
              </span>
            ))}
          </div>
          <p className="learn-viz-caption">
            {'Sample-by-sample products, summed: '}
            <strong>{formatNumber(productSum, 1)}</strong>
            {Math.abs(productSum) > 1 ? ' — the pitch matches, so every product is positive and they pile up.' : ' — no match: the positives and negatives cancel.'}
          </p>
        </div>
      ) : null}

      <p className="learn-viz-caption">
        {'Columns are frequencies (cycles per frame); rows are moments. Loudest per frame: '}
        <strong>{loudest.join(', ')}</strong>
        {'. Each cell is how much that frame matches a cosine plus a sine wave of that many cycles.'}
      </p>
      <figcaption className="learn-viz-visually-hidden">{`Spectrogram of a two-tone sound (${k1} and ${k2} cycles per frame) over ${N_FRAMES} frames; the loudest frequency in each frame: ${loudest.join(', ')}. A ${probe}-cycle probe on frame 1 sums to ${formatNumber(productSum, 1)}.`}</figcaption>
    </VizFrame>
  )
}
