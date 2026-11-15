import { describe, expect, it } from 'vitest'
import { relatedSourceSectionHidden, relatedSourceSectionQuery, relatedSourceSectionStyle } from './relatedSourceSection'

describe('relatedSourceSection (SRC-U7)', () => {
  it('has no create button, and hides itself only when empty and unsearched', () => {
    expect(relatedSourceSectionStyle.createLabel).toBe('')
    expect(relatedSourceSectionHidden({ createLabel: '', total: 0, filterValue: '' })).toBe(true)
    expect(relatedSourceSectionHidden({ createLabel: '', total: 0, filterValue: 'zip' })).toBe(false)
    expect(relatedSourceSectionHidden({ createLabel: '', total: 2, filterValue: '' })).toBe(false)
    expect(relatedSourceSectionHidden({ createLabel: 'New note', total: 0, filterValue: '' })).toBe(false)
  })

  it('reads active sources by the parent link and is not read for an unsaved parent', () => {
    const query = relatedSourceSectionQuery({ parentId: 'task_a', filterRecord: { task_a: 'zip' }, link: { taskId: 'task_a' } })
    expect(query).toMatchObject({ relatedKind: 'source', search: 'zip', filters: { archive: 'active' }, link: { taskId: 'task_a' } })
    expect(relatedSourceSectionQuery({ parentId: undefined, filterRecord: {}, link: { taskId: 'x' } })).toMatchObject({ filters: null, link: null })
  })
})
