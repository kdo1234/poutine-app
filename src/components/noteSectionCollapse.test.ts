// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { collapsedSectionRanges, collapsedSectionStylesheet } from './noteSectionCollapse'

// Block children of the editor content: 0 = title (h1), then headings and paragraphs.
const blocks = [
  { index: 0, level: 1, key: 'title' },
  { index: 2, level: 2, key: 'details' },
  { index: 5, level: 3, key: 'deposit' },
  { index: 7, level: 2, key: 'later' },
]

describe('collapsedSectionRanges', () => {
  it('hides the blocks after a heading up to the next heading of the same or a higher level', () => {
    expect(collapsedSectionRanges(blocks, 10, new Set(['details']))).toEqual([{ first: 3, last: 6 }])
    expect(collapsedSectionRanges(blocks, 10, new Set(['deposit']))).toEqual([{ first: 6, last: 6 }])
    expect(collapsedSectionRanges(blocks, 10, new Set(['later']))).toEqual([{ first: 8, last: 9 }])
  })

  it('merges nested collapsed sections and ignores unknown or empty sections', () => {
    expect(collapsedSectionRanges(blocks, 10, new Set(['details', 'deposit', 'missing']))).toEqual([{ first: 3, last: 6 }])
    expect(collapsedSectionRanges([{ index: 3, level: 2, key: 'end' }], 4, new Set(['end']))).toEqual([])
  })
})

describe('collapsedSectionStylesheet', () => {
  it('hides ranges by child position so the editor DOM is never touched', () => {
    expect(collapsedSectionStylesheet('ed1', [{ first: 3, last: 6 }, { first: 8, last: 9 }])).toBe(
      '.markdown-body-editor[data-note-editor-id="ed1"] .markdown-body-content > :nth-child(n+4):nth-child(-n+7),\n'
      + '.markdown-body-editor[data-note-editor-id="ed1"] .markdown-body-content > :nth-child(n+9):nth-child(-n+10) { display: none !important; }',
    )
    expect(collapsedSectionStylesheet('ed1', [])).toBe('')
  })
})
