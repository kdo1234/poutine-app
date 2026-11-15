import { describe, expect, it } from 'vitest'
import {
  addMarkdownTableColumn,
  addMarkdownTableRow,
  compactMarkdownTables,
  emptyMarkdownTable,
  markdownTables,
  markdownTableStyle,
  preserveMarkdownTables,
  removeMarkdownTableColumn,
  removeMarkdownTableRow,
} from './markdownTables'
import { at } from '../test/at';

const note = [
  '# Budget',
  '',
  '| Item | Cost |',
  '| :--- | ---: |',
  '| Venue | 1\\|200 |',
  '| `a` | 30 |',
  '',
  'Text after.',
  '',
  '| A | B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
].join('\n')

describe('markdownTables', () => {
  it('reads every GFM table with its cells, alignment and source range', () => {
    const tables = markdownTables(note)
    expect(tables).toHaveLength(2)
    expect(at(tables, 0).rows).toEqual([['Item', 'Cost'], ['Venue', '1\\|200'], ['`a`', '30']])
    expect(at(tables, 0).align).toEqual(['left', 'right'])
    expect(note.slice(at(tables, 0).start, at(tables, 0).end)).toBe('| Item | Cost |\n| :--- | ---: |\n| Venue | 1\\|200 |\n| `a` | 30 |')
    expect(at(tables, 1).rows).toEqual([['A', 'B'], ['1', '2']])
  })

  it('reads a CRLF note as the same tables', () => {
    const crlf = note.replaceAll('\n', '\r\n')
    const tables = markdownTables(crlf)
    expect(at(tables, 0).rows).toEqual([['Item', 'Cost'], ['Venue', '1\\|200'], ['`a`', '30']])
    expect(crlf.slice(at(tables, 0).start, at(tables, 0).end)).toBe('| Item | Cost |\r\n| :--- | ---: |\r\n| Venue | 1\\|200 |\r\n| `a` | 30 |')
    expect(at(tables, 1).rows).toEqual([['A', 'B'], ['1', '2']])
  })

  it('inserts an empty table that parses as a GFM table', () => {
    const table = emptyMarkdownTable(3, 2)
    expect(table).toBe('|  |  |  |\n| --- | --- | --- |\n|  |  |  |')
    expect(at(markdownTables(table), 0).rows).toEqual([['', '', ''], ['', '', '']])
  })

  it('adds and removes body rows, leaving everything outside the table untouched', () => {
    const added = addMarkdownTableRow(note, 0, 1)
    expect(added).toBe(note.replace('| Venue | 1\\|200 |\n', '| Venue | 1\\|200 |\n|  |  |\n'))
    expect(removeMarkdownTableRow(added, 0, 2)).toBe(note)
    // The header row cannot be removed.
    expect(removeMarkdownTableRow(note, 0, 0)).toBe(note)
  })

  it('adds and removes columns with their alignment', () => {
    const added = addMarkdownTableColumn(note, 1, 0)
    expect(added).toBe(note.replace('| A | B |\n| --- | --- |\n| 1 | 2 |', '| A |  | B |\n| --- | --- | --- |\n| 1 |  | 2 |'))
    expect(removeMarkdownTableColumn(note, 0, 0)).toBe(note.replace('| Item | Cost |\n| :--- | ---: |\n| Venue | 1\\|200 |\n| `a` | 30 |', '| Cost |\n| ---: |\n| 1\\|200 |\n| 30 |'))
    // The last column cannot be removed.
    const single = '| A |\n| --- |\n| 1 |\n'
    expect(removeMarkdownTableColumn(single, 0, 0)).toBe(single)
  })

  it('ignores an out-of-range table index', () => {
    expect(addMarkdownTableRow(note, 5, 0)).toBe(note)
  })

  it('detects whether the note writes its tables compact or pipe-aligned (so an edit keeps that style)', () => {
    expect(markdownTableStyle(note)).toBe('compact')
    expect(markdownTableStyle('| Item     | Cost |\n| -------- | ---- |\n| Catering | 800  |\n')).toBe('aligned')
    expect(markdownTableStyle('No tables here.')).toBeUndefined()
  })

  it('turns a pipe-aligned export back into the compact form, leaving the rest of the note', () => {
    const aligned = [
      'Costs so far.',
      '',
      '| Item     | Cost  |',
      '| -------- | ----- |',
      '| Venue    | 12000 |',
      '| Catering | 800   |',
      '',
      '## Details',
    ].join('\n')
    expect(compactMarkdownTables(aligned)).toBe([
      'Costs so far.',
      '',
      '| Item | Cost |',
      '| --- | --- |',
      '| Venue | 12000 |',
      '| Catering | 800 |',
      '',
      '## Details',
    ].join('\n'))
    expect(compactMarkdownTables(note)).toBe(note)
  })

  it('keeps an unchanged table byte for byte and writes a changed table in its own previous style', () => {
    const previous = [
      '| A   | B   |',
      '| --- | --- |',
      '| 1   | 2   |',
      '',
      '| C | D |',
      '| --- | --- |',
      '| 3 | 4 |',
    ].join('\n')
    const exported = [
      '| A | B |',
      '| --- | --- |',
      '| 1 | 9 |',
      '',
      '| C | D |',
      '| --- | --- |',
      '| 3 | 4 |',
    ].join('\n')
    expect(preserveMarkdownTables(exported, previous)).toBe([
      '| A   | B   |',
      '| --- | --- |',
      '| 1   | 9   |',
      '',
      '| C | D |',
      '| --- | --- |',
      '| 3 | 4 |',
    ].join('\n'))
  })
})
