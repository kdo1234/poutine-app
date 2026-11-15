import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ProgressIndicator } from '../../components/FormAtoms'
import { VizRenderer } from '../viz/VizRenderer'
import type { KernelStreamName } from '../kernel/kernelProtocol'
import { DEFAULT_TRACE_MAX_STEPS, type TraceResult } from '../kernel/kernelClient'
import type { NotebookCellState } from './notebookModel'
import { NotebookCodeEditor } from './lazyNotebookEditor'
import { parseCellSliders, setSliderValue, type CellSlider } from './cellSliders'
import { CellSliderControls } from './CellSliderControls'
import { ErrorOutput } from './ErrorOutput'
import type { ErrorContext } from './errorExplainer'
import { TensorBadge } from './TensorBadge'
import { TracePanel } from './TracePanel'
import { lastExpressionName } from './tensorShapes'
import { useWrapCode } from './wrapCodePreference'
import { Play, StepForward } from 'lucide-react'
import './notebook.css'

/** A slider re-runs its cell this long after the last movement (PLAN §14.3 S2). */
export const SLIDER_RERUN_DEBOUNCE_MS = 150

export interface NotebookCellProps {
  cell: NotebookCellState
  /** Distinguishes this cell's editor for assistive tech (and tests) when a notebook has several. */
  ariaLabel?: string
  /** Disables Run (e.g. the kernel isn't ready yet, or another cell is running). */
  disabled?: boolean
  onChange: (code: string) => void
  /** Runs the cell. `code` is given when a slider has just rewritten it (the `cell` prop may not have caught up yet). */
  onRun: (code?: string) => void
  /** Steps through the code line by line (PLAN §14.3 S3); omitted → no "Step through" button. */
  onTrace?: (code: string, onStream: (name: KernelStreamName, text: string) => void) => Promise<TraceResult>
  /** The notebook's other cells, so errors can point at a cell that hasn't run. */
  errorContext?: ErrorContext
}

type TraceState =
  | { status: 'running' }
  | { status: 'done'; result: TraceResult; stdout: string; index: number }

function OutputBlock({ output, resultName, errorContext }: { output: NotebookCellState['outputs'][number]; resultName?: string; errorContext?: ErrorContext }) {
  if (output.kind === 'stream') {
    return <pre className={`notebook-cell-output-stream notebook-cell-output-${output.name}`}>{output.text}</pre>
  }
  if (output.kind === 'result') {
    if (!output.tensor) return <pre className="notebook-cell-output-result">{output.repr}</pre>
    return (
      <div className="notebook-cell-output-tensor">
        <TensorBadge shape={output.tensor.shape} dtype={output.tensor.dtype} preview={output.tensor.preview} name={resultName} />
        <pre className="notebook-cell-output-result">{output.repr}</pre>
      </div>
    )
  }
  if (output.kind === 'error') {
    return <ErrorOutput ename={output.ename} evalue={output.evalue} traceback={output.traceback} context={errorContext} />
  }
  return (
    <div className="notebook-cell-output-display">
      <VizRenderer spec={output.viz} />
    </div>
  )
}

