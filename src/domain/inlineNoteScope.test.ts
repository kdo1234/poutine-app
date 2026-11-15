import { describe, expect, it } from 'vitest'
import { inlineNoteAddScope, inlineNoteListAddScope, inlineNoteRecord } from './inlineNoteScope'

describe('inline note scope', () => {
  it('takes a related section\'s parent, and only for notes', () => {
    expect(inlineNoteAddScope('note', 'project', 'project_garden')).toEqual({ projectId: 'project_garden' })
    expect(inlineNoteAddScope('note', 'person', 'person_ava')).toEqual({ people: ['person_ava'] })
    expect(inlineNoteAddScope('task', 'project', 'project_garden')).toBeUndefined()
  })

  it('takes the Notes list\'s filters, and gives no row to another kind', () => {
    const filters = { note: { projectId: 'project_garden', taskId: '', personId: 'person_ava', transcriptId: '', tag: 'seeds' } }
    expect(inlineNoteListAddScope('note', filters)).toEqual({ projectId: 'project_garden', people: ['person_ava'], tags: ['seeds'] })
    expect(inlineNoteListAddScope('task', filters)).toBeUndefined()
  })

  it('makes a note with the scope\'s fields, or nothing for blank text', () => {
    expect(inlineNoteRecord('Plan', { projectId: 'project_garden', people: ['person_ava', 'person_ava'], tags: ['Seeds'] })).toMatchObject({ body: 'Plan', projectId: 'project_garden', people: ['person_ava'], tags: ['seeds'] })
    expect(inlineNoteRecord('  ', {})).toBeNull()
  })
})
