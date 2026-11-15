import { createEmptyHistoryState, type HistoryState, type HistoryStateEntry } from '@lexical/history'
import { createRootEditorSubscription$, historyState$ } from '@mdxeditor/editor'
import type { NodeRef, Realm } from '@mdxeditor/gurx'
import type { EditorState, LexicalEditor } from 'lexical'
import { undoStepBytes, undoStepsToDrop } from '../domain/largeNoteBudget'

declare module '@mdxeditor/editor' {
  /** MDXEditor's shared Lexical history (exported at run time, left out of its release types). */
  export const historyState$: NodeRef<HistoryState>
}

/**
 * The estimated bytes `step` retains next to `newer`, the state that came after it: its own
 * node map plus every node `newer` does not share with it.
 */
function retainedStepBytes(step: EditorState, newer: EditorState): number {
  const newerNodes = newer._nodeMap
  let ownNodes = 0
  let ownTextLength = 0
  for (const [key, node] of step._nodeMap) {
    if (newerNodes.get(key) === node) continue
    ownNodes += 1
    const text = (node as { __text?: unknown }).__text
    if (typeof text === 'string') ownTextLength += text.length
  }
  return undoStepBytes(step._nodeMap.size, ownNodes, ownTextLength)
}

/**
 * Caps an editor's undo history by retained bytes: after each update the oldest steps are
 * dropped until the rest fit undoHistoryBudgetBytes, so a long session of whole-note rewrites
 * of a large note cannot grow memory past the budget. Each step's estimate is kept until the
 * state after it changes (only the newest step's does, while typing merges into it).
 */
export function registerUndoHistoryCap(editor: LexicalEditor, history: HistoryState): () => void {
  const estimates = new WeakMap<HistoryStateEntry, { newer: EditorState; bytes: number }>()
  return editor.registerUpdateListener(() => {
    const stack = history.undoStack
    if (stack.length === 0) return
    const bytes = stack.map((step, index) => {
      const newer = (index + 1 < stack.length ? stack[index + 1] : history.current)?.editorState
      if (!newer) return 0
      const known = estimates.get(step)
      if (known?.newer === newer) return known.bytes
      const estimate = retainedStepBytes(step.editorState, newer)
      estimates.set(step, { newer, bytes: estimate })
      return estimate
    })
    const drop = undoStepsToDrop(bytes)
    if (drop > 0) stack.splice(0, drop)
  })
}

/**
 * Gives one note editor (an MDXEditor realm) its own capped undo history. MDXEditor's
 * historyState$ cell starts every realm on the same module-level object, so without this every
 * open note editor pushed into, cleared and undid from one stack: Undo in one panel could set
 * another panel's note back (each step names the editor it belongs to).
 */
export function installNoteUndoHistory(realm: Realm): void {
  const history = createEmptyHistoryState()
  realm.pub(historyState$, history)
  realm.pub(createRootEditorSubscription$, (editor) => registerUndoHistoryCap(editor, history))
}
