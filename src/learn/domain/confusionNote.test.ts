// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  CONFUSION_NOTE_HEADER,
  CONFUSION_PASSAGE_CHARS,
  confusionPassage,
  isConfusionFlagged,
  parseConfusionFlags,
  toggleConfusionFlag,
} from './confusionNote'

const flag = { slug: 'softmax', section: 'How it works', text: 'Raise e to each score,\nthen divide by the total.' }

describe('confusion note', () => {
  it('adds a flag under a new heading, one line per passage', () => {
    const body = toggleConfusionFlag('', flag)
    expect(body.startsWith(CONFUSION_NOTE_HEADER.trimEnd())).toBe(true)
    expect(body).toContain('- softmax · How it works: "Raise e to each score, then divide by the total."')
    expect(parseConfusionFlags(body)).toEqual([{ slug: 'softmax', section: 'How it works', text: 'Raise e to each score, then divide by the total.' }])
  })

  it('removes the flag on a second toggle and keeps your own comments', () => {
    const withComment = `${toggleConfusionFlag('', flag)}  why e and not 2?\n`
    const removed = toggleConfusionFlag(withComment, flag)
    expect(parseConfusionFlags(removed)).toEqual([])
    expect(removed).toContain('why e and not 2?')
  })

  it('matches a flag regardless of line breaks in the passage', () => {
    const flags = parseConfusionFlags(toggleConfusionFlag('', flag))
    expect(isConfusionFlagged(flags, { ...flag, text: 'Raise e to each score, then divide by the total.' })).toBe(true)
    expect(isConfusionFlagged(flags, { ...flag, section: 'The name' })).toBe(false)
  })

  it('cuts long passages', () => {
    const long = 'word '.repeat(100)
    expect(confusionPassage(long)).toHaveLength(CONFUSION_PASSAGE_CHARS)
    expect(confusionPassage(long).endsWith('…')).toBe(true)
  })
})
