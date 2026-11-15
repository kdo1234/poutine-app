/**
 * Persistence format for the Run tab's `study.notebook` body field (design
 * doc §5), used by `ConceptRunTab.tsx`. Extends the plain fenced-```python
 * cells `notebookModel.ts` already reads/writes with one addition: an
 * exercise cell's fence carries `exercise="<id>"` so its code round-trips
 * back to the right exercise across a reload, alongside any number of plain
 * (`# %%`-free) free-form cells the learner added.
 *
 * Kept separate from `notebookModel.ts` rather than folding into it, since
 * that module's `parseNotebookCells`/`serializeNotebookCells` are a plain
 * `string[]` <-> markdown contract with existing callers/tests (e.g. a
 * reference-slice source with no notion of "exercise id") that this format
 * would only complicate.
 */

const EXERCISE_INFO_STRING = /^ exercise="([a-z0-9-]+)"$/

// Captures the rest of the opening fence's line as `info` (group 1) rather
// than baking the `exercise="..."` shape into the fence regex itself — an
// info string that doesn't match `EXERCISE_INFO_STRING` (a hand-edited or
// malformed id) still matches this fence and falls back to a free cell,
// instead of failing to match the fence at all and silently dropping it.
const CELL_FENCE = /```python([^\n]*)\r?\n([\s\S]*?)```/g

export interface ConceptNotebookDocument {
  /** exercise id -> the learner's current code for that exercise's cell. */
  exerciseCode: Record<string, string>
  /** Free-form cells the learner added, in order. */
  freeCells: string[]
}

function stripSingleTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

/** Parses a `study.notebook` markdown body into exercise + free cells. Unknown/malformed exercise ids are treated as free cells instead of dropped, so a hand-edited notebook never silently loses content. */
export function parseConceptNotebook(markdown: string): ConceptNotebookDocument {
  const exerciseCode: Record<string, string> = {}
  const freeCells: string[] = []
  if (markdown.trim().length === 0) return { exerciseCode, freeCells }

  for (const match of markdown.matchAll(CELL_FENCE)) {
    const [, info = '', body = ''] = match
    const code = stripSingleTrailingNewline(body)
    const exerciseId = EXERCISE_INFO_STRING.exec(info)?.[1]
    if (exerciseId) {
      exerciseCode[exerciseId] = code
    } else {
      freeCells.push(code)
    }
  }
  return { exerciseCode, freeCells }
}

/**
 * Serializes exercise cells (in `exerciseOrder`, skipping any id with no
 * entry in `doc.exerciseCode`) followed by free cells, fenced the same way
 * `notebookModel.ts`'s `serializeNotebookCells` does.
 */
export function serializeConceptNotebook(doc: ConceptNotebookDocument, exerciseOrder: readonly string[]): string {
  const blocks: string[] = []
  for (const id of exerciseOrder) {
    const code = doc.exerciseCode[id]
    if (code === undefined) continue
    blocks.push(`\`\`\`python exercise="${id}"\n${code}${code.endsWith('\n') ? '' : '\n'}\`\`\``)
  }
  for (const cell of doc.freeCells) {
    blocks.push(`\`\`\`python\n${cell}${cell.endsWith('\n') ? '' : '\n'}\`\`\``)
  }
  if (blocks.length === 0) return ''
  return `${blocks.join('\n\n')}\n`
}
