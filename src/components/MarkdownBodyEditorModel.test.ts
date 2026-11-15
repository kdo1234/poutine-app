// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { markdownEditorToMarkdownOptions, markdownEditorToMarkdownOptionsFor, noteHeadingNumbers, isAllowedMarkdownImageUri, isAllowedMarkdownLinkUri, type NoteHeading } from './MarkdownBodyEditorModel'

describe('markdownEditorToMarkdownOptionsFor', () => {
  it('writes the markers the note already uses', () => {
    expect(markdownEditorToMarkdownOptionsFor('* a\n\n_em_ __b__')).toMatchObject({ bullet: '*', emphasis: '_', strong: '_' })
  })

  it('defaults to "-" bullets and "---" rules for notes without lists or rules', () => {
    expect(markdownEditorToMarkdownOptionsFor('Plain')).toMatchObject({ bullet: '-', rule: '-' })
  })

  it('keeps the shared options (list indent, bracket handler)', () => {
    const options = markdownEditorToMarkdownOptionsFor('Plain')
    expect(options.listItemIndent).toBe(markdownEditorToMarkdownOptions.listItemIndent)
    expect(options.handlers).toBe(markdownEditorToMarkdownOptions.handlers)
  })
})

describe('noteHeadingNumbers', () => {
  it('numbers headings by structure from the shallowest level the note uses', () => {
    const levels = (...values: NoteHeading['level'][]) => values.map((level) => ({ level }))
    expect(noteHeadingNumbers(levels(1, 2, 2, 3, 1, 2))).toEqual(['1', '1.1', '1.2', '1.2.1', '2', '2.1'])
    expect(noteHeadingNumbers(levels(2, 3, 2))).toEqual(['1', '1.1', '2'])
    // A skipped level is one step down; a shallower heading after deeper ones climbs back.
    expect(noteHeadingNumbers(levels(1, 3, 3, 2))).toEqual(['1', '1.1', '1.2', '1.3'])
    expect(noteHeadingNumbers(levels(3, 1))).toEqual(['1', '2'])
    expect(noteHeadingNumbers([])).toEqual([])
  })
})

describe('markdown link and image addresses', () => {
  it.each([
    ['https://example.com/a?b=1', true],
    ['http://example.com', true],
    ['mailto:a@example.com', true],
    ['poutine://object/note_1', true],
    ['https://user:secret@example.com/', false],
    ['http://user@example.com/', false],
    ['javascript:alert(1)', false],
    ['tel:+15551234', false],
    ['not a uri', false],
  ])('link %s -> %s', (value, allowed) => {
    expect(isAllowedMarkdownLinkUri(value)).toBe(allowed)
  })

  it.each([
    ['https://example.com/i.png', true],
    ['blob:https://example.com/id', true],
    ['data:image/png;base64,AAAA', true],
    ['data:text/html,x', false],
    ['https://user:secret@example.com/i.png', false],
    ['mailto:a@example.com', false],
  ])('image %s -> %s', (value, allowed) => {
    expect(isAllowedMarkdownImageUri(value)).toBe(allowed)
  })
})
