// @vitest-environment node
import v8 from 'node:v8'
import { runInNewContext } from 'node:vm'
import { createEmptyHistoryState, registerHistory } from '@lexical/history'
import { historyState$ } from '@mdxeditor/editor'
import { Realm } from '@mdxeditor/gurx'
import { $createParagraphNode, $createTextNode, $getRoot, $isElementNode, $isTextNode, CLEAR_HISTORY_COMMAND, UNDO_COMMAND, createEditor } from 'lexical'
import { describe, expect, it } from 'vitest'
import { maxUndoSteps, undoHistoryBudgetBytes } from '../domain/largeNoteBudget'
import { installNoteUndoHistory, registerUndoHistoryCap } from './markdownUndoHistory'

v8.setFlagsFromString('--expose_gc')
const collect = runInNewContext('gc') as () => void
function heapUsed() {
  collect()
  collect()
  return process.memoryUsage().heapUsed
}

const line = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. '

/**
 * A ~2 MB note (the largest the rich editor opens), then 100 separate edits; the history's
 * retained heap. `one-paragraph` edits change one paragraph each; `whole-note` edits replace every
 * paragraph with a different line each time, so no two editor states share a node.
 */
function editALargeNote(capped: boolean, edits: 'one-paragraph' | 'whole-note' = 'one-paragraph') {
  const editor = createEditor({ namespace: 'undo-budget', onError: (error) => { throw error } })
  const history = createEmptyHistoryState()
  registerHistory(editor, history, 0)
  if (capped) registerUndoHistoryCap(editor, history)
  const paragraphs = 20_000
  editor.update(() => {
    const root = $getRoot()
    for (let index = 0; index < paragraphs; index += 1) root.append($createParagraphNode().append($createTextNode(line)))
  }, { discrete: true })
  editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
  const before = heapUsed()
  for (let edit = 0; edit < 100; edit += 1) {
    editor.update(() => {
      if (edits === 'whole-note') {
        const root = $getRoot().clear()
        for (let index = 0; index < paragraphs; index += 1) root.append($createParagraphNode().append($createTextNode(`edit ${edit} ${line}`)))
        return
      }
      const paragraph = $getRoot().getChildAtIndex((edit * 7_919) % paragraphs)
      const text = $isElementNode(paragraph) ? paragraph.getFirstChild() : null
      if ($isTextNode(text)) text.setTextContent(`edit ${edit} ${line}`)
    }, { discrete: true })
  }
  const retained = heapUsed() - before
  return { editor, history, retained, nodes: editor.getEditorState()._nodeMap.size }
}

describe('note editor undo history step cap', () => {
  it('keeps the newest 300 steps of a small note and still undoes the latest', async () => {
    expect(maxUndoSteps).toBe(300)
    const editor = createEditor({ namespace: 'undo-steps', onError: (error) => { throw error } })
    const history = createEmptyHistoryState()
    registerHistory(editor, history, 0)
    registerUndoHistoryCap(editor, history)
    editor.update(() => { $getRoot().append($createParagraphNode().append($createTextNode('start'))) }, { discrete: true })
    editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
    for (let edit = 0; edit < 350; edit += 1) {
      editor.update(() => { $getRoot().clear().append($createParagraphNode().append($createTextNode(`edit ${edit}`))) }, { discrete: true })
    }
    expect(history.undoStack).toHaveLength(300)
    editor.dispatchCommand(UNDO_COMMAND, undefined)
    await Promise.resolve()
    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe('edit 348')
  })
})

describe('note editor undo history (bench)', () => {
  it.each([
    // A one-paragraph edit shares every other node, so a step costs about its node map.
    ['one-paragraph', 15, maxUndoSteps],
    // A whole-note rewrite shares nothing: each step keeps a whole 2 MB note.
    ['whole-note', 1, 3],
  ] as const)('keeps 100 %s edits of a 2 MB note within the history budget and still undoes the latest', async (edits, minSteps, maxSteps) => {
    const capped = editALargeNote(true, edits)
    expect(capped.history.undoStack.length).toBeGreaterThanOrEqual(minSteps)
    expect(capped.history.undoStack.length).toBeLessThanOrEqual(maxSteps)
    expect(capped.retained, `retained ${(capped.retained / 1e6).toFixed(1)} MB in ${capped.history.undoStack.length} steps`).toBeLessThan(1.25 * undoHistoryBudgetBytes)
    capped.editor.dispatchCommand(UNDO_COMMAND, undefined)
    // setEditorState commits on the next microtask.
    await Promise.resolve()
    capped.editor.getEditorState().read(() => {
      expect($getRoot().getTextContent()).not.toContain('edit 99 ')
      expect($getRoot().getTextContent()).toContain('edit 98 ')
    })
  })

  it('measures history pile up without the cap', () => {
    // The baseline proves the measurement sees history pile up: whole-note rewrites share no
    // node between editor states.
    const uncapped = editALargeNote(false, 'whole-note')
    expect(uncapped.history.undoStack).toHaveLength(99)
    expect(uncapped.retained).toBeGreaterThan(4 * undoHistoryBudgetBytes)
  })

  it('gives each note editor its own history instead of the one MDXEditor starts every editor on', () => {
    const first = new Realm()
    const second = new Realm()
    expect(first.getValue(historyState$)).toBe(second.getValue(historyState$))
    installNoteUndoHistory(first)
    installNoteUndoHistory(second)
    expect(first.getValue(historyState$)).not.toBe(second.getValue(historyState$))
  })
})
