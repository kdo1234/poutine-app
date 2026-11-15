import { describe, expect, it } from 'vitest'
import { newPersonDraftFromName, peopleArrayFieldConfig, peopleArrayReferenceError, peopleArraySchemaField, peopleArrayUnresolvedNames } from './peopleArrayFieldModel'

describe('PeopleArrayField config resolution', () => {
  it('derives registry config and schema field from kind', () => {
    expect(peopleArrayFieldConfig('task')).toMatchObject({
      field: 'assignees',
      inputDraftField: 'assigneeInput',
      emptyLabel: 'Assignees',
      dictationLabel: 'task assignee',
    })
    expect(peopleArrayFieldConfig('task')).not.toHaveProperty('label')
    expect(peopleArraySchemaField('task')).toMatchObject({
      key: 'assignees',
      label: 'Assignees',
    })
    expect(peopleArraySchemaField('project')).toMatchObject({
      key: 'members',
      label: 'Members',
    })
    expect(peopleArraySchemaField('transcript')).toMatchObject({
      key: 'participants',
      label: 'Participants',
    })
    expect(peopleArraySchemaField('note')).toMatchObject({
      key: 'people',
      label: 'People',
    })
  })

  it('resolves a generated kind\'s people field from its schema with no kind-specific config (KIND-2)', () => {
    expect(peopleArrayFieldConfig('team')).toMatchObject({
      field: 'members',
      inputDraftField: 'membersInput',
      emptyLabel: 'Members',
      dictationLabel: 'team member',
    })
    expect(peopleArraySchemaField('team')).toMatchObject({ key: 'members', label: 'Members' })
    // SRC-U1 (design section 2): a source has a people join field, so it resolves from its schema like any kind's.
    expect(peopleArrayFieldConfig('source')).toMatchObject({ field: 'people' })
    expect(peopleArrayFieldConfig('card')).toBeUndefined()
  })

  it('derives unresolved-person validation from person reference array metadata', () => {
    const field = peopleArraySchemaField('note')

    expect(peopleArrayUnresolvedNames([
      { id: 'Alex Example', label: 'Alex Example', openPersonId: 'person_alex_example' },
      { id: 'Unresolved Person', label: 'Unresolved Person' },
    ], field)).toEqual(['Unresolved Person'])
    expect(peopleArrayReferenceError(field!, [
      { id: 'Unresolved Person', label: 'Unresolved Person' },
    ], true)).toBe('People must match an existing person.')
    expect(peopleArrayReferenceError(field!, [
      { id: 'Unresolved Person', label: 'Unresolved Person' },
    ], false)).toBe('')
  })

  it('does not validate arrays that are not person references', () => {
    const field = peopleArraySchemaField('task')!
    const nonPersonField = { ...field, references: 'project' as const, idPrefix: 'project' as const }

    expect(peopleArrayUnresolvedNames([
      { id: 'Unresolved Project', label: 'Unresolved Project' },
    ], nonPersonField)).toEqual([])
    expect(peopleArrayReferenceError(nonPersonField, [
      { id: 'Unresolved Project', label: 'Unresolved Project' },
    ], true)).toBe('')
  })
})

describe('PeopleArrayField new person from a typed name', () => {
  it('splits the typed name into first and last at open, trimmed, and never marks a favorite', () => {
    expect(newPersonDraftFromName('  Alex Example ')).toEqual({ firstName: 'Alex', lastName: 'Example', favorite: false })
    expect(newPersonDraftFromName('Alex')).toMatchObject({ firstName: 'Alex', lastName: '', favorite: false })
    expect(newPersonDraftFromName('Alex Example Example')).toMatchObject({ firstName: 'Alex', lastName: 'Example Example' })
  })
})
