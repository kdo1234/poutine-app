import { describe, expect, it } from 'vitest'
import { archiveMutation } from './archiveMutation'
import { createBlankObjectRecord } from './objectCreation'
import { objectKinds } from './objectKindConfig'
import { objectListMainFilterControlId, objectListReadModelFilterFields } from './objectListConfig'

describe('every kind can be archived', () => {
  it('starts blank records unarchived and shows an archive control in every list filter', () => {
    expect(objectKinds.length).toBeGreaterThan(0)
    for (const kind of objectKinds) {
      expect(createBlankObjectRecord(kind).archived, kind).toBe(false)
      expect((objectListReadModelFilterFields[kind] as readonly string[]), kind).toContain('archive')
      expect(objectListMainFilterControlId(kind), kind).toBeDefined()
    }
  })

  it('archives any record', () => {
    expect(archiveMutation({ id: 'note_1', archived: false }, true)).toEqual({ id: 'note_1', archived: true })
  })
})

describe('a blank record', () => {
  it('leaves out an optional field with no blank value, and keeps a required one as an empty text', () => {
    const blank = createBlankObjectRecord('task') as unknown as Record<string, unknown>
    expect(Object.keys(blank)).not.toContain('dueDate')
    expect(Object.keys(blank)).not.toContain('assigneeTeams')
    expect(blank.name).toBe('')
    expect(blank.status).toBe('new')
  })
})
