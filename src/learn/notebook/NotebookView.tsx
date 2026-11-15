import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, RotateCcw, Play, WrapText } from 'lucide-react'
import { useWrapCode } from './wrapCodePreference'
import { NotebookCell } from './NotebookCell'
import {
  appendOutput,
  createCellState,
  editCell,
  finishRun,
  markAllStale,
  startRun,
  type NotebookCellState,
} from './notebookModel'
import { kernelFailureText, type KernelClient } from '../kernel/kernelClient'
import type { KernelStreamName } from '../kernel/kernelProtocol'
import type { ContextCell } from './errorExplainer'
import { TextButton } from '../../components/TextButton'
import './notebook.css'

export interface NotebookViewProps {
  /** The concept/study slug — this notebook's kernel namespace. */
  ns: string
  /** Read-only-by-default reference cells' starting code, in order. */
  referenceCells: string[]
  /** The learner's own cells' code, in order. Persisted by the caller (the app lane owns the `study` object). */
  userCells: string[]
  /** The concept's `## Try it` snippet: seeds the notebook the first time, before the learner edits it. */
  seedCell?: string
  onUserCellsChange: (cells: string[]) => void
  /** Reports the learner's cells (label, code, run since restart) whenever they change, for exercise error hints. */
  onContextChange?: (cells: ContextCell[]) => void
  kernel: KernelClient
}

function referenceId(index: number): string {
  return `ref-${index}`
}

function userId(index: number): string {
  return `user-${index}`
}

/** Shown when a concept has no `## Try it` snippet of its own — never a misleading stand-in. */
const EMPTY_CELL = '# Scratch space for this concept.\n'

function initialUserCells(userCells: string[], seedCell?: string): string[] {
  if (userCells.length > 0) return userCells
  return [seedCell?.trim() ? `${seedCell.trimEnd()}\n` : EMPTY_CELL]
}

