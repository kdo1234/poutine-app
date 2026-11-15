import { describe, expect, it } from 'vitest'
import { markdownCommitDelayMs, maxUndoSteps, opensAsPlainText, plainTextNoteNotice, undoHistoryBudgetBytes, undoStepBytes, undoStepsToDrop } from './largeNoteBudget'

describe('large note budget (PF7, FR12)', () => {
  it.each([
    [0, 300],
    [1_000_000, 300],
    [1_200_000, 1_500],
    [2_000_000, 2_300],
    [5_000_000, 3_000],
  ])('commits typing in a %i-character note after %i ms', (length, delay) => {
    expect(markdownCommitDelayMs(length)).toBe(delay)
  })

  it('opens a generated 5 MB note as plain text with a visible reason, and a 1 MB note in the rich editor', () => {
    const fiveMb = '# Big\n\n' + 'Some words in a paragraph.\n\n'.repeat(5_000_000 / 28)
    expect(opensAsPlainText(fiveMb)).toBe(true)
    expect(opensAsPlainText('x'.repeat(1_000_000))).toBe(false)
    expect(plainTextNoteNotice(fiveMb.length)).toBe('This note is 5 MB, so it opens as plain Markdown text to keep the app responsive. Formatting, links and images show as their Markdown source.')
  })
  it.each([
    ['no steps', [], 0],
    ['small steps past the step cap', Array.from({ length: maxUndoSteps + 20 }, () => 1_000), 20],
    ['steps that fill the budget', [10_000_000, 10_000_000, 10_000_000, 10_000_000], 1],
    ['one step over the budget, kept so Undo still works', [5_000_000, 40_000_000], 1],
    ['a single step over the budget', [40_000_000], 0],
  ])('drops the oldest undo steps beyond the history budget: %s', (_case, steps, drop) => {
    expect(undoStepsToDrop(steps)).toBe(drop)
  })

  it('estimates a step by its node map and the nodes it does not share', () => {
    expect(undoStepBytes(40_000, 0, 0)).toBe(1_920_000)
    expect(undoStepBytes(40_000, 40_000, 2_200_000)).toBeGreaterThan(undoHistoryBudgetBytes / 3)
  })
})
