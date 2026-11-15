import { describe, expect, it } from 'vitest'
import { objectKindPeopleFieldConfig, peopleFieldDraftBinding, peopleFieldKeyForKind } from './objectKindPeopleConfig'

describe('people field schema helpers (KIND-2)', () => {
  it('finds each kind\'s people field in its schema', () => {
    expect(peopleFieldKeyForKind('task')).toBe('assignees')
    expect(peopleFieldKeyForKind('note')).toBe('people')
    expect(peopleFieldKeyForKind('project')).toBe('members')
    expect(peopleFieldKeyForKind('transcript')).toBe('participants')
    expect(peopleFieldKeyForKind('team')).toBe('members')
    expect(peopleFieldKeyForKind('person')).toBeUndefined()
    expect(peopleFieldKeyForKind('source')).toBe('people')
  })

  it('keeps the core kinds\' draft conventions (every people draft holds person ids, KIND-3)', () => {
    expect(peopleFieldDraftBinding('task')).toMatchObject({ field: 'assignees', sorted: true, inputDraftField: 'assigneeInput', dictationEntrySuffix: 'assignee-entry' })
    expect(peopleFieldDraftBinding('note')).toMatchObject({ field: 'people', sorted: false, inputDraftField: 'peopleInput' })
    expect(peopleFieldDraftBinding('project')).toMatchObject({ field: 'members', sorted: true, inputDraftField: 'participantInput' })
    expect(peopleFieldDraftBinding('transcript')).toMatchObject({ field: 'participants', sorted: true, inputDraftField: 'participantInput' })
    expect(peopleFieldDraftBinding('person')).toBeUndefined()
  })

  it('derives a generated kind\'s people field binding and UI config from its schema alone', () => {
    expect(peopleFieldDraftBinding('team')).toEqual({
      kind: 'team',
      field: 'members',
      sorted: false,
      inputDraftField: 'membersInput',
      dictationEntrySuffix: 'members-entry',
    })
    expect(objectKindPeopleFieldConfig('team')).toEqual({ field: 'members', dictationEntrySuffix: 'members-entry', inputDraftField: 'membersInput' })
    expect(objectKindPeopleFieldConfig('task')).toMatchObject({ field: 'assignees', inputDraftField: 'assigneeInput' })
  })
})
