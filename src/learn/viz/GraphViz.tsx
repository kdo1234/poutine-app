import { useId, useMemo, useState } from 'react'
import type { GraphVizParams } from './spec'
import './viz.css'
import { VizFrame } from './VizFrame'
import { clamp } from '../../domain/clamp'

export interface GraphVizProps {
  params: GraphVizParams
}

const ROW_HEIGHT = 56
const CHAIN_WRAP_AFTER = 5
const CHAIN_PER_ROW = 4
const CHAIN_ROW_HEIGHT = 76
const NODE_H = 40
const PAD = 20
/** Rough width of one character at the node and edge label sizes, for sizing boxes and gaps. */
const CHAR_W = 6.4

/**
 * Node width and column gap sized to the labels (PLAN.md §21): a node is as wide as its longest label
 * (84–200 px), and the gap between columns fits the longest edge label, so neither is clipped or hidden.
 */
function sizes(params: GraphVizParams): { nodeW: number; colWidth: number } {
  const longestLabel = Math.max(0, ...params.nodes.map((n) => n.label.length))
  const nodeW = clamp(Math.ceil(longestLabel * CHAR_W) + 16, 84, 200)
  const longestOp = Math.max(0, ...params.edges.map((e) => (e.op ?? '').length))
  const gap = Math.max(26, Math.ceil(longestOp * CHAR_W * 0.85) + 14)
  return { nodeW, colWidth: nodeW + gap }
}

interface LaidOutNode {
  id: string
  label: string
  value?: number
  grad?: number
  depth: number
  x: number
  y: number
}

function layout(params: GraphVizParams, colWidth: number): { nodes: LaidOutNode[]; order: string[] } {
  const { nodes, edges } = params
  const preds = new Map<string, string[]>()
  nodes.forEach((n) => preds.set(n.id, []))
  edges.forEach((e) => {
    if (!e.back) preds.get(e.to)?.push(e.from)
  })

  const depthCache = new Map<string, number>()
  function depthOf(id: string, seen = new Set<string>()): number {
    if (depthCache.has(id)) return depthCache.get(id)!
    if (seen.has(id)) return 0 // guard against a cycle in malformed data
    seen.add(id)
    const ps = preds.get(id) ?? []
    const d = ps.length === 0 ? 0 : 1 + Math.max(...ps.map((p) => depthOf(p, seen)))
    depthCache.set(id, d)
    return d
  }

  const withDepth = nodes.map((n) => ({ ...n, depth: depthOf(n.id) }))
  const byDepth = new Map<number, typeof withDepth>()
  withDepth.forEach((n) => {
    const list = byDepth.get(n.depth) ?? []
    list.push(n)
    byDepth.set(n.depth, list)
  })

  // PLAN.md §21: a long single chain (a pipeline, an unrolled loop) wraps onto rows of CHAIN_PER_ROW
  // instead of one line too wide to read.
  const chain = byDepth.size > CHAIN_WRAP_AFTER && [...byDepth.values()].every((list) => list.length === 1)
  const laidOut: LaidOutNode[] = []
  for (const [depth, list] of [...byDepth.entries()].sort((a, b) => a[0] - b[0])) {
    list.forEach((n, i) => {
      laidOut.push({
        ...n,
        x: PAD + (chain ? depth % CHAIN_PER_ROW : depth) * colWidth,
        y: PAD + (chain ? Math.floor(depth / CHAIN_PER_ROW) * CHAIN_ROW_HEIGHT : i * ROW_HEIGHT),
      })
    })
  }

  // Topological order (ascending depth) for a forward reveal; reversed for backward.
  const order = [...laidOut].sort((a, b) => a.depth - b.depth).map((n) => n.id)

  return { nodes: laidOut, order }
}