export function NotebookCell({ cell, ariaLabel, disabled = false, onChange, onRun, onTrace, errorContext }: NotebookCellProps) {
  const [wrapCode] = useWrapCode()
  // Reference cells are excerpts from inside the reference implementation's functions
  // (they reference locals like `scores`), so they're read-only study code, not runnable.
  const runnable = !cell.isReference
  const [trace, setTrace] = useState<TraceState | null>(null)
  const tracing = trace !== null
  const busy = disabled || cell.running || trace?.status === 'running'
  const prompt = !runnable ? '' : cell.running || trace?.status === 'running' ? '[*]' : cell.execCount != null ? `[${cell.execCount}]` : '[ ]'
  const sliders = useMemo(() => (runnable ? parseCellSliders(cell.code) : []), [cell.code, runnable])

  // Slider drags rewrite the code at once (so the source stays the truth) and re-run the cell once the
  // drag pauses; a re-run that comes due while the cell is busy waits for it to finish.
  const codeRef = useRef(cell.code)
  const onRunRef = useRef(onRun)
  const rerunTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const rerunPendingRef = useRef(false)
  const busyRef = useRef(busy)
  useEffect(() => {
    codeRef.current = cell.code
    onRunRef.current = onRun
    busyRef.current = busy
  }, [cell.code, onRun, busy])
  useEffect(() => {
    if (busy || !rerunPendingRef.current) return
    rerunPendingRef.current = false
    onRunRef.current(codeRef.current)
  }, [busy])
  useEffect(() => () => clearTimeout(rerunTimerRef.current), [])

  function handleSlider(slider: CellSlider, value: number) {
    const next = setSliderValue(codeRef.current, slider, value)
    if (next === codeRef.current) return
    codeRef.current = next
    onChange(next)
    clearTimeout(rerunTimerRef.current)
    rerunTimerRef.current = setTimeout(() => {
      if (busyRef.current) rerunPendingRef.current = true
      else onRunRef.current(codeRef.current)
    }, SLIDER_RERUN_DEBOUNCE_MS)
  }

  async function startTrace() {
    if (!onTrace) return
    setTrace({ status: 'running' })
    let stdout = ''
    try {
      const result = await onTrace(cell.code, (name, text) => {
        if (name === 'stdout') stdout += text
      })
      setTrace({ status: 'done', result, stdout, index: 0 })
    } catch {
      // Interrupted or restarted: the notebook already says "Python restarted".
      setTrace(null)
    }
  }

  const traceDone = trace?.status === 'done' ? trace : null
  const highlightLine = traceDone ? (traceDone.result.steps[traceDone.index]?.line ?? null) : null
  const resultName = lastExpressionName(cell.code)

  return (
    <div className={`notebook-cell${cell.isReference ? ' notebook-cell-reference' : ''}${tracing ? ' notebook-cell-tracing' : ''}`}>
      <div className="notebook-cell-gutter">
        <span className="notebook-cell-prompt" aria-hidden="true">{prompt}</span>
      </div>
      <div className="notebook-cell-body">
        <CellSliderControls sliders={sliders} disabled={tracing} onChange={handleSlider} />
        {/* CodeMirror + the Python language mode are large — load lazily (see
            lazyNotebookEditor.ts) so every reachable-from-the-main-bundle
            notebook cell doesn't pull CodeMirror into the app's main chunk. */}
        <Suspense fallback={<ProgressIndicator label={`Loading ${ariaLabel ?? 'code'} editor…`} />}>
          <NotebookCodeEditor
            ariaLabel={ariaLabel ?? (cell.isReference ? 'Reference cell' : 'Notebook cell')}
            value={cell.code}
            onChange={onChange}
            readOnly={!runnable || tracing}
            highlightLine={highlightLine}
            onRunShortcut={busy || !runnable || tracing ? undefined : () => onRun()}
            autoGrow
            lineWrapping={wrapCode}
            actions={
              !runnable ? undefined : (
                <>
                  {onTrace ? (
                    <button
                      type="button"
                      className="button-base button-icon-inline notebook-cell-trace"
                      aria-label="Step through"
                      title="Step through: run line by line and watch the variables"
                      disabled={busy || tracing}
                      onClick={() => void startTrace()}
                    >
                      <StepForward data-directional size={14} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="button-base button-icon-inline notebook-cell-run"
                    aria-label="Run cell"
                    disabled={busy || tracing}
                    onClick={() => onRun()}
                  >
                    <Play size={14} />
                  </button>
                </>
              )
            }
          />
        </Suspense>
        {trace?.status === 'running' ? <p className="notebook-trace-status" role="status">Stepping through…</p> : null}
        {traceDone ? (
          <TracePanel
            trace={traceDone.result}
            stdout={traceDone.stdout}
            index={traceDone.index}
            maxSteps={DEFAULT_TRACE_MAX_STEPS}
            onIndexChange={(index) => setTrace({ ...traceDone, index })}
            onClose={() => setTrace(null)}
            errorContext={errorContext}
          />
        ) : null}
        {!tracing && cell.outputs.length > 0 && (
          <div className="notebook-cell-outputs">
            {cell.outputs.map((output, index) => (
              // Outputs only ever grow (appended during a run) and are
              // replaced wholesale on the next run, so index is a stable key.
              <OutputBlock key={index} output={output} resultName={resultName} errorContext={errorContext} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
