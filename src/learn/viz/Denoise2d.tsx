import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { Denoise2dParams } from './spec'
import { TOY_DATA, TOY_LABELS, diffusionTrajectories, guidedGuess, noiseLevels, optimalDenoiser, type Vec2 } from './multimodalMath'
import './viz.css'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'
import { numAt } from './math'
import { clamp } from '../../domain/clamp'

export interface Denoise2dProps {
  params: Denoise2dParams
}

const VIEW = 260
const RANGE = 4
const CAPTION = 1 // TOY_LABELS: 1 = the bottom row
const SIGMAS = noiseLevels()
const FIELD_N = 7

function toScreen([x, y]: Vec2): { sx: number; sy: number; outside: boolean } {
  const outside = Math.abs(x) > RANGE || Math.abs(y) > RANGE
  return { sx: ((clamp(x, -RANGE, RANGE) + RANGE) / (2 * RANGE)) * VIEW, sy: VIEW - ((clamp(y, -RANGE, RANGE) + RANGE) / (2 * RANGE)) * VIEW, outside }
}

/**
 * diffusion / guidance (PLAN.md §15.4): four 2-D "images" and a cloud of pure-noise samples.
 * Each step jumps to the exact best clean guess and keeps a smaller share of noise; slide Step to
 * watch the cloud collapse onto the data. With guidance, a caption ("bottom row") pulls samples
 * down, harder as the scale grows.
 */
export function Denoise2d({ params }: Denoise2dProps) {
  const guidance = params.guidance ?? false
  const nSamples = params.nSamples ?? 24
  const [step, setStep] = useState(0)
  const [scale, setScale] = useState(guidance ? (params.scale ?? 3) : 0)
  const stepId = useId()
  const scaleId = useId()

  const denoise = useMemo(
    () =>
      guidance
        ? (x: Vec2, sigma: number) => guidedGuess(x, sigma, TOY_DATA, TOY_LABELS, CAPTION, scale)
        : (x: Vec2, sigma: number) => optimalDenoiser(x, sigma, TOY_DATA).guess,
    [guidance, scale],
  )
  const trajectories = useMemo(() => diffusionTrajectories(denoise, nSamples, SIGMAS, 1), [denoise, nSamples])
  const arrowId = `denoise-arrow-${useId().replace(/:/g, '')}`

  const lastStep = SIGMAS.length - 1
  const now = trajectories[step] ?? []
  const bottomShare = (trajectories[lastStep] ?? []).filter((x) => x[1] < 0).length / nSamples
  const sigma = numAt(SIGMAS, step)
  // PLAN.md §21: the learned vector field — from each grid point, a short arrow toward the denoiser's
  // clean guess at this step's noise size (capped so arrows don't cross).
  const fieldArrows = useMemo(() => {
    if (!params.field) return []
    const cell = (2 * RANGE) / FIELD_N
    const cap = cell * 0.42
    const arrows: Array<{ from: Vec2; to: Vec2 }> = []
    for (let i = 0; i < FIELD_N; i++) {
      for (let j = 0; j < FIELD_N; j++) {
        const from: Vec2 = [-RANGE + cell * (i + 0.5), -RANGE + cell * (j + 0.5)]
        const guess = denoise(from, sigma)
        const dx = guess[0] - from[0]
        const dy = guess[1] - from[1]
        const len = Math.hypot(dx, dy)
        if (len < 1e-6) continue
        const k = Math.min(1, cap / len)
        arrows.push({ from, to: [from[0] + dx * k, from[1] + dy * k] })
      }
    }
    return arrows
  }, [params.field, denoise, sigma])

  return (
    <VizFrame className="learn-viz-denoise-2d">
      <div className="learn-viz-controls">
        <VizRange
          id={stepId}
          label="Step"
          valueText={`${step} of ${lastStep}`}
          min={0}
          max={lastStep}
          step={1}
          value={step}
          onChange={setStep}
        />
        {guidance ? (
          <VizRange
            id={scaleId}
            label="Guidance scale"
            valueText={formatNumber(scale, 1)}
            min={0}
            max={6}
            step={0.5}
            value={scale}
            onChange={setScale}
          />
        ) : null}
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${VIEW} ${VIEW}`} role="img" aria-hidden="true">
        <rect x={0} y={0} width={VIEW} height={VIEW} fill="none" stroke="var(--border, #d6c8b6)" />
        {guidance ? <rect x={0} y={VIEW / 2} width={VIEW} height={VIEW / 2} fill="var(--accent, #2f80ed)" opacity={0.06} /> : null}
        {fieldArrows.length > 0 && (
          <defs>
            <marker id={arrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M 0 0 L 10 5 L 0 10 z" className="learn-viz-denoise-field-head" />
            </marker>
          </defs>
        )}
        {fieldArrows.map((a, i) => {
          const p = toScreen(a.from)
          const q = toScreen(a.to)
          return <line key={`field-${i}`} x1={p.sx} y1={p.sy} x2={q.sx} y2={q.sy} className="learn-viz-denoise-field" markerEnd={`url(#${arrowId})`} />
        })}
        {(trajectories[0] ?? []).map((_, i) => {
          const points = trajectories
            .slice(0, step + 1)
            .flatMap((positions) => {
              const position = positions[i]
              return position ? [toScreen(position)] : []
            })
            .map((p) => `${p.sx},${p.sy}`)
            .join(' ')
          return <polyline key={`trail-${i}`} points={points} fill="none" stroke="var(--text-muted, #6f665a)" strokeOpacity={0.25} />
        })}
        {TOY_DATA.map((point, i) => {
          const p = toScreen(point)
          return (
            <circle
              key={`data-${i}`}
              cx={p.sx}
              cy={p.sy}
              r={11}
              fill="none"
              stroke={guidance && TOY_LABELS[i] === CAPTION ? 'var(--accent, #2f80ed)' : 'var(--text, #1f1a14)'}
              strokeWidth={2}
            />
          )
        })}
        {now.map((x, i) => {
          const p = toScreen(x)
          return (
            <circle
              key={`sample-${i}`}
              cx={p.sx}
              cy={p.sy}
              r={p.outside ? 2.5 : 4}
              fill={p.outside ? 'none' : 'var(--danger-text, #b91c1c)'}
              stroke="var(--danger-text, #b91c1c)"
            />
          )
        })}
      </svg>

      <p className="learn-viz-caption">
        {`Noise size σ = ${formatNumber(sigma, 2)}. `}
        {step === 0
          ? 'Pure noise: most samples sit far off the chart (hollow dots at the edge).'
          : step === lastStep
            ? 'No noise left: every sample has landed on one of the four data points (rings).'
            : 'Each step jumps to the best clean guess, then keeps a smaller share of the noise.'}
        {params.field ? ' Grey arrows: where the denoiser pulls a point at this noise size.' : ''}
      </p>
      {guidance ? (
        <p className="learn-viz-caption">
          {'Caption: "bottom row" (the shaded half). '}
          <strong>{`${Math.round(bottomShare * 100)}%`}</strong>
          {` of samples end in the bottom row at scale ${formatNumber(scale, 1)}. Scale 0 ignores the caption; above 1 exaggerates it.`}
        </p>
      ) : null}
      <figcaption className="learn-viz-visually-hidden">{`Denoising ${nSamples} samples in 2D: step ${step} of ${lastStep}, noise level ${formatNumber(sigma, 2)}${guidance ? `, guidance scale ${scale}` : ''}. Arrows show where the denoiser moves each point; at the last step ${Math.round(bottomShare * 100)}% of the samples lie below the middle.`}</figcaption>
    </VizFrame>
  )
}
