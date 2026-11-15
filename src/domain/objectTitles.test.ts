import { describe, expect, it } from 'vitest'
import { objectDisplayTitleFromIndex, objectRowTitle, objectSearchResultTitle } from './objectTitles'

describe('object display titles', () => {
  it('a row never shows its id as a title: an empty title or the id itself reads as the kind\'s untitled label', () => {
    expect(objectRowTitle('routine', { id: 'routine_a', title: '' })).toBe('Untitled')
    expect(objectRowTitle('card', { id: 'card_a', title: 'card_a' })).toBe('Untitled')
    expect(objectRowTitle('card', { id: 'card_a', title: 'Front side' })).toBe('Front side')
  })

  it('drop bidi controls, so a title cannot reorder its search or list row (FR46)', () => {
    expect(objectDisplayTitleFromIndex({ kind: 'task', id: 'task_a', title: 'invoice\u202Efdp.exe' })).toBe('invoicefdp.exe')
    expect(objectSearchResultTitle({ kind: 'task', id: 'task_a', title: '\u2066Plan\u2069' })).toBe('Plan')
    expect(objectDisplayTitleFromIndex({ kind: 'task', id: 'task_a', title: 'Café 名前' })).toBe('Café 名前')
  })
})
