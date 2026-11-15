import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import type { CodebookParams } from './spec'
import { nearestEntry, residualQuantize1D, toyCodebooks } from './multimodalMath'
import './viz.css'
import { VizRange } from './VizControls'
import { VizFrame } from './VizFrame'

export interface CodebookProps {
  params: CodebookParams
}

const VIEW = 240
/** Decimal places that show each toy level's entries exactly: 1, 0.25, 0.0625. */
const CODEBOOK_DIGITS = [0, 2, 4]
const DEFAULT_ENTRIES: [number, number][] = [
  [0, 0],
  [1, 0],
  [0, 1],
]
const REGION_COLORS = ['#2f80ed', '#e5484d', '#30a46c', '#f5a524', '#8e4ec6', '#12a594', '#d6409f', '#6f665a']

function fmt(value: number, digits = 2): string {
  return formatNumber(Math.abs(value) < 1e-9 ? 0 : value, digits)
}

/**
 * image-tokens / audio-codec (PLAN.md §15.4). `nearest`: a 2-D latent snaps to the closest
 * codebook entry, and the shaded regions show which entry owns each spot. `residual`: one number
 * quantized coarse-to-fine, each level quantizing what the earlier levels left over.
 */
export function Codebook({ params }: CodebookProps) {
  return params.mode === 'residual' ? <ResidualCodebook params={params} /> : <NearestCodebook params={params} />
}

function NearestCodebook({ params }: CodebookProps) {
  const entries = params.entries ?? DEFAULT_ENTRIES
  const xs = entries.map((e) => e[0])
  const ys = entries.map((e) => e[1])
  const lo = Math.min(...xs, ...ys) - 0.5
  const hi = Math.max(...xs, ...ys) + 0.5
  const [latent, setLatent] = useState<[number, number]>(params.latent ?? [0.8, 0.3])
  const xId = useId()
  const yId = useId()

  const toScreen = (x: number, y: number) => ({ sx: ((x - lo) / (hi - lo)) * VIEW, sy: VIEW - ((y - lo) / (hi - lo)) * VIEW })
  const { id, distances } = nearestEntry(latent, entries)
  const chosen = entries[id] ?? latent

  const GRID = 30
  const regions = useMemo(() => {
    const cells: { x: number; y: number; owner: number }[] = []
    for (let i = 0; i < GRID; i++)
      for (let j = 0; j < GRID; j++) {
        const x = lo + ((i + 0.5) / GRID) * (hi - lo)
        const y = lo + ((j + 0.5) / GRID) * (hi - lo)
        cells.push({ x: i, y: j, owner: nearestEntry([x, y], entries).id })
      }
    return cells
  }, [entries, lo, hi])

  const z = toScreen(latent[0], latent[1])
  const c = toScreen(chosen[0], chosen[1])
  const cellSize = VIEW / GRID

  return (
    <VizFrame className="learn-viz-codebook">
      <div className="learn-viz-controls">
        {([['x', xId, 0], ['y', yId, 1]] as const).map(([axis, inputId, index]) => (
          <VizRange
            key={axis}
            id={inputId}
            label={`Latent ${axis}`}
            valueText={fmt(latent[index])}
            min={lo}
            max={hi}
            step={0.05}
            value={latent[index]}
            onChange={(next) => setLatent((current) => (index === 0 ? [next, current[1]] : [current[0], next]))}
          />
        ))}
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${VIEW} ${VIEW}`} role="img" aria-hidden="true">
        {/* Opacity on the group, not each cell, so neighbouring cells don't overlap into darker seams. */}
        <g opacity={0.14} shapeRendering="crispEdges">
          {regions.map((cell) => (
            <rect
              key={`${cell.x}-${cell.y}`}
              x={cell.x * cellSize}
              y={VIEW - (cell.y + 1) * cellSize}
              width={cellSize + 0.5}
              height={cellSize + 0.5}
              fill={REGION_COLORS[cell.owner % REGION_COLORS.length]}
            />
          ))}
        </g>
        <line x1={z.sx} y1={z.sy} x2={c.sx} y2={c.sy} stroke="var(--text, #1f1a14)" strokeDasharray="4 3" />
        {entries.map((entry, i) => {
          const p = toScreen(entry[0], entry[1])
          return (
            <g key={i}>
              <rect x={p.sx - 7} y={p.sy - 7} width={14} height={14} fill={REGION_COLORS[i % REGION_COLORS.length]} stroke={i === id ? 'var(--text, #1f1a14)' : 'none'} strokeWidth={2} />
              <text x={p.sx + 10} y={p.sy + 4} fontSize={12} fill="var(--text, #1f1a14)">{i}</text>
            </g>
          )
        })}
        <circle cx={z.sx} cy={z.sy} r={6} fill="var(--panel, #fffefa)" stroke="var(--text, #1f1a14)" strokeWidth={2} />
      </svg>

      <p className="learn-viz-caption">
        {`Squared distance to each entry: ${distances.map((d, i) => `${i}: ${fmt(d)}`).join(', ')}. `}
        <strong>{`Token id ${id}`}</strong>
        {`: the latent (${fmt(latent[0])}, ${fmt(latent[1])}) is replaced by (${fmt(chosen[0])}, ${fmt(chosen[1])}), losing the difference.`}
      </p>
      <p className="learn-viz-caption">Each shaded region belongs to one entry: every latent inside it becomes the same token.</p>
      <figcaption className="learn-viz-visually-hidden">{`Codebook of ${entries.length} entries in 2D, each owning a shaded region. The latent (${fmt(latent[0])}, ${fmt(latent[1])}) lies in entry ${id}'s region and becomes (${fmt(chosen[0])}, ${fmt(chosen[1])}).`}</figcaption>
    </VizFrame>
  )
}

