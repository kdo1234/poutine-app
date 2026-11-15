import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CodeTextEditor } from '../../components/lazyEditors'
import { TextButton } from '../../components/TextButton'
import { EmptyState, ProgressIndicator } from '../../components/FormAtoms'
import type { PackConcept } from '../domain/packTypes.ts'
import { kernelFailureText, type KernelClient, type KernelStatus } from '../kernel/kernelClient'
import { NotebookView } from '../notebook/NotebookView'
import { NotebookCell } from '../notebook/NotebookCell'
import { ErrorOutput } from '../notebook/ErrorOutput'
import { explainError } from '../notebook/errorExplainer'
import { exerciseMistakeCard, type MistakeCardDraft } from '../domain/mistakeCards.ts'
import type { ContextCell } from '../notebook/errorExplainer'
import type { KernelTestErrorInfo } from '../kernel/kernelProtocol'
import {
  appendOutput,
  createCellState,
  editCell,
  finishRun,
  startRun,
  type NotebookCellState,
} from '../notebook/notebookModel'
import { parseConceptNotebook, serializeConceptNotebook } from '../notebook/conceptNotebook'
import { createDebouncedSave } from '../../app/pendingSaves'
import { ConceptMarkdown } from './ConceptMarkdown'
import { CelebrationBurst } from '../feedback/CelebrationBurst'
import { useCelebration } from '../feedback/useCelebration'
import { feedbackForFailedCheck, feedbackForSolved } from '../feedback/learnFeedback'
import { reportUiPromiseFailure } from '../../app/appNoticeStore'

/** Debounce for persisting the notebook body (design doc §5) — short enough that a tab switch or app close rarely loses more than a keystroke's worth of typing, long enough that every keystroke isn't its own vault write. */
const SAVE_DEBOUNCE_MS = 800

/** CodeMirror + the Python language mode are large and Run-tab-only — load them lazily via the shared `lazyEditors` chunk instead of pulling CodeMirror into every bundle that reaches ConceptView (design doc's "lazy" pack-loading philosophy applies to code weight too). */
function LazyCodeEditor(props: { ariaLabel: string; value: string }) {
  return (
    <Suspense fallback={<ProgressIndicator label={`Loading ${props.ariaLabel}…`} />}>
      <CodeTextEditor {...props} readOnly language="python" autoGrow />
    </Suspense>
  )
}

function kernelStatusLabel(status: KernelStatus, failure: string | null): string {
  if (status === 'idle' && failure) return failure
  switch (status) {
    case 'idle':
      return 'Python: not started'
    case 'starting':
      return 'Python: starting…'
    case 'ready':
      return 'Python: ready'
  }
}

function exerciseCellId(exerciseId: string): string {
  return `exercise-${exerciseId}`
}

interface CheckState {
  checking: boolean
  passed: boolean | null
  message?: string
  /** Set when the check failed with an exception rather than a wrong answer. */
  error?: KernelTestErrorInfo
}

export interface ConceptRunTabProps {
  concept: PackConcept
  /** The one kernel client for the app session (design §4). Undefined while it hasn't been created yet — the tab still shows reference/exercise code, just without Run/Check. */
  kernel?: KernelClient
  /** The concept's `study.notebook` body field, or `''`/undefined if the study record doesn't exist yet. */
  notebook?: string
  /** Debounced persistence — the caller (ConceptView/LearnPanel) owns the `study` object, this only hands back markdown to save. */
  /** Writes the notebook; the returned promise lets a flush wait for the write. */
  onSaveNotebook?: (markdown: string) => Promise<unknown> | void
  /** Whether the concept's study record is already `state: "done"` — suppresses re-firing completion once it's already recorded. */
  isDone?: boolean
  /** Fired once, the moment every exercise's hidden test passes on a `kind: "project"` concept — the caller marks the study record done. */
  onCompleted?: () => void
  /** Same trigger as `onCompleted`, for a future lane (cards) to hook card creation onto — this component never creates cards itself. */
  onConceptCompleted?: (slug: string) => void
  /** "Save this mistake as a card" (PLAN.md §16.1 item 4): creates a Learn card; resolves true once saved. */
  onSaveMistake?: (draft: MistakeCardDraft) => Promise<boolean>
}

