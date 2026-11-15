// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { resolvePersonReference } from '../domain/personResolver'
import { countOtherPeopleNamed, makePersonDirectory, personReferenceLabelFor } from './personDirectory'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture } from '../test/recordFixtures'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import type { ReadModelOpName } from '../services/readModel/client/ops'
import type { ReadModelView } from '../services/readModel/client/types'

async function peopleIndex() {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({
    root: '',
    objects: [
      personRecordFixture({ id: 'person_a', firstName: 'Casey', lastName: 'Morgan', emails: ['casey@a.test'] }),
      personRecordFixture({ id: 'person_b', firstName: 'casey', lastName: 'MORGAN' }),
      personRecordFixture({ id: 'person_c', firstName: 'Cásey', lastName: 'Morgan' }),
      personRecordFixture({ id: 'person_d', firstName: 'Taylor', lastName: '' }),
      personRecordFixture({ id: 'person_e', firstName: 'Robin', lastName: 'Stone', emails: ['robin@stone.test'] }),
    ],
  })
  return index
}

/** The view, recording which operations the directory asked. */
function recordingView(view: ReadModelView, asked: ReadModelOpName[]): ReadModelView {
  const wrap = (inner: ReadModelView): ReadModelView => ({
    scope: inner.scope,
    read: (op, args, scope) => {
      asked.push(op)
      return inner.read(op, args, scope)
    },
    state: (op, args, scope) => {
      asked.push(op)
      return inner.state(op, args, scope)
    },
    withScope: (scope) => wrap(inner.withScope(scope)),
  })
  return wrap(view)
}

describe('countOtherPeopleNamed', () => {
  it('counts the other people whose folded full name matches, never the person itself', async () => {
    const index = testReadModelView(await peopleIndex())
    expect(countOtherPeopleNamed(index, 'person_a', 'Casey Morgan')).toBe(2)
    expect(countOtherPeopleNamed(index, 'person_d', 'Taylor')).toBe(0)
    expect(countOtherPeopleNamed(index, '', ' taylor ')).toBe(1)
  })

  it('is 0 without a name or a read model', async () => {
    const index = testReadModelView(await peopleIndex())
    expect(countOtherPeopleNamed(index, 'person_a', '  ')).toBe(0)
    expect(countOtherPeopleNamed(null, 'person_a', 'Casey Morgan')).toBe(0)
  })
})

describe('makePersonDirectory (bounded read-model lookups)', () => {
  it('resolves names, ids, emails and same-name people without reading the whole person table', async () => {
    const asked: ReadModelOpName[] = []
    const view = recordingView(testReadModelView(await peopleIndex()), asked)
    const directory = makePersonDirectory({ personRecords: [], readModel: view })
    expect(resolvePersonReference('robin stone', { directory })).toEqual({ status: 'resolved', id: 'person_e', via: 'name' })
    expect(resolvePersonReference('Rob', { directory })).toEqual({ status: 'resolved', id: 'person_e', via: 'prefix' })
    expect(resolvePersonReference('Robim', { directory })).toEqual({ status: 'resolved', id: 'person_e', via: 'fuzzy' })
    expect(resolvePersonReference('casey morgan', { directory })).toEqual({ status: 'ambiguous', ids: ['person_a', 'person_b', 'person_c'], via: 'name' })
    expect(resolvePersonReference('robin@stone.test', { directory })).toEqual({ status: 'resolved', id: 'person_e', via: 'email' })
    expect(directory.byId('person_e')?.emails).toEqual(['robin@stone.test'])
    expect(directory.byId('person_missing')).toBeNull()
    expect(directory.sharesNameWithAnother('person_a')).toBe(true)
    expect(directory.sharesNameWithAnother('person_e')).toBe(false)
    expect(personReferenceLabelFor(directory.byId('person_a')!, true)).toBe('Casey Morgan <casey@a.test>')
    expect(new Set(asked)).toEqual(new Set(['personNameMatches', 'personIdsForEmail', 'personCandidatesByIds', 'personFullNameHolders']))
  })

  it('lets a loaded person (an unsaved edit) override the index answer for its id, but never be the search source', async () => {
    const view = testReadModelView(await peopleIndex())
    const renamed = personRecordFixture({ id: 'person_e', firstName: 'Robin', lastName: 'Stone-Ng' })
    const loadedOnly = personRecordFixture({ id: 'person_loaded', firstName: 'Quinn', lastName: 'Other' })
    const directory = makePersonDirectory({ personRecords: [renamed, loadedOnly], readModel: view })
    expect(directory.byId('person_e')?.lastName).toBe('Stone-Ng')
    expect(directory.byId('person_loaded')?.firstName).toBe('Quinn')
    // The index finds Robin by the indexed name; the answer carries the loaded record.
    expect(directory.nameCandidates('Robin').map((person) => [person.id, person.lastName])).toEqual([['person_e', 'Stone-Ng']])
    // A loaded-only person is not searched (the index has not seen it yet).
    expect(resolvePersonReference('Quinn', { directory })).toEqual({ status: 'none' })
  })

  it('answers nothing and reports unavailable when the read model cannot answer (READ-5)', () => {
    const closed = () => { throw new Error('closed') }
    const directory = makePersonDirectory({ personRecords: [], readModel: fakeReadModelView({ personNameMatches: closed, personCandidatesByIds: closed, personFullNameHolders: closed }) })
    expect(resolvePersonReference('Robin', { directory })).toEqual({ status: 'none' })
    expect(directory.unavailableMessage()).not.toBe('')
    expect(directory.sharesNameWithAnother('person_e')).toBe(false)
  })
})