export function GraphViz({ params }: GraphVizProps) {
  const { edges, stepper } = params
  const { nodeW: NODE_W, colWidth } = useMemo(() => sizes(params), [params])
  const loopMarker = `loop-${useId().replace(/:/g, '')}`
  const { nodes, order } = useMemo(() => layout(params, colWidth), [params, colWidth])
  const revealOrder = stepper === 'backward' ? [...order].reverse() : order
  const [step, setStep] = useState(stepper ? 0 : revealOrder.length)

  const revealed = new Set(revealOrder.slice(0, step))
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const width = Math.max(...nodes.map((n) => n.x), PAD) + NODE_W + PAD
  const backEdges = edges.filter((e) => e.back)
  const loopDepth = backEdges.length > 0 ? 34 : 0
  const bottom = Math.max(...nodes.map((n) => n.y), PAD) + NODE_H
  const height = bottom + PAD + loopDepth
  /** An edge into an earlier column on a lower row: a wrapped chain's row break, drawn as an elbow. */
  const wraps = (from: LaidOutNode, to: LaidOutNode) => to.x < from.x && to.y > from.y
  const elbowY = (from: LaidOutNode) => from.y + NODE_H + (CHAIN_ROW_HEIGHT - NODE_H) / 2

  return (
    <VizFrame className="learn-viz-graph">
      <svg className="learn-viz-graph-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-hidden="true">
        {backEdges.length > 0 && (
          <defs>
            <marker id={loopMarker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="learn-viz-line-arrowhead" />
            </marker>
          </defs>
        )}
        {backEdges.map((e, i) => {
          const from = nodeById.get(e.from)
          const to = nodeById.get(e.to)
          if (!from || !to) return null
          const x1 = from.x + NODE_W / 2
          const x2 = to.x + NODE_W / 2
          const y1 = from.y + NODE_H
          const y2 = to.y + NODE_H
          const low = bottom + loopDepth - 6
          return (
            <g key={`back-${i}`}>
              <path d={`M ${x1} ${y1} C ${x1} ${low}, ${x2} ${low}, ${x2} ${y2}`} className="learn-viz-graph-edge" markerEnd={`url(#${loopMarker})`} />
              {e.op ? (
                <text x={(x1 + x2) / 2} y={low - 2} textAnchor="middle" className="learn-viz-graph-edge-label">
                  {e.op}
                </text>
              ) : null}
            </g>
          )
        })}
        {edges.map((e, i) => {
          const from = nodeById.get(e.from)
          const to = nodeById.get(e.to)
          if (e.back || !from || !to) return null
          if (wraps(from, to)) {
            const mid = elbowY(from)
            return <path key={i} d={`M ${from.x + NODE_W / 2} ${from.y + NODE_H} V ${mid} H ${to.x + NODE_W / 2} V ${to.y}`} className="learn-viz-graph-edge" />
          }
          const x1 = from.x + NODE_W
          const y1 = from.y + NODE_H / 2
          const x2 = to.x
          const y2 = to.y + NODE_H / 2
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className="learn-viz-graph-edge" />
        })}
        {nodes.map((n) => {
          const isRevealed = !stepper || revealed.has(n.id)
          return (
            <g key={n.id} transform={`translate(${n.x}, ${n.y})`}>
              <rect width={NODE_W} height={NODE_H} rx={6} className="learn-viz-graph-node-box" />
              <text x={8} y={16} className="learn-viz-graph-node-label">
                {n.label}
              </text>
              {isRevealed && n.value !== undefined && (
                <text x={8} y={30} className="learn-viz-graph-node-value">
                  v={n.value}
                </text>
              )}
              {isRevealed && n.grad !== undefined && (
                <text x={44} y={30} className="learn-viz-graph-node-grad">
                  ∇={n.grad}
                </text>
              )}
            </g>
          )
        })}
        {/* PLAN.md §21: each edge's operation (e.g. "× 3" or "arriving × local") at its midpoint, drawn last so
            no node box covers it. */}
        {edges.map((e, i) => {
          const from = nodeById.get(e.from)
          const to = nodeById.get(e.to)
          if (e.back || !e.op || !from || !to) return null
          const wrapped = wraps(from, to)
          const x = wrapped ? (from.x + to.x + NODE_W) / 2 : (from.x + NODE_W + to.x) / 2
          const y = wrapped ? elbowY(from) - 4 : (from.y + to.y) / 2 + NODE_H / 2 - 4
          return (
            <text key={`op-${i}`} x={x} y={y} textAnchor="middle" className="learn-viz-graph-edge-label">
              {e.op}
            </text>
          )
        })}
      </svg>

      {stepper && (
        <div className="learn-viz-graph-stepper">
          <button
            type="button"
            className="learn-viz-button"
            aria-label={`Step ${stepper}`}
            disabled={step >= revealOrder.length}
            onClick={() => setStep((s) => Math.min(s + 1, revealOrder.length))}
          >
            Step {stepper}
          </button>
          <button
            type="button"
            className="learn-viz-button"
            aria-label="Reset stepper"
            disabled={step === 0}
            onClick={() => setStep(0)}
          >
            Reset
          </button>
          <span className="learn-viz-caption">
            {step} / {revealOrder.length}
          </span>
        </div>
      )}

      <figcaption className="learn-viz-visually-hidden">
        Computational graph with {nodes.length} nodes and {edges.length} edges.
        {stepper ? ` ${step} of ${revealOrder.length} steps revealed.` : ''}
      </figcaption>
    </VizFrame>
  )
}
