/**
 * Notebook markdown parse/serialize + cell-state helpers. Pure, no
 * React/DOM — `NotebookView.tsx` owns the actual React state and calls into
 * these functions, so the logic here is unit-testable on its own.
 *
 * Persisted shape (design doc §5): a `study` object's `notebook` body field
 * is markdown holding the learner's cells as fenced ```python blocks. The
 * app lane is responsible for reading/writing that field; this module only
 * converts between that markdown text and a plain `string[]` of cell code.
 */

import type { VizSpec } from '../viz/spec'
import type { TensorInfo } from '../kernel/kernelProtocol'

// ---------------------------------------------------------------------------
// Parse / serialize
// ---------------------------------------------------------------------------

const FENCED_PYTHON_BLOCK = /```python\r?\n([\s\S]*?)```/g
const PERCENT_CELL_MARKER = /^#\s*%%.*$/

function stripSingleTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

/**
 * Splits a plain python source file into cells on `# %%` markers (the
 * "percent format" used by Jupytext, VS Code, and others). Content before
 * the first marker, if non-blank, becomes its own leading cell. Used for
 * reference-slice sources (e.g. lifted from `gpt2_reference.py`) that aren't
 * markdown.
 */
export function splitPercentCells(source: string): string[] {
  const lines = source.split(/\r?\n/)
  const cells: string[] = []
  let current: string[] = []

  const pushCurrent = () => {
    const text = current.join('\n').trim()
    if (text.length > 0) cells.push(text)
    current = []
  }

  for (const line of lines) {
    if (PERCENT_CELL_MARKER.test(line)) {
      pushCurrent()
    } else {
      current.push(line)
    }
  }
  pushCurrent()
  return cells
}

/**
 * Parses notebook cells from either markdown (fenced ```python blocks) or a
 * plain `# %%`-delimited python source. If the text has no fenced python
 * blocks and no `# %%` markers, the whole (non-blank) text becomes a single
 * cell.
 */
export function parseNotebookCells(source: string): string[] {
  if (source.trim().length === 0) return []

  const fenced: string[] = []
  for (const match of source.matchAll(FENCED_PYTHON_BLOCK)) {
    fenced.push(stripSingleTrailingNewline(match[1] ?? ''))
  }
  if (fenced.length > 0) return fenced

  if (PERCENT_CELL_MARKER.test(source) || /^#\s*%%/m.test(source)) {
    return splitPercentCells(source)
  }

  return [source.trim()]
}

/** Serializes cells back to the fenced-```python markdown format `parseNotebookCells` reads. */
export function serializeNotebookCells(cells: string[]): string {
  if (cells.length === 0) return ''
  return `${cells.map((cell) => `\`\`\`python\n${cell}${cell.endsWith('\n') ? '' : '\n'}\`\`\``).join('\n\n')}\n`
}

// ---------------------------------------------------------------------------
// Cell runtime state
// ---------------------------------------------------------------------------

export type CellOutput =
  | { kind: 'stream'; name: 'stdout' | 'stderr'; text: string }
  | { kind: 'display'; viz: VizSpec }
  | { kind: 'result'; repr: string; tensor?: TensorInfo }
  | { kind: 'error'; ename: string; evalue: string; traceback: string[] }

export interface NotebookCellState {
  id: string
  code: string
  outputs: CellOutput[]
  running: boolean
  execCount: number | null
  /**
   * A reference cell came from the concept's `referenceCells` prop, is
   * editable for the session (like any cell), and offers "Reset" to restore
   * `originalCode`. A user cell (`isReference: false`) is what gets persisted
   * back through `onUserCellsChange`.
   */
  isReference: boolean
  /** The cell's code as it was created; `restoreCell` returns to this. */
  originalCode: string
}

export function createCellState(id: string, code: string, options: { isReference?: boolean } = {}): NotebookCellState {
  return {
    id,
    code,
    outputs: [],
    running: false,
    execCount: null,
    isReference: options.isReference ?? false,
    originalCode: code,
  }
}

export function editCell(cell: NotebookCellState, code: string): NotebookCellState {
  return { ...cell, code }
}

export function restoreCell(cell: NotebookCellState): NotebookCellState {
  return { ...cell, code: cell.originalCode, outputs: [], running: false, execCount: null }
}

export function startRun(cell: NotebookCellState): NotebookCellState {
  return { ...cell, running: true, outputs: [] }
}

export function appendOutput(cell: NotebookCellState, output: CellOutput): NotebookCellState {
  return { ...cell, outputs: [...cell.outputs, output] }
}

export function finishRun(cell: NotebookCellState, execCount: number): NotebookCellState {
  return { ...cell, running: false, execCount }
}

/** Resets every cell's run state (used after a kernel interrupt/restart: outputs stay, but they're stale). */
export function markAllStale(cells: NotebookCellState[]): NotebookCellState[] {
  return cells.map((cell) => (cell.running ? { ...cell, running: false } : cell))
}

let cellIdCounter = 0

/** Generates a fresh id for a newly added user cell (stable across re-renders since it's assigned once, at creation). */
export function nextCellId(): string {
  cellIdCounter += 1
  return `cell-${cellIdCounter}`
}
