import { useId, useMemo, useState } from 'react'
import type { PatchGridParams } from './spec'
import { divisors, patchCounts } from './multimodalMath'
import './viz.css'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'

export interface PatchGridProps {
  params: PatchGridParams
}

const VIEW = 240

type Rgb = [number, number, number]

/** A tiny scene, drawn from code so no image ships: sky, a sun, grass. Channels 0..1. */
function scenePixel(row: number, col: number, size: number): Rgb {
  const y = (row + 0.5) / size
  const x = (col + 0.5) / size
  if (y > 0.68) return [0.3, 0.62 - 0.15 * (y - 0.68), 0.28]
  if (Math.hypot(x - 0.72, y - 0.3) < 0.17) return [0.98, 0.8, 0.25]
  return [0.45 + 0.3 * y, 0.68 + 0.2 * y, 0.95]
}

function css([r, g, b]: Rgb): string {
  return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`
}

/**
 * image-patches (PLAN.md §15.4): cut a small picture into P × P squares and read them as a row of
 * tokens. The patch-size slider shows the trade: small patches mean many tokens of few numbers.
 */
export function PatchGrid({ params }: PatchGridProps) {
  const size = params.size ?? 8
  const sizes = divisors(size).filter((d) => d < size)
  const [patch, setPatch] = useState(params.patch && size % params.patch === 0 ? params.patch : sizes[Math.min(1, sizes.length - 1)] ?? 1)
  const [selected, setSelected] = useState(0)
  const sliderId = useId()

  const perSide = size / patch
  const { tokens, numbersPerToken } = patchCounts(size, size, patch)
  const cell = VIEW / size
  const selectedIndex = Math.min(selected, tokens - 1)
  const selRow = Math.floor(selectedIndex / perSide)
  const selCol = selectedIndex % perSide

  const pixels = useMemo(
    () => Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => scenePixel(r, c, size))),
    [size],
  )
  const patchColors = useMemo(
    () =>
      Array.from({ length: tokens }, (_, i) => {
        const r0 = Math.floor(i / perSide) * patch
        const c0 = (i % perSide) * patch
        const sum: Rgb = [0, 0, 0]
        for (let r = r0; r < r0 + patch; r++)
          for (let c = c0; c < c0 + patch; c++) pixels[r]?.[c]?.forEach((v, ch) => (sum[ch] = (sum[ch] ?? 0) + v / (patch * patch)))
        return sum
      }),
    [pixels, tokens, perSide, patch],
  )

  return (
    <VizFrame className="learn-viz-patch-grid">
      <div className="learn-viz-controls">
        <VizRange
          id={sliderId}
          label="Patch size"
          valueText={`${patch} × ${patch}`}
          min={0}
          max={sizes.length - 1}
          step={1}
          value={sizes.indexOf(patch)}
          onChange={(next) => {
            setPatch(sizes[next] ?? patch)
            setSelected(0)
          }}
        />
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${VIEW} ${VIEW}`} role="img" aria-hidden="true">
        {pixels.map((row, r) => row.map((rgb, c) => <rect key={`${r}-${c}`} x={c * cell} y={r * cell} width={cell} height={cell} fill={css(rgb)} />))}
        {Array.from({ length: perSide + 1 }, (_, i) => (
          <g key={i} stroke="var(--panel, #fffefa)" strokeWidth={2}>
            <line x1={i * patch * cell} y1={0} x2={i * patch * cell} y2={VIEW} />
            <line x1={0} y1={i * patch * cell} x2={VIEW} y2={i * patch * cell} />
          </g>
        ))}
        {Array.from({ length: tokens }, (_, i) => (
          <rect
            key={i}
            x={(i % perSide) * patch * cell}
            y={Math.floor(i / perSide) * patch * cell}
            width={patch * cell}
            height={patch * cell}
            fill="transparent"
            stroke={i === selectedIndex ? 'var(--danger-text, #b91c1c)' : 'none'}
            strokeWidth={3}
            onClick={() => setSelected(i)}
          />
        ))}
      </svg>

      <div className="learn-viz-token-strip" role="group" aria-label="Patches in reading order">
        {patchColors.map((rgb, i) => (
          <button
            key={i}
            type="button"
            className="learn-viz-token-swatch"
            data-selected={i === selectedIndex}
            style={{ background: css(rgb) }}
            aria-label={`Patch ${i + 1}`}
            aria-pressed={i === selectedIndex}
            onClick={() => setSelected(i)}
          />
        ))}
      </div>

      <p className="learn-viz-caption">
        {`${perSide} × ${perSide} patches = `}
        <strong>{`${tokens} tokens`}</strong>
        {`, each ${patch} × ${patch} × 3 = ${numbersPerToken} numbers. `}
        {`Patch ${selectedIndex + 1} (row ${selRow + 1}, column ${selCol + 1}) is token ${selectedIndex + 1} in the sequence; its position embedding says where it came from.`}
      </p>
      <p className="learn-viz-caption">Smaller patches keep more detail but make more tokens, and attention's cost grows with the square of the token count.</p>
      <figcaption className="learn-viz-visually-hidden">{`A ${size} by ${size} image cut into ${patch} by ${patch} patches: ${tokens} tokens of ${numbersPerToken} numbers each. Patch ${selectedIndex + 1} (row ${selRow + 1}, column ${selCol + 1}) is selected.`}</figcaption>
    </VizFrame>
  )
}
