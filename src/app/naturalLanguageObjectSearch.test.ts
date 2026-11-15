import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { naturalSearchSpecFor, parseNaturalLanguageObjectSearch } from './naturalLanguageObjectSearch'
import { personDirectoryFromCandidates, resolvedPersonId } from '../domain/personResolver'
import type { PersonRecord } from '../domain/types'

const base = {
  createdAt: '2026-06-01T10:00:00.000Z',
  updatedAt: '2026-06-01T10:00:00.000Z',
}

const susie: PersonRecord = recordWithDefaults('person', { ...base, id: 'person_susie', firstName: 'Susie', lastName: 'Ng' })
const riley: PersonRecord = recordWithDefaults('person', { ...base, id: 'person_riley', firstName: 'Riley', lastName: 'Tan' })

/** The person phrase resolver over a list (the app's runs over the read model's bounded lookups). */
const resolveAmong = (people: readonly PersonRecord[]) => (text: string) => resolvedPersonId(text, { directory: personDirectoryFromCandidates(people) })
const nobody = resolveAmong([])

// Rows for a parsed query come from the read model (readModelGlobalSearchRows.ts).
describe('naturalLanguageObjectSearch', () => {
  it('parses task person and due-date clauses', () => {
    expect(parseNaturalLanguageObjectSearch('tasks for Susie due this week', resolveAmong([susie, riley]))).toMatchObject({
      recognized: true,
      kind: 'task',
      assigneeId: 'person_susie',
      due: 'this-week',
      text: '',
    })
  })

  it('resolves me to the configured current user', () => {
    expect(parseNaturalLanguageObjectSearch('tasks for me due today', resolveAmong([susie, riley]), riley.id)).toMatchObject({
      recognized: true,
      kind: 'task',
      assigneeId: riley.id,
      due: 'today',
    })
  })

  it('parses notes about text terms', () => {
    expect(parseNaturalLanguageObjectSearch('notes about vendor security', nobody)).toMatchObject({
      recognized: true,
      kind: 'note',
      text: 'vendor security',
    })
  })

  it('parses projects with no owner', () => {
    expect(parseNaturalLanguageObjectSearch('projects with no owner', nobody)).toMatchObject({
      recognized: true,
      kind: 'project',
      projectOwner: 'none',
    })
  })

  it('does not recognize non-semantic queries', () => {
    expect(parseNaturalLanguageObjectSearch('vendor security', nobody)).toMatchObject({ recognized: false, text: 'vendor security' })
  })

  it('a phrase naming tasks and notes takes the task kind', () => {
    expect(parseNaturalLanguageObjectSearch('notes and tasks about the launch', nobody)).toMatchObject({ recognized: true, kind: 'task' })
  })

  it('project has no list query', () => {
    expect(naturalSearchSpecFor('project')?.pattern.test('projects')).toBe(true)
    expect(naturalSearchSpecFor('project')?.rows).toBeUndefined()
    expect(naturalSearchSpecFor('task')?.rows).toBeTypeOf('function')
  })
})
