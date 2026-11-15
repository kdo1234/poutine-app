import { useId } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { TraceResult } from '../kernel/kernelClient'
import { traceRows } from './traceModel'
import { TensorBadge } from './TensorBadge'
import { ErrorOutput } from './ErrorOutput'
import type { ErrorContext } from './errorExplainer'
import { EmptyState, RangeInput } from '../../components/FormAtoms'

export interface TracePanelProps {
  trace: TraceResult
  /** What the traced run printed. */
  stdout: string
  /** 0-based current step. */
  index: number
  maxSteps: number
  onIndexChange: (index: number) => void
  onClose: () => void
  errorContext?: ErrorContext
}

/**
 * Step-through view of one traced run (PLAN §14.3 S3): a step slider with
 * previous/next, and every variable at that step, with the ones that just
 * changed highlighted. The cell's editor highlights the step's line.
 */
export function TracePanel({ trace, stdout, index, maxSteps, onIndexChange, onClose, errorContext }: TracePanelProps) {
  const sliderId = useId()
  const { steps } = trace
  const step = steps[index]
  const rows = traceRows(steps, index, trace.before)
  const atEnd = index === steps.length - 1

  return (
    <section className="notebook-trace" aria-label="Step through">
      <div className="notebook-trace-controls">
        <button
          type="button"
          className="button-base button-icon-inline"
          aria-label="Previous step"
          disabled={index <= 0}
          onClick={() => onIndexChange(index - 1)}
        >
          <ChevronLeft data-directional size={14} />
        </button>
        <label className="notebook-trace-step-label" htmlFor={sliderId}>
          {steps.length === 0 ? 'No steps' : `Step ${index + 1} of ${steps.length}`}
          {step ? <span className="notebook-trace-line"> · line {step.line}</span> : null}
        </label>
        <RangeInput
          id={sliderId}
          className="notebook-trace-slider"
          min={0}
          max={Math.max(0, steps.length - 1)}
          step={1}
          value={index}
          disabled={steps.length <= 1}
          onChange={onIndexChange}
        />
        <button
          type="button"
          className="button-base button-icon-inline"
          aria-label="Next step"
          disabled={index >= steps.length - 1}
          onClick={() => onIndexChange(index + 1)}
        >
          <ChevronRight data-directional size={14} />
        </button>
        <button type="button" className="button-base button-icon-inline" aria-label="Stop stepping" onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      {rows.length > 0 ? (
        <table className="notebook-trace-vars">
          <caption className="notebook-trace-caption">After line {step?.line} ran — highlighted values just changed</caption>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name} className="notebook-trace-var" data-change={row.change}>
                <th scope="row" className="notebook-trace-var-name">
                  {row.name}
                </th>
                <td className="notebook-trace-var-value">
                  {row.value.kind === 'tensor' && row.value.shape ? <TensorBadge shape={row.value.shape} name={row.name} /> : null}
                  <code>{row.value.repr}</code>
                  {row.change !== 'same' ? <span className="notebook-trace-var-change">{row.change === 'new' ? 'new' : 'changed'}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : step ? (
        <EmptyState className="notebook-trace-empty">No variables yet.</EmptyState>
      ) : null}

      {trace.truncated && atEnd ? (
        <p className="notebook-trace-note" role="status">
          Stopped after {maxSteps} steps — step through a smaller example (fewer loop rounds) to see it all.
        </p>
      ) : null}
      {stdout && atEnd ? <pre className="notebook-cell-output-stream notebook-cell-output-stdout">{stdout}</pre> : null}
      {trace.error && (atEnd || steps.length === 0) ? <ErrorOutput {...trace.error} context={errorContext} /> : null}
    </section>
  )
}
