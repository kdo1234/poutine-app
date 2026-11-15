import { describe, expect, it } from 'vitest'
import { objectDisplayTitle, objectTitleLine } from './objectTitles'
import { sourceDisplayTitle } from './sources'
import { cardDisplayTitle } from './cards'
import { noteDisplayTitle } from './references'

// The per-kind title functions that stay beside objectDisplayTitle (E16) must give the same title.
const rlo = String.fromCharCode(0x202e)
const long = 'x'.repeat(120)
describe('per-kind title functions agree with objectDisplayTitle', () => {
  it.each(['Quarterly plan', '', '  ', 'line one\nline two', '\nsecond line', long, `a${rlo}b`])('source %j', (name) => {
    const record = { id: 'source_a', name, uri: '', originalFileName: '' }
    // blank: the panel's "New source" label, not the list's "Untitled"
    expect(sourceDisplayTitle(record)).toBe(objectTitleLine('source', record) || 'New source')
    if (objectTitleLine('source', record)) expect(sourceDisplayTitle(record)).toBe(objectDisplayTitle('source', record))
  })
  it.each(['What is a monad?', '', '\n\nsecond', long, `a${rlo}b`])('card %j', (front) => {
    const record = { id: 'card_a', front }
    // blank: "New card"; a long first line is cut for tabs and previews
    const line = objectTitleLine('card', record)
    expect(cardDisplayTitle(record)).toBe(line.length > 80 ? `${line.slice(0, 79)}…` : line || 'New card')
    if (line && line.length <= 80) expect(cardDisplayTitle(record)).toBe(objectDisplayTitle('card', record))
  })
  it.each(['# Heading\nbody', 'plain line', '', '   ', long, '- list item'])('note %j', (body) => {
    expect(objectDisplayTitle('note', { id: 'note_a', body })).toBe(noteDisplayTitle(body))
  })
})