function ResidualCodebook({ params }: CodebookProps) {
  const [value, setValue] = useState(params.value ?? 0.8)
  const [levelCount, setLevelCount] = useState(2)
  const valueId = useId()
  const levelId = useId()
  const levels = residualQuantize1D(value, toyCodebooks(levelCount))
  // PLAN.md §21: each level's leftover drawn as a bar too, so "the error shrinks" is visible at a glance.
  const biggestLeftover = Math.max(...levels.map((level) => Math.abs(level.leftover)), 1e-9)

  const W = 300
  const toX = (v: number) => ((v + 1.5) / 3) * W
  const rowH = 26

  return (
    <VizFrame className="learn-viz-codebook">
      <div className="learn-viz-controls">
        <VizRange
          id={valueId}
          label="Latent value"
          valueText={fmt(value)}
          min={-1.2}
          max={1.2}
          step={0.05}
          value={value}
          onChange={setValue}
        />
        <VizRange
          id={levelId}
          label="Levels"
          valueText={levelCount}
          min={1}
          max={3}
          step={1}
          value={levelCount}
          onChange={setLevelCount}
        />
      </div>

      <svg className="learn-viz-line-svg" viewBox={`0 0 ${W} ${(levelCount + 1) * rowH + 10}`} role="img" aria-hidden="true">
        <line x1={0} y1={rowH / 2} x2={W} y2={rowH / 2} stroke="var(--border, #d6c8b6)" />
        <line x1={toX(value)} y1={4} x2={toX(value)} y2={(levelCount + 1) * rowH} stroke="var(--danger-text, #b91c1c)" strokeDasharray="3 3" />
        <text x={toX(value) + 4} y={14} fontSize={11} fill="var(--danger-text, #b91c1c)">target</text>
        {levels.map((level, i) => {
          const y = (i + 1) * rowH + rowH / 2
          const from = i === 0 ? 0 : (levels[i - 1]?.approx ?? 0)
          return (
            <g key={i}>
              <text x={2} y={y + 4} fontSize={11} fill="var(--text-muted, #6f665a)">{`L${i + 1}`}</text>
              <line x1={toX(from)} y1={y} x2={toX(level.approx)} y2={y} stroke="var(--accent, #2f80ed)" strokeWidth={4} />
              <circle cx={toX(level.approx)} cy={y} r={4} fill="var(--accent, #2f80ed)" />
            </g>
          )
        })}
      </svg>

      <table className="learn-viz-small-table">
        <thead>
          <tr>
            <th>Level</th>
            <th>Codebook</th>
            <th>Token id</th>
            <th>Sum so far</th>
            <th>Error</th>
          </tr>
        </thead>
        <tbody>
          {levels.map((level, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{level.codebook.map((v) => fmt(v, CODEBOOK_DIGITS[i] ?? 4)).join(', ')}</td>
              <td>{level.id}</td>
              <td>{fmt(level.approx, 4)}</td>
              <td>
                <span className="learn-viz-leftover">
                  <span className="learn-viz-leftover-bar" style={{ width: `${Math.max(2, (Math.abs(level.leftover) / biggestLeftover) * 60)}px` }} />
                  {fmt(Math.abs(level.leftover), 4)}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="learn-viz-caption">
        {`${levelCount} ${levelCount === 1 ? 'level gives' : 'levels give'} ${levelCount} token ${levelCount === 1 ? 'id' : 'ids'} for this moment: `}
        <strong>{levels.map((l) => l.id).join(', ')}</strong>
        {`. Each level quantizes what the earlier ones missed, so the error shrinks about 4× per level.`}
      </p>
      <figcaption className="learn-viz-visually-hidden">{`Residual quantization of ${fmt(value)} over ${levelCount} ${levelCount === 1 ? 'level' : 'levels'}, on a number line from -1.5 to 1.5. Sum after each level: ${levels.map((level) => fmt(level.approx, 4)).join(', ')}; error left ${fmt(Math.abs(levels[levels.length - 1]?.leftover ?? 0), 4)}.`}</figcaption>
    </VizFrame>
  )
}
