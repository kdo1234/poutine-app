import { useMemo } from 'react'
import type { ShapeVizParams } from './spec'
import './viz.css'

export interface ShapeVizProps {
  params: ShapeVizParams
}

const DIM_COLOR_TOKENS = [
  'var(--accent, #2f80ed)',
  'var(--danger-text, #b91c1c)',
  'var(--success, #166534)',
  'var(--warning, #b45309)',
  'var(--info, #1d4ed8)',
  'var(--urgent, #c2410c)',
  'var(--task-progress, #0f766e)',
]

function useDimColors(tensors: ShapeVizParams['tensors']): Map<string, string> {
  return useMemo(() => {
    const colors = new Map<string, string>()
    let next = 0
    for (const tensor of tensors) {
      for (const dim of tensor.dims ?? []) {
        if (!colors.has(dim)) {
          colors.set(dim, DIM_COLOR_TOKENS[next % DIM_COLOR_TOKENS.length] ?? '')
          next += 1
        }
      }
    }
    return colors
  }, [tensors])
}

export function ShapeViz({ params }: ShapeVizProps) {
  const { tensors, op } = params
  const dimColors = useDimColors(tensors)

  return (
    <div className="learn-viz-root learn-viz-shape">
      {op && <p className="learn-viz-caption">op: {op}</p>}
      <div className="learn-viz-shape-row">
        {tensors.map((tensor, i) => (
          <div key={`${tensor.name}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="learn-viz-shape-box">
              <div className="learn-viz-shape-name">{tensor.name}</div>
              <div className="learn-viz-shape-dims">
                {tensor.shape.map((dim, di) => {
                  const dimLabel = tensor.dims?.[di]
                  const color = dimLabel ? dimColors.get(dimLabel) : undefined
                  return (
                    <span
                      key={di}
                      className="learn-viz-shape-dim-chip"
                      style={color ? { borderColor: color, color } : undefined}
                      title={dimLabel}
                    >
                      {String(dim)}
                    </span>
                  )
                })}
              </div>
            </div>
            {i < tensors.length - 1 && (
              <span className="learn-viz-shape-arrow" aria-hidden="true">
                →
              </span>
            )}
          </div>
        ))}
      </div>
      <p className="learn-viz-visually-hidden">
        {tensors.map((t) => `${t.name}: (${t.shape.join(', ')})`).join(' -> ')}
        {op ? ` via ${op}` : ''}
      </p>
    </div>
  )
}