export function NotebookView({ ns, referenceCells, userCells, seedCell, onUserCellsChange, onContextChange, kernel }: NotebookViewProps) {
  const [wrapCode, setWrapCode] = useWrapCode()
  const [referenceState, setReferenceState] = useState<NotebookCellState[]>(() =>
    referenceCells.map((code, i) => createCellState(referenceId(i), code, { isReference: true })),
  )
  const [userState, setUserState] = useState<NotebookCellState[]>(() =>
    initialUserCells(userCells, seedCell).map((code, i) => createCellState(userId(i), code)),
  )
  const [restarted, setRestarted] = useState(false)
  // Cells that have run since Python last (re)started — so a NameError can say "run cell 1 first".
  const [ranSinceRestart, setRanSinceRestart] = useState<ReadonlySet<string>>(() => new Set())
  const execCounterRef = useRef(0)
  const nsRef = useRef(ns)
  // Cell ids are `ref-N` / `user-N` in every concept, so a run started before `ns` changes
  // would otherwise write stdout onto the next concept's cells with the same ids.
  const nsGenerationRef = useRef(0)

  // Re-seed cell state only when the notebook identity (ns) actually
  // changes — not on every parent re-render, which would otherwise wipe
  // outputs and running state just because a prop array was re-created.
  useEffect(() => {
    if (nsRef.current === ns) return
    nsRef.current = ns
    nsGenerationRef.current += 1
    setReferenceState(referenceCells.map((code, i) => createCellState(referenceId(i), code, { isReference: true })))
    setUserState(initialUserCells(userCells, seedCell).map((code, i) => createCellState(userId(i), code)))
    setRestarted(false)
    setRanSinceRestart(new Set())
    // referenceCells/userCells intentionally excluded: they're only read at
    // the moment `ns` changes, per the note above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ns])

  useEffect(() => {
    return kernel.onRestart(() => {
      setRestarted(true)
      setRanSinceRestart(new Set())
      setReferenceState((cells) => markAllStale(cells))
      setUserState((cells) => markAllStale(cells))
    })
  }, [kernel])

  const allCells = useMemo(() => [...referenceState, ...userState], [referenceState, userState])
  const anyRunning = allCells.some((cell) => cell.running)

  function updateCell(id: string, update: (cell: NotebookCellState) => NotebookCellState) {
    setReferenceState((cells) => cells.map((cell) => (cell.id === id ? update(cell) : cell)))
    setUserState((cells) => cells.map((cell) => (cell.id === id ? update(cell) : cell)))
  }

  function commitUserCode(index: number, code: string) {
    setUserState((cells) => {
      const next = cells.map((cell, i) => (i === index ? editCell(cell, code) : cell))
      onUserCellsChange(next.map((cell) => cell.code))
      return next
    })
  }

  function nsIsCurrent(generation: number) {
    return generation === nsGenerationRef.current
  }

  async function runCell(id: string, code: string) {
    const generation = nsGenerationRef.current
    setRestarted(false)
    updateCell(id, startRun)
    execCounterRef.current += 1
    const execCount = execCounterRef.current
    try {
      const result = await kernel.exec(ns, code, {
        onStream: (name, text) => {
          if (!nsIsCurrent(generation)) return
          updateCell(id, (cell) => appendOutput(cell, { kind: 'stream', name, text }))
        },
        onDisplay: (viz) => {
          if (!nsIsCurrent(generation)) return
          updateCell(id, (cell) => appendOutput(cell, { kind: 'display', viz }))
        },
      })
      if (!nsIsCurrent(generation)) return
      if (result.ok) {
        if (result.repr !== undefined) {
          const { repr, tensor } = result
          updateCell(id, (cell) => appendOutput(cell, { kind: 'result', repr, ...(tensor ? { tensor } : {}) }))
        }
      } else {
        updateCell(id, (cell) =>
          appendOutput(cell, { kind: 'error', ename: result.ename, evalue: result.evalue, traceback: result.traceback }),
        )
      }
      updateCell(id, (cell) => finishRun(cell, execCount))
      markRan(id)
    } catch (error) {
      if (!nsIsCurrent(generation)) return
      const message = kernelFailureText(error)
      updateCell(id, (cell) => finishRun(
        appendOutput(cell, { kind: 'error', ename: 'KernelError', evalue: message, traceback: [] }),
        execCount,
      ))
    }
  }

  function markRan(id: string) {
    setRanSinceRestart((ids) => (ids.has(id) ? ids : new Set(ids).add(id)))
  }

  async function traceCell(id: string, code: string, onStream: (name: KernelStreamName, text: string) => void) {
    const generation = nsGenerationRef.current
    setRestarted(false)
    try {
      const result = await kernel.trace(ns, code, { onStream })
      if (!nsIsCurrent(generation)) throw new Error('stale')
      markRan(id)
      return result
    } catch (error) {
      // The cell that started the trace is gone; rejecting clears its running trace instead of painting this concept.
      if (!nsIsCurrent(generation)) throw error
      return {
        steps: [],
        truncated: false,
        error: { ename: 'KernelError', evalue: kernelFailureText(error), traceback: [] },
      }
    }
  }

  // Exercise cells live outside this view; they get the same "set in Notebook cell N" hints.
  useEffect(() => {
    onContextChange?.(userState.map((cell, index) => ({ label: `Notebook cell ${index + 1}`, code: cell.code, hasRun: ranSinceRestart.has(cell.id) })))
  }, [userState, ranSinceRestart, onContextChange])

  /** The other user cells, for error hints ("`x` is set in Notebook cell 1, which hasn't run yet"). */
  function errorContextFor(id: string): { cells: ContextCell[] } {
    return {
      cells: userState
        .map((cell, index) => ({ id: cell.id, label: `Notebook cell ${index + 1}`, code: cell.code, hasRun: ranSinceRestart.has(cell.id) }))
        .filter((cell) => cell.id !== id)
        .map(({ label, code, hasRun }) => ({ label, code, hasRun })),
    }
  }

  async function runAll() {
    // Sequential on purpose: cells share one namespace, like a real kernel.
    // Reference cells are read-only excerpts (not runnable), so only your cells run.
    const generation = nsGenerationRef.current
    for (const cell of userState) {
      if (!nsIsCurrent(generation)) return
      await runCell(cell.id, cell.code)
    }
  }

  function addCell() {
    setUserState((cells) => {
      const next = [...cells, createCellState(userId(cells.length), '')]
      onUserCellsChange(next.map((cell) => cell.code))
      return next
    })
  }


  return (
    <div className="notebook-root">
      {restarted && (
        <p className="notebook-restart-notice" role="status">
          Python restarted — re-run cells.
        </p>
      )}

      {referenceState.length > 0 && (
        <div className="notebook-section">
          <p className="notebook-section-label">From the reference implementation (read-only)</p>
          {referenceState.map((cell, index) => (
            <NotebookCell
              key={cell.id}
              cell={cell}
              ariaLabel={`Reference cell ${index + 1}`}
              disabled={anyRunning}
              onChange={(code) => setReferenceState((cells) => cells.map((c) => (c.id === cell.id ? editCell(c, code) : c)))}
              onRun={() => void runCell(cell.id, cell.code)}
            />
          ))}
        </div>
      )}

      {userState.length > 0 && (
        <p className="notebook-section-label">Your notebook</p>
      )}
      <div className="notebook-section">
        {userState.map((cell, index) => (
          <NotebookCell
            key={cell.id}
            cell={cell}
            ariaLabel={`Notebook cell ${index + 1}`}
            disabled={anyRunning}
            onChange={(code) => commitUserCode(index, code)}
            onRun={(code) => void runCell(cell.id, code ?? cell.code)}
            onTrace={(code, onStream) => traceCell(cell.id, code, onStream)}
            errorContext={errorContextFor(cell.id)}
          />
        ))}
      </div>

      <div className="notebook-toolbar">
        <TextButton className="notebook-cell-add" icon={<Plus />} onClick={addCell}>
          Add cell
        </TextButton>
        <TextButton icon={<Play />} disabled={anyRunning} onClick={() => void runAll()}>
          Run all
        </TextButton>
        <TextButton
          icon={<RotateCcw />}
          aria-label="Restart the Python kernel"
          onClick={() => kernel.interrupt()}
        >
          Restart
        </TextButton>
        <TextButton
          className={wrapCode ? 'notebook-wrap-toggle button-selected' : 'notebook-wrap-toggle'}
          icon={<WrapText data-directional />}
          aria-pressed={wrapCode}
          title={wrapCode ? 'Long lines wrap. Turn off to keep one line per line of code and scroll sideways.' : 'One line per line of code; scroll sideways. Turn on to wrap long lines.'}
          onClick={() => setWrapCode(!wrapCode)}
        >
          Wrap code
        </TextButton>
      </div>
    </div>
  )
}
