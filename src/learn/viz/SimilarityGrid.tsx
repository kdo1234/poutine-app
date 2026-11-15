import { useId, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { SimilarityGridParams } from './spec'
import { clipScores } from './multimodalMath'
import './viz.css'
import { VizRange } from './VizControls'

export interface SimilarityGridProps {
  params: SimilarityGridParams
}

const DEFAULT_IMAGES = ['dog photo', 'cat photo', 'car photo']
const DEFAULT_CAPTIONS = ['"a dog"', '"a cat"', '"a car"']

/** Evenly spread directions for the images; untrained captions point one image over (all wrong pairs). */
function vectors(n: number, progress: number): { images: number[][]; captions: number[][] } {
  const step = (2 * Math.PI) / n
  const images = Array.from({ length: n }, (_, i) => [Math.cos(i * step), Math.sin(i * step)])
  const captions = Array.from({ length: n }, (_, i) => {
    const angle = i * step + (1 - progress) * step * 0.9
    return [Math.cos(angle), Math.sin(angle)]
  })
  return { images, captions }
}

function cellColor(value: number): string {
  const pct = Math.round(Math.min(Math.abs(value), 1) * 100)
  return value >= 0
    ? `color-mix(in srgb, var(--accent, #2f80ed) ${pct}%, var(--panel, #fffefa))`
    : `color-mix(in srgb, var(--danger, #b91c1c) ${pct}%, var(--panel, #fffefa))`
}

/**
 * clip (PLAN.md §15.4): every image scores every caption. Training pulls each true pair (the
 * diagonal) together and pushes the rest apart; temperature sharpens each row's softmax.
 */
export function SimilarityGrid({ params }: SimilarityGridProps) {
  const imageLabels = params.images ?? DEFAULT_IMAGES
  const captionLabels = params.captions ?? DEFAULT_CAPTIONS
  const n = Math.min(imageLabels.length, captionLabels.length)
  const [progress, setProgress] = useState(0)
  const [temperature, setTemperature] = useState(0.5)
  const progressId = useId()
  const tempId = useId()

  const { images, captions } = vectors(n, progress)
  const { sims, rowProbs, loss } = clipScores(images, captions, temperature)
  const correct = rowProbs.filter((row, i) => row.indexOf(Math.max(...row)) === i).length

  return (
    <div className="learn-viz-root learn-viz-similarity-grid">
      <div className="learn-viz-controls">
        <VizRange
          id={progressId}
          label="Training"
          valueText={`${Math.round(progress * 100)}%`}
          min={0}
          max={1}
          step={0.05}
          value={progress}
          onChange={setProgress}
        />
        <VizRange
          id={tempId}
          label="Temperature"
          valueText={formatNumber(temperature, 2)}
          min={0.05}
          max={1}
          step={0.05}
          value={temperature}
          onChange={setTemperature}
        />
      </div>

      <div className="learn-viz-matrix-wrap">
        <table className="learn-viz-matrix-table">
          <thead>
            <tr>
              <th scope="col" />
              {captionLabels.slice(0, n).map((label) => (
                <th key={label} scope="col">{label}</th>
              ))}
              <th scope="col">P(own caption)</th>
            </tr>
          </thead>
          <tbody>
            {sims.map((row, i) => (
              <tr key={imageLabels[i]}>
                <th scope="row">{imageLabels[i]}</th>
                {row.map((value, j) => (
                  <td
                    key={j}
                    className="learn-viz-matrix-cell"
                    data-diagonal={i === j}
                    style={{ background: cellColor(value) }}
                    title={`cosine ${formatNumber(value, 2)}`}
                  >
                    {formatNumber(value, 2)}
                  </td>
                ))}
                <td className="learn-viz-matrix-cell">{formatNumber(rowProbs[i]?.[i] ?? 0, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="learn-viz-caption">
        {'Loss '}
        <strong>{formatNumber(loss, 2)}</strong>
        {` · ${correct} of ${n} images pick their own caption. Each image competes against the other ${n - 1} captions in the batch: free wrong answers.`}
      </p>
      <p className="learn-viz-caption">
        Outlined cells are the true pairs. Slide Training to pull them together; lower Temperature to make each row&apos;s winner take more of the probability.
      </p>
    </div>
  )
}
