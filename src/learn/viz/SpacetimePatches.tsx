import { useId, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { SpacetimePatchesParams } from './spec'
import { spacetimeCounts } from './multimodalMath'
import './viz.css'
import { TextButton } from '../../components/TextButton'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'

export interface SpacetimePatchesProps {
  params: SpacetimePatchesParams
}

const FRAMES = 8
const SIZE = 8
const CELL = 7
const GAP = 8
const OPTIONS = [1, 2, 4, 8]

/** A ball 2 pixels wide rolling right one pixel per frame, on sky over grass. */
function pixelColor(frame: number, row: number, col: number): string {
  const ballCol = frame % (SIZE - 1)
  if (row >= 3 && row <= 4 && col >= ballCol && col <= ballCol + 1) return 'var(--danger-text, #b91c1c)'
  if (row >= 6) return 'color-mix(in srgb, #30a46c 70%, var(--panel, #fffefa))'
  return 'color-mix(in srgb, var(--accent, #2f80ed) 22%, var(--panel, #fffefa))'
}

/**
 * video-generation (PLAN.md §15.4): 8 frames of an 8 × 8 video. A token is a box P × P pixels
 * wide and pt frames deep; the outlined box shows one token across its frames. Bigger boxes mean
 * fewer tokens, each holding more numbers.
 */
export function SpacetimePatches({ params }: SpacetimePatchesProps) {
  const [framesPerBox, setFramesPerBox] = useState(params.framesPerBox ?? 2)
  const [patch, setPatch] = useState(params.patch ?? 4)
  const [selected, setSelected] = useState(0)
  const ptId = useId()
  const pId = useId()

  const { tokens, numbersPerToken } = spacetimeCounts(FRAMES, SIZE, SIZE, framesPerBox, patch)
  const perSide = SIZE / patch
  const perFrameGroup = perSide * perSide
  const index = Math.min(selected, tokens - 1)
  const group = Math.floor(index / perFrameGroup)
  const within = index % perFrameGroup
  const boxRow = Math.floor(within / perSide)
  const boxCol = within % perSide
  const firstFrame = group * framesPerBox

  const frameW = SIZE * CELL
  const width = FRAMES * frameW + (FRAMES - 1) * GAP

  return (
    <VizFrame className="learn-viz-spacetime-patches">
      <div className="learn-viz-controls">
        {([['Frames per box', ptId, framesPerBox, setFramesPerBox], ['Box width (pixels)', pId, patch, setPatch]] as const).map(([label, id, value, set]) => (
          <VizRange
            key={label}
            id={id}
            label={label}
            valueText={value}
            min={0}
            max={OPTIONS.length - 1}
            step={1}
            value={OPTIONS.indexOf(value)}
            onChange={(next) => {
              set(OPTIONS[next] ?? value)
              setSelected(0)
            }}
          />
        ))}
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${width} ${frameW + 16}`} role="img" aria-hidden="true">
        {Array.from({ length: FRAMES }, (_, f) => {
          const x0 = f * (frameW + GAP)
          const inBox = f >= firstFrame && f < firstFrame + framesPerBox
          return (
            <g key={f}>
              {Array.from({ length: SIZE }, (_, r) =>
                Array.from({ length: SIZE }, (_, c) => (
                  <rect key={`${r}-${c}`} x={x0 + c * CELL} y={r * CELL} width={CELL} height={CELL} fill={pixelColor(f, r, c)} />
                )),
              )}
              {Array.from({ length: perSide + 1 }, (_, i) => (
                <g key={i} stroke="var(--panel, #fffefa)" strokeWidth={1}>
                  <line x1={x0 + i * patch * CELL} y1={0} x2={x0 + i * patch * CELL} y2={frameW} />
                  <line x1={x0} y1={i * patch * CELL} x2={x0 + frameW} y2={i * patch * CELL} />
                </g>
              ))}
              {inBox ? (
                <rect
                  x={x0 + boxCol * patch * CELL}
                  y={boxRow * patch * CELL}
                  width={patch * CELL}
                  height={patch * CELL}
                  fill="none"
                  stroke="var(--text, #1f1a14)"
                  strokeWidth={2.5}
                />
              ) : null}
              <text x={x0 + frameW / 2} y={frameW + 12} fontSize={10} textAnchor="middle" fill="var(--text-muted, #6f665a)">{`frame ${f + 1}`}</text>
            </g>
          )
        })}
      </svg>

      <div className="learn-viz-controls">
        <TextButton disabled={index === 0} onClick={() => setSelected(index - 1)}>
          Previous token
        </TextButton>
        <TextButton disabled={index >= tokens - 1} onClick={() => setSelected(index + 1)}>
          Next token
        </TextButton>
      </div>

      <p className="learn-viz-caption">
        <strong>{`${tokens} tokens`}</strong>
        {` = ${FRAMES / framesPerBox} time slices × ${perSide} × ${perSide} boxes, each ${framesPerBox} × ${patch} × ${patch} × 3 = ${numbersPerToken} numbers. `}
        {`Token ${index + 1} spans frame${framesPerBox > 1 ? `s ${firstFrame + 1}–${firstFrame + framesPerBox}` : ` ${firstFrame + 1}`}.`}
      </p>
      <p className="learn-viz-caption">{`Full attention compares every pair: ${tokens} × ${tokens} = ${formatNumber(tokens * tokens)} scores per layer.`}</p>
      <figcaption className="learn-viz-visually-hidden">{`${FRAMES} video frames of ${SIZE} by ${SIZE} pixels cut into boxes of ${framesPerBox} frames by ${patch} by ${patch} pixels: ${tokens} tokens of ${numbersPerToken} numbers each. Token ${index + 1} covers frames ${firstFrame + 1} to ${Math.min(FRAMES, firstFrame + framesPerBox)}, row ${boxRow + 1}, column ${boxCol + 1}.`}</figcaption>
    </VizFrame>
  )
}