/**
 * Run tab (design §4/§5): the concept's reference code slices and exercises,
 * backed by the real Pyodide kernel via `NotebookView`/`NotebookCell` once a
 * `KernelClient` is available. Each exercise gets its own interactive cell
 * plus a "Check" button that runs the kernel's `test` message (learner code
 * + the concept's hidden test). The learner's cells (exercise edits + any
 * free-form cells added below) persist to the `study.notebook` field via
 * `onSaveNotebook`, debounced.
 */
export function ConceptRunTab({
  concept,
  kernel,
  notebook = '',
  onSaveNotebook,
  isDone = false,
  onCompleted,
  onConceptCompleted,
  onSaveMistake,
}: ConceptRunTabProps): ReactNode {
  const ns = concept.id
  const referenceCells = useMemo(() => concept.code.map((slice) => slice.source), [concept.code])
  const breakIt = concept.breakIt ?? []

  const [exerciseCells, setExerciseCells] = useState<Record<string, NotebookCellState>>(() => {
    const parsed = parseConceptNotebook(notebook)
    const initial: Record<string, NotebookCellState> = {}
    for (const exercise of concept.exercises) {
      initial[exercise.id] = createCellState(exerciseCellId(exercise.id), parsed.exerciseCode[exercise.id] ?? exercise.starter)
    }
    return initial
  })
  const [checkResults, setCheckResults] = useState<Record<string, CheckState>>({})
  /** Exercise ids whose current failed attempt was saved as a card; cleared on the next Check. */
  const [savedMistakes, setSavedMistakes] = useState<ReadonlySet<string>>(() => new Set())
  /** The notebook's cells, so an exercise's NameError can point at the cell that sets the name. */
  const [notebookCells, setNotebookCells] = useState<ContextCell[]>([])
  const [passedExerciseIds, setPassedExerciseIds] = useState<Set<string>>(() => new Set())
  const celebration = useCelebration()
  /** The exercise whose Check last gave feedback: its section shows the celebration. */
  const [feedbackExerciseId, setFeedbackExerciseId] = useState<string | null>(null)
  const [status, setStatus] = useState<KernelStatus>(() => kernel?.getStatus() ?? 'idle')
  const [failure, setFailure] = useState<string | null>(() => kernel?.getFailure() ?? null)
  const [restarted, setRestarted] = useState(false)

  const nsRef = useRef(ns)
  const freeCellsRef = useRef<string[]>(parseConceptNotebook(notebook).freeCells)
  const exerciseCodeRef = useRef<Record<string, string>>(
    Object.fromEntries(concept.exercises.map((exercise) => [exercise.id, exerciseCells[exercise.id]?.code ?? exercise.starter])),
  )
  const onSaveNotebookRef = useRef(onSaveNotebook)
  const exerciseIdsRef = useRef(concept.exercises.map((exercise) => exercise.id))
  // The debounced notebook save (pendingSaves.ts, D#1): quit, a vault switch, a LAN pre-sync
  // and Save all write it at once; closing the tab writes it on unmount. It reads the cells
  // when it runs, so the last edit is the one written.
  const [notebookSave] = useState(() => createDebouncedSave(SAVE_DEBOUNCE_MS, () => onSaveNotebookRef.current?.(
    serializeConceptNotebook({ exerciseCode: exerciseCodeRef.current, freeCells: freeCellsRef.current }, exerciseIdsRef.current),
  )))
  const completedFiredRef = useRef(false)

  // Re-seed everything only when the concept itself changes — mirrors
  // NotebookView's own "don't wipe state on every parent re-render" rule.
  useEffect(() => {
    if (nsRef.current === ns) return
    // The previous concept's pending edit is written before its cells are replaced.
    void notebookSave.flush()
    nsRef.current = ns
    exerciseIdsRef.current = concept.exercises.map((exercise) => exercise.id)
    const parsed = parseConceptNotebook(notebook)
    freeCellsRef.current = parsed.freeCells
    const initial: Record<string, NotebookCellState> = {}
    const codeMap: Record<string, string> = {}
    for (const exercise of concept.exercises) {
      const code = parsed.exerciseCode[exercise.id] ?? exercise.starter
      initial[exercise.id] = createCellState(exerciseCellId(exercise.id), code)
      codeMap[exercise.id] = code
    }
    exerciseCodeRef.current = codeMap
    setExerciseCells(initial)
    setCheckResults({})
    setPassedExerciseIds(new Set())
    setRestarted(false)
    completedFiredRef.current = false
    // notebook/concept.exercises intentionally excluded: only read at the
    // moment `ns` changes, same rationale as NotebookView.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ns])
  // After the effect above: a concept change flushes with the previous concept's save callback.
  useEffect(() => { onSaveNotebookRef.current = onSaveNotebook }, [onSaveNotebook])

  useEffect(() => () => { void notebookSave.flush() }, [notebookSave])

  useEffect(() => {
    if (!kernel) return
    const sync = () => {
      setStatus(kernel.getStatus())
      setFailure(kernel.getFailure())
    }
    sync()
    return kernel.onStatusChange(sync)
  }, [kernel])

  useEffect(() => {
    if (!kernel) return
    return kernel.onRestart(() => {
      setRestarted(true)
      setExerciseCells((cells) =>
        Object.fromEntries(Object.entries(cells).map(([id, cell]) => [id, cell.running ? { ...cell, running: false } : cell])),
      )
    })
  }, [kernel])

  // Opening the Run tab is what lazily starts the shared kernel client
  // (design §4: "started ... on first Run tab open"). An empty cell is a
  // harmless no-op exec that just gets the worker booting.
  useEffect(() => {
    if (!kernel) return
    // best-effort: the status line shows getFailure(); this exec only boots the kernel
    void kernel.exec(ns, '').catch(() => {})
  }, [kernel, ns])

  function scheduleSave() {
    if (!onSaveNotebook) return
    notebookSave.schedule()
  }

  function handleFreeCellsChange(cells: string[]) {
    freeCellsRef.current = cells
    scheduleSave()
  }

  function updateExerciseCode(exerciseId: string, code: string) {
    setExerciseCells((cells) => {
      const cell = cells[exerciseId]
      return cell ? { ...cells, [exerciseId]: editCell(cell, code) } : cells
    })
    exerciseCodeRef.current = { ...exerciseCodeRef.current, [exerciseId]: code }
    scheduleSave()
  }

  function updateExerciseCell(exerciseId: string, update: (cell: NotebookCellState) => NotebookCellState) {
    setExerciseCells((cells) => {
      const cell = cells[exerciseId]
      if (!cell) return cells
      return { ...cells, [exerciseId]: update(cell) }
    })
  }

  async function runExercise(exerciseId: string, codeOverride?: string) {
    if (!kernel) return
    setRestarted(false)
    updateExerciseCell(exerciseId, startRun)
    const code = codeOverride ?? exerciseCells[exerciseId]?.code ?? ''
    try {
      const result = await kernel.exec(ns, code, {
        onStream: (name, text) => updateExerciseCell(exerciseId, (cell) => appendOutput(cell, { kind: 'stream', name, text })),
        onDisplay: (viz) => updateExerciseCell(exerciseId, (cell) => appendOutput(cell, { kind: 'display', viz })),
      })
      if (result.ok) {
        if (result.repr !== undefined) {
          const { repr, tensor } = result
          updateExerciseCell(exerciseId, (cell) => appendOutput(cell, { kind: 'result', repr, ...(tensor ? { tensor } : {}) }))
        }
      } else {
        updateExerciseCell(exerciseId, (cell) =>
          appendOutput(cell, { kind: 'error', ename: result.ename, evalue: result.evalue, traceback: result.traceback }),
        )
      }
      updateExerciseCell(exerciseId, (cell) => finishRun(cell, 1))
    } catch (error) {
      const message = kernelFailureText(error)
      updateExerciseCell(exerciseId, (cell) => finishRun(
        appendOutput(cell, { kind: 'error', ename: 'KernelError', evalue: message, traceback: [] }),
        1,
      ))
    }
  }

  async function checkExercise(exerciseId: string) {
    if (!kernel) return
    const exercise = concept.exercises.find((item) => item.id === exerciseId)
    if (!exercise) return
    setRestarted(false)
    setCheckResults((results) => ({ ...results, [exerciseId]: { checking: true, passed: null } }))
    setSavedMistakes((ids) => {
      if (!ids.has(exerciseId)) return ids
      const next = new Set(ids)
      next.delete(exerciseId)
      return next
    })
    const code = exerciseCells[exerciseId]?.code ?? exercise.starter
    let result: Awaited<ReturnType<KernelClient['test']>>
    try {
      result = await kernel.test(ns, code, exercise.test)
    } catch (error) {
      setCheckResults((results) => ({
        ...results,
        [exerciseId]: { checking: false, passed: false, message: kernelFailureText(error) },
      }))
      return
    }
    setCheckResults((results) => ({
      ...results,
      [exerciseId]: { checking: false, passed: result.passed, message: result.message, ...(result.error ? { error: result.error } : {}) },
    }))
    setFeedbackExerciseId(exerciseId)
    celebration.show(result.passed ? feedbackForSolved() : feedbackForFailedCheck())
    if (result.passed) {
      setPassedExerciseIds((ids) => {
        if (ids.has(exerciseId)) return ids
        const next = new Set(ids)
        next.add(exerciseId)
        return next
      })
    }
  }

  // Project concepts (design §2.1): done once every exercise's hidden test
  // passes. Fires at most once per concept mount; card creation is a
  // separate lane's job, hooked via onConceptCompleted.
  useEffect(() => {
    if (concept.kind !== 'project') return
    if (concept.exercises.length === 0) return
    if (isDone || completedFiredRef.current) return
    const allPassed = concept.exercises.every((exercise) => passedExerciseIds.has(exercise.id))
    if (!allPassed) return
    completedFiredRef.current = true
    onCompleted?.()
    onConceptCompleted?.(concept.id)
  }, [passedExerciseIds, concept, isDone, onCompleted, onConceptCompleted])

  // A page with only a `## Try it` snippet still gets its notebook.
  if (concept.code.length === 0 && concept.exercises.length === 0 && !concept.tryIt.trim()) {
    return (
      <div className="learn-concept-run-tab">
        <EmptyState>No code for this concept.</EmptyState>
      </div>
    )
  }

  return (
    <div className="learn-concept-run-tab">
      {kernel ? (
        <p className="learn-kernel-status" role="status">
          {kernelStatusLabel(status, failure)}
          {restarted ? ' — restarted, re-run cells' : ''}
        </p>
      ) : (
        <EmptyState>Interactive Python isn't available yet — reopen Run once the app's Learn runtime has started.</EmptyState>
      )}

      {kernel ? (
        <NotebookView ns={ns} referenceCells={referenceCells} seedCell={concept.tryIt} userCells={freeCellsRef.current} onUserCellsChange={handleFreeCellsChange} onContextChange={setNotebookCells} kernel={kernel} />
      ) : (
        concept.code.map((slice) => (
          <section key={slice.id} className="learn-concept-code-slice">
            <h4 className="learn-concept-code-heading">{slice.id}</h4>
            <LazyCodeEditor ariaLabel={`${slice.id} reference code`} value={slice.source} />
          </section>
        ))
      )}

      {breakIt.length > 0 && (
        <section className="learn-break-it" aria-labelledby={`${ns}-break-it`}>
          <p className="notebook-section-label" id={`${ns}-break-it`}>
            Break it
          </p>
          <ul className="learn-break-it-list">
            {breakIt.map((prompt) => (
              <li key={prompt}>
                <ConceptMarkdown>{prompt}</ConceptMarkdown>
              </li>
            ))}
          </ul>
        </section>
      )}

      {concept.exercises.length > 0 && (
        <div className="learn-concept-exercises">
          <p className="notebook-section-label">Exercises</p>
          {concept.exercises.map((exercise) => {
            const cell = exerciseCells[exercise.id]
            const check = checkResults[exercise.id]
            return (
              <section key={exercise.id} className="learn-concept-exercise learn-feedback-host">
                {feedbackExerciseId === exercise.id ? <CelebrationBurst {...celebration.burst} /> : null}
                <h4 className="learn-concept-code-heading">{exercise.id}</h4>
                <ConceptMarkdown>{exercise.prompt}</ConceptMarkdown>
                {kernel && cell ? (
                  <>
                    <NotebookCell
                      cell={cell}
                      ariaLabel={`${exercise.id} exercise cell`}
                      disabled={cell.running}
                      onChange={(code) => updateExerciseCode(exercise.id, code)}
                      onRun={(code) => void runExercise(exercise.id, code)}
                      onTrace={(code, onStream) => kernel.trace(ns, code, { onStream })}
                      errorContext={{ cells: notebookCells, exercise: { starter: exercise.starter, code: cell.code } }}
                    />
                    <div className="learn-exercise-check-row">
                      <TextButton
                        disabled={cell.running || check?.checking}
                        onClick={() => void checkExercise(exercise.id)}
                      >
                        {check?.checking ? 'Checking…' : 'Check'}
                      </TextButton>
                      {check && !check.checking && check.passed !== null ? (
                        <span
                          role="status"
                          className={check.passed ? 'learn-exercise-check-pass' : 'learn-exercise-check-fail'}
                        >
                          {check.passed ? 'Passed' : check.error ? 'Failed' : `Failed${check.message ? `: ${check.message}` : ''}`}
                        </span>
                      ) : null}
                    </div>
                    {check && !check.checking && check.passed === false && check.error ? (
                      <div className="learn-exercise-check-error">
                        <p className="learn-exercise-check-error-lead">
                          {check.error.stage === 'code'
                            ? 'Your code raised an error before the check could run:'
                            : 'The check ran your code and hit an error:'}
                        </p>
                        <ErrorOutput
                          ename={check.error.ename}
                          evalue={check.error.evalue}
                          traceback={check.error.traceback}
                          context={{ cells: notebookCells, exercise: { starter: exercise.starter, code: cell.code } }}
                        />
                      </div>
                    ) : null}
                    {onSaveMistake && check && !check.checking && check.passed === false ? (
                      savedMistakes.has(exercise.id) ? (
                        <p className="learn-exercise-mistake-saved" role="status">Saved as a card. It comes up in review.</p>
                      ) : (
                        <TextButton
                          variant="subtle"
                          onClick={() => {
                            const explained = check.error
                              ? explainError(check.error, { cells: notebookCells, exercise: { starter: exercise.starter, code: cell.code } })
                              : null
                            const draft = exerciseMistakeCard({
                              title: concept.title,
                              exerciseId: exercise.id,
                              code: cell.code,
                              explanation: explained?.summary ?? check.message ?? 'The check failed.',
                              ...(explained?.fix ? { fix: explained.fix } : {}),
                            })
                            void (async () => {
                              try {
                                const saved = await onSaveMistake(draft)
                                if (saved) setSavedMistakes((ids) => new Set(ids).add(exercise.id))
                              } catch (error: unknown) {
                                return reportUiPromiseFailure(error)
                              }
                            })()
                          }}
                        >
                          Save this mistake as a card
                        </TextButton>
                      )
                    ) : null}
                  </>
                ) : (
                  <LazyCodeEditor ariaLabel={`${exercise.id} starter code`} value={exercise.starter} />
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
