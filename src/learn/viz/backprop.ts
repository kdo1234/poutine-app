/**
 * Pure TS scalar autograd engine for the `backprop-stepper` bespoke viz.
 * No React/DOM imports.
 *
 * Builds a tiny computational graph (à la micrograd) for one of three fixed
 * expressions, runs the forward pass, then produces a backward pass as an
 * ordered list of `BackpropStep`s — one per non-leaf node, visited in
 * reverse topological order (output first) — each carrying the chain-rule
 * arithmetic (`localGrad * upstreamGrad = contribution`) for every input it
 * feeds gradient into.
 */

import type { BackpropExpression } from './spec'

export type { BackpropExpression } from './spec'
type BackpropOp = '+' | '-' | '*' | 'tanh'

/** Sensible defaults per expression (the a*b+c set matches the classic micrograd walkthrough). */
export const BACKPROP_DEFAULT_VALUES: Record<BackpropExpression, Record<string, number>> = {
  'a*b+c': { a: 2, b: -3, c: 10 },
  'tanh(a*b+c)': { a: 2, b: -3, c: 10 },
  '(a+b)*(a-b)': { a: 3, b: 2 },
}

interface BackpropNode {
  id: string
  label: string
  op?: BackpropOp
  inputs: string[]
  value: number
}

interface BackpropContribution {
  toId: string
  toLabel: string
  /** d(node)/d(input) evaluated at the forward values. */
  localGrad: number
  /** This node's own gradient (already accumulated) at the time this contribution is made. */
  upstreamGrad: number
  /** localGrad * upstreamGrad — what gets added to the input's running gradient. */
  contribution: number
}

interface BackpropStep {
  nodeId: string
  nodeLabel: string
  op: BackpropOp
  contributions: BackpropContribution[]
}

export interface BackpropGraph {
  nodes: BackpropNode[]
  edges: { from: string; to: string; op?: string }[]
  outputId: string
  /** Backward steps, output first, one per non-leaf node. */
  steps: BackpropStep[]
  /** Final gradient per node label, after all steps have run. */
  finalGrads: Record<string, number>
}

interface VNode {
  id: string
  label: string
  op?: BackpropOp
  prev: VNode[]
  value: number
  grad: number
}

/** Builds the graph, runs forward + backward, and returns the full step history. */
export function buildBackpropGraph(
  expression: BackpropExpression,
  values: Record<string, number> = BACKPROP_DEFAULT_VALUES[expression],
): BackpropGraph {
  let counter = 0
  const nextId = () => `n${counter++}`
  const nodes: VNode[] = []

  function leaf(label: string): VNode {
    const v: VNode = { id: nextId(), label, prev: [], value: values[label] ?? 0, grad: 0 }
    nodes.push(v)
    return v
  }
  function op(opName: BackpropOp, label: string, prev: VNode[], value: number): VNode {
    const v: VNode = { id: nextId(), label, op: opName, prev, value, grad: 0 }
    nodes.push(v)
    return v
  }

  const a = leaf('a')
  const b = leaf('b')
  let out: VNode
  if (expression === 'a*b+c') {
    const c = leaf('c')
    const t1 = op('*', 'a*b', [a, b], a.value * b.value)
    out = op('+', 'a*b+c', [t1, c], t1.value + c.value)
  } else if (expression === 'tanh(a*b+c)') {
    const c = leaf('c')
    const t1 = op('*', 'a*b', [a, b], a.value * b.value)
    const t2 = op('+', 'a*b+c', [t1, c], t1.value + c.value)
    out = op('tanh', 'tanh(a*b+c)', [t2], Math.tanh(t2.value))
  } else {
    const t1 = op('+', 'a+b', [a, b], a.value + b.value)
    const t2 = op('-', 'a-b', [a, b], a.value - b.value)
    out = op('*', '(a+b)*(a-b)', [t1, t2], t1.value * t2.value)
  }

  // Topological order: every child appears before its parent.
  const visited = new Set<string>()
  const topo: VNode[] = []
  function visit(v: VNode): void {
    if (visited.has(v.id)) return
    visited.add(v.id)
    v.prev.forEach(visit)
    topo.push(v)
  }
  visit(out)

  out.grad = 1
  const steps: BackpropStep[] = []
  for (let i = topo.length - 1; i >= 0; i--) {
    const v = topo[i]
    if (!v || !v.op || v.prev.length === 0) continue // leaf: nothing to differentiate through
    const upstream = v.grad
    const locals = localGrads(v.op, v.prev, v.value)
    const contributions: BackpropContribution[] = v.prev.map((p, idx) => {
      const localGrad = locals[idx] ?? 0
      const contribution = localGrad * upstream
      p.grad += contribution
      return { toId: p.id, toLabel: p.label, localGrad, upstreamGrad: upstream, contribution }
    })
    steps.push({ nodeId: v.id, nodeLabel: v.label, op: v.op, contributions })
  }

  const finalGrads: Record<string, number> = {}
  nodes.forEach((v) => {
    finalGrads[v.label] = v.grad
  })

  return {
    nodes: nodes.map((v) => ({ id: v.id, label: v.label, op: v.op, inputs: v.prev.map((p) => p.id), value: v.value })),
    edges: nodes.flatMap((v) => v.prev.map((p) => ({ from: p.id, to: v.id, op: v.op }))),
    outputId: out.id,
    steps,
    finalGrads,
  }
}

/** Local derivative of `op`'s output with respect to each of its inputs, in `prev` order. */
function localGrads(opName: BackpropOp, prev: VNode[], value: number): number[] {
  switch (opName) {
    case '+':
      return prev.map(() => 1)
    case '-':
      return prev.map((_, idx) => (idx === 0 ? 1 : -1))
    case '*': {
      const [p0, p1] = prev
      return [p1?.value ?? 0, p0?.value ?? 0]
    }
    case 'tanh':
      return [1 - value * value]
  }
}

/**
 * The gradient each node has accumulated after `stepIndex` backward steps
 * have run (0 = only the output's seed gradient of 1; `graph.steps.length` =
 * fully accumulated, matching `graph.finalGrads`). Keyed by node id.
 */
export function gradsAtStep(graph: BackpropGraph, stepIndex: number): Record<string, number> {
  const grads: Record<string, number> = { [graph.outputId]: 1 }
  const clamped = Math.max(0, Math.min(stepIndex, graph.steps.length))
  for (let i = 0; i < clamped; i++) {
    for (const c of graph.steps[i]?.contributions ?? []) {
      grads[c.toId] = (grads[c.toId] ?? 0) + c.contribution
    }
  }
  return grads
}
