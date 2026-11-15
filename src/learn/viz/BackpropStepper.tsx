import { useId, useMemo, useState } from 'react'
import { formatNumber } from '../../domain/appLocale'
import { BACKPROP_DEFAULT_VALUES, buildBackpropGraph, gradsAtStep } from './backprop'
import type { BackpropStepperParams } from './spec'
import './viz.css'

export interface BackpropStepperProps {
  params: BackpropStepperParams
}

function fmt(n: number): string {
  return formatNumber(n, { max: 4 })
}

export function BackpropStepper({ params }: BackpropStepperProps) {
  const expression = params.expression ?? 'a*b+c'
  const values = params.values ?? BACKPROP_DEFAULT_VALUES[expression]
  const graph = useMemo(() => buildBackpropGraph(expression, values), [expression, values])
  const [stepIndex, setStepIndex] = useState(0)
  const clamped = Math.min(stepIndex, graph.steps.length)

  const grads = useMemo(() => gradsAtStep(graph, clamped), [graph, clamped])
  // PLAN.md §21: the contributions of the step just taken, shown on the nodes they reach as
  // "arriving × local", the page's words for the chain rule.
  const current = clamped > 0 ? graph.steps[clamped - 1] : undefined
  const arrivingAt = new Map((current?.contributions ?? []).map((c) => [c.toId, c] as const))

  const captionId = useId()

  return (
    <div className="learn-viz-root learn-viz-backprop" aria-describedby={captionId}>
      <p className="learn-viz-caption">
        Forward pass for {expression} with {Object.entries(values).map(([k, v]) => `${k}=${v}`).join(', ')}:
      </p>
      <div className="learn-viz-shape-row">
        {graph.nodes.map((n, i) => (
          <span key={n.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="learn-viz-shape-box learn-viz-backprop-node">
              <span className="learn-viz-shape-name">{n.label}</span>
              <div className="learn-viz-shape-dims">
                <span className="learn-viz-shape-dim-chip">v = {fmt(n.value)}</span>
                {clamped > 0 && grads[n.id] !== undefined && (
                  <span className="learn-viz-shape-dim-chip learn-viz-backprop-grad">∇ = {fmt(grads[n.id] ?? 0)}</span>
                )}
                {arrivingAt.has(n.id) && (
                  <span className="learn-viz-shape-dim-chip learn-viz-backprop-edge">
                    {`arriving ${fmt(arrivingAt.get(n.id)!.upstreamGrad)} × local ${fmt(arrivingAt.get(n.id)!.localGrad)}`}
                  </span>
                )}
              </div>
            </span>
            {i < graph.nodes.length - 1 && <span className="learn-viz-shape-arrow">→</span>}
          </span>
        ))}
      </div>

      <div className="learn-viz-graph-stepper">
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Previous backward step"
          disabled={clamped === 0}
          onClick={() => setStepIndex((s) => Math.max(0, s - 1))}
        >
          Previous
        </button>
        <button
          type="button"
          className="learn-viz-button"
          aria-label="Next backward step"
          disabled={clamped >= graph.steps.length}
          onClick={() => setStepIndex((s) => Math.min(graph.steps.length, s + 1))}
        >
          Step backward
        </button>
        <button type="button" className="learn-viz-button" aria-label="Reset backward pass" disabled={clamped === 0} onClick={() => setStepIndex(0)}>
          Reset
        </button>
        <span className="learn-viz-caption">
          {clamped} / {graph.steps.length} steps
        </span>
      </div>

      <div className="learn-viz-backprop-steps">
        {clamped === 0 && (
          <p className="learn-viz-caption">
            Seed: ∇({graph.nodes.find((n) => n.id === graph.outputId)?.label}) = 1 (the output's gradient with respect to itself). Click
            &quot;Step backward&quot; to propagate it through the graph one node at a time.
          </p>
        )}
        {graph.steps.slice(0, clamped).map((step, i) => (
          <div key={step.nodeId} className="learn-viz-backprop-step" data-current={i === clamped - 1 ? 'true' : 'false'}>
            <p className="learn-viz-caption" style={{ margin: 'var(--space-2) 0 var(--space-1)' }}>
              Step {i + 1}: backprop through {step.nodeLabel} ({step.op})
            </p>
            <ul>
              {step.contributions.map((c) => (
                <li key={c.toId}>
                  To {c.toLabel}: arriving {fmt(c.upstreamGrad)} (∇{step.nodeLabel}) × local {fmt(c.localGrad)} (∂{step.nodeLabel}/∂{c.toLabel}) ={' '}
                  {fmt(c.contribution)} → ∇{c.toLabel} is now {fmt(grads[c.toId] ?? c.contribution)}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <p id={captionId} className="learn-viz-visually-hidden">
        Backprop stepper for {expression}. {clamped} of {graph.steps.length} backward steps applied.{' '}
        {graph.nodes
          .filter((n) => n.inputs.length === 0)
          .map((n) => {
            const gradient = grads[n.id]
            return `${n.label}: value ${fmt(n.value)}, gradient ${gradient === undefined ? 'not yet computed' : fmt(gradient)}`
          })
          .join('; ')}
      </p>
    </div>
  )
}
