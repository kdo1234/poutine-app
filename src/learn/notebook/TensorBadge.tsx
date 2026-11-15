import { useId, useState } from 'react'
import { HeightCollapse } from '../../components/Motion'
import { VizRenderer } from '../viz/VizRenderer'
import type { TensorInfo } from '../kernel/kernelProtocol'
import { DIM_LETTER_MEANINGS, dtypeLabel, formatShape, hintDimNames } from './tensorShapes'

export interface TensorBadgeProps {
  shape: readonly number[]
  /** Shown in the badge's tooltip. */
  dtype?: string
  /** The variable's name, used to label dims when it follows the lessons' conventions (`x` → B, T, C). */
  name?: string
  /** ≤ 8 × 8 values: when given, the badge is a button that opens a small heatmap. */
  preview?: TensorInfo['preview']
}

function tooltip(shape: readonly number[], dtype: string | undefined, dims: string[] | undefined): string {
  const lines = [`shape ${formatShape(shape)}${dtype ? ` · ${dtypeLabel(dtype)}` : ''}`]
  for (const letter of new Set(dims ?? [])) {
    if (DIM_LETTER_MEANINGS[letter]) lines.push(`${letter} = ${DIM_LETTER_MEANINGS[letter]}`)
  }
  return lines.join('\n')
}

function previewCaption(shape: readonly number[], preview: TensorInfo['preview']): string {
  const rows = preview.length
  const cols = preview[0]?.length ?? 0
  const lead = shape.length > 2 ? `slice [${'0, '.repeat(shape.length - 2)}:, :] — ` : ''
  const full = shape.length <= 1 ? cols === (shape[0] ?? 1) : rows === shape[shape.length - 2] && cols === shape[shape.length - 1]
  return `${lead}${full ? 'all values' : `first ${rows} × ${cols} values`}`
}

/**
 * A tensor's shape as a badge, e.g. `(2, 3, 4)`, with dim letters when the
 * variable name hints them (PLAN §14.3 S4). With a `preview`, clicking it
 * opens a small heatmap of the values (the shared `matrix` visual).
 */
export function TensorBadge({ shape, dtype, name, preview }: TensorBadgeProps) {
  const [open, setOpen] = useState(false)
  const heatmapId = useId()
  const dims = hintDimNames(name, shape.length)
  const content = (
    <>
      <span className="notebook-tensor-badge-shape">{formatShape(shape)}</span>
      {dims && <span className="notebook-tensor-badge-dims">{dims.join(' ')}</span>}
      {dtype && <span className="notebook-tensor-badge-dtype">{dtypeLabel(dtype)}</span>}
    </>
  )
  const canExpand = Boolean(preview && preview.length > 0 && (preview[0]?.length ?? 0) > 0)
  if (!canExpand || !preview) {
    return (
      <span className="notebook-tensor-badge" title={tooltip(shape, dtype, dims)}>
        {content}
      </span>
    )
  }
  const data = preview.map((row) => row.map((value) => (Number.isFinite(value) ? value : 0)))
  return (
    <div className="notebook-tensor-badge-group">
      <button
        type="button"
        className="button-base button-chip notebook-tensor-badge"
        title={tooltip(shape, dtype, dims)}
        aria-expanded={open}
        aria-controls={heatmapId}
        aria-label={`Tensor ${formatShape(shape)}${dims ? ` (${dims.join(', ')})` : ''}${dtype ? `, ${dtypeLabel(dtype)}` : ''} — ${open ? 'hide' : 'show'} values`}
        onClick={() => setOpen((current) => !current)}
      >
        {content}
      </button>
      <HeightCollapse open={open} id={heatmapId} className="notebook-tensor-heatmap">
        <VizRenderer spec={{ primitive: 'matrix', params: { data, caption: previewCaption(shape, preview) } }} />
      </HeightCollapse>
    </div>
  )
}
