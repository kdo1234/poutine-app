import { recordWithDefaults } from '../domain/newRecord'
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { currentUserReferencePersonId } from '../domain/references'
import { useReferenceHelpers } from './useReferenceHelpers'
import { createWorkspaceIndex } from '../test/nodeSqliteIndex'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'

/** People come from the read model (READ-1, READ-5): the loaded records are only the freshest copies. */
async function indexOf(records: PersonRecord[]) {
  return testReadModelView((await createWorkspaceIndex('/vault', [], [], records)).index)
}
import type { PersonRecord } from '../domain/types'
import type { PersonSummary } from '../domain/kindTypes.generated'
import { at } from '../test/at';

const people: PersonRecord[] = [
  recordWithDefaults('person', {
    id: 'person_current',
    firstName: 'Riley',
    lastName: 'Example',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    pinned: false,
  }),
  recordWithDefaults('person', {
    id: 'person_taylor',
    firstName: 'Taylor',
    lastName: 'Example',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    pinned: false,
  }),
]

const dudeSummary: PersonSummary = {
  kind: 'person',
  id: 'person_dude',
  title: 'Dude',
  firstName: 'Dude',
  lastName: '',
  favorite: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  path: 'person/person_dude.toml',
  pinned: false,
  archived: false,
  fields: {},
}

describe('useReferenceHelpers', () => {
  it('resolves me and i to the current person from settings', () => {
    expect(currentUserReferencePersonId('me', 'person_current')).toBe('person_current')
    expect(currentUserReferencePersonId(' I ', 'person_current')).toBe('person_current')
    expect(currentUserReferencePersonId('me', '')).toBe('')
  })

  it('never turns a name into a person id (KIND-3): personCurrentId takes ids only', async () => {
    const readModelView = await indexOf(people)
    const { result } = renderHook(() => useReferenceHelpers({
      personRecords: people,
      readModelView,
      projectRecords: [],
      currentUserId: 'person_current',
    }))

    expect(result.current.personCurrentId('person_taylor')).toBe('person_taylor')
    expect(result.current.personCurrentId('Taylor')).toBe('')
    expect(result.current.personCurrentId('me')).toBe('')
    expect(result.current.personCurrentId('Taylor Example')).toBe('')
  })

  it('resolves and labels people from sqlite summaries when full person records are not loaded', () => {
    const { result } = renderHook(() => useReferenceHelpers({
      personRecords: [],
      projectRecords: [],
      currentUserId: '',
      personSummaryForId: (id) => id === dudeSummary.id ? dudeSummary : null,
      listPersonSummaries: (query) => query.toLocaleLowerCase().includes('dude') ? [dudeSummary] : [],
    }))

    expect(result.current.personReferenceLabel('person_dude')).toBe('Dude')
    expect(result.current.personCurrentId('person_dude')).toBe('person_dude')
    expect(result.current.previewPersonNames(['person_dude'])).toEqual(['Dude'])
  })

  it('labels same-name people apart (display only: the reference is the id)', async () => {
    const record = (id: string, firstName: string, lastName: string, extra: Partial<PersonRecord> = {}): PersonRecord => (recordWithDefaults('person', {
      id, firstName, lastName, createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z', pinned: false, ...extra,
    }))
    const jordanA = record('person_jordan01', 'Casey', 'Morgan', { emails: ['casey@a.example'] })
    const jordanB = record('person_jordan02', 'Casey', 'Morgan')
    const alexA = record('person_alex0001', 'Alex', 'Kim')
    const alexB = record('person_alex0002', 'Alex', 'Smith')
    const readModelView = await indexOf([jordanA, jordanB, alexA, alexB])
    const { result } = renderHook(() => useReferenceHelpers({
      personRecords: [jordanA, jordanB, alexA, alexB],
      readModelView,
      projectRecords: [],
      currentUserId: '',
    }))

    expect(result.current.personReferenceLabel('person_jordan01')).toBe('Casey Morgan <casey@a.example>')
    expect(result.current.personReferenceLabel('person_jordan02')).toBe('Casey Morgan (person_jordan02)')
    expect(result.current.personReferenceLabel('person_alex0001')).toBe('Alex Kim')
    expect(result.current.personCurrentId('person_jordan02')).toBe('person_jordan02')
  })

  it('follows a merged-away id to its survivor', async () => {
    const survivor: PersonRecord = { ...at(people, 1), emails: ['taylor@example.com'], mergedIds: ['person_taylor_old'] }
    const readModelView = await indexOf([at(people, 0), survivor])
    const { result } = renderHook(() => useReferenceHelpers({
      personRecords: [at(people, 0), survivor],
      readModelView,
      projectRecords: [],
      currentUserId: '',
    }))

    expect(result.current.personCurrentId('person_taylor_old')).toBe('person_taylor')
    expect(result.current.personReferenceLabel('person_taylor_old')).toBe('Taylor Example')
  })

  it('keeps an id the index has not seen yet (it may lag a sync)', () => {
    const { result } = renderHook(() => useReferenceHelpers({
      personRecords: people,
      projectRecords: [],
      currentUserId: '',
    }))

    expect(result.current.personCurrentId('person_nobody00')).toBe('person_nobody00')
    expect(result.current.personCurrentId('Ghost Person')).toBe('')
  })

  it('never labels people from loaded records alone when the read model cannot answer (READ-5)', () => {
    const { result } = renderHook(() => useReferenceHelpers({
      personRecords: people,
      readModelView: fakeReadModelView({ personNameMatches: () => { throw new Error('database closed') }, personCandidatesByIds: () => { throw new Error('database closed') } }),
      projectRecords: [],
      currentUserId: '',
    }))
    expect(result.current.personCurrentId('Taylor')).toBe('')
  })
})
