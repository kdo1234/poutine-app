import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createSqliteIndex, createWorkspaceIndex } from '../test/nodeSqliteIndex'
import { projectRecordFixture } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { inboxKnownReference } from './objectReferenceResolution'
import { chooseReferenceOverView, chosenReferenceId, referenceChoiceDraftValue } from './referenceChoosing'
import type { PersonRecord } from '../domain/types'

function person(id: string, firstName: string, lastName: string, extra: Partial<PersonRecord> = {}): PersonRecord {
  return recordWithDefaults('person', { id, firstName, lastName, createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z', pinned: false, ...extra })
}

async function projectsView() {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects: [
    projectRecordFixture({ id: 'project_garden_a', name: 'Garden' }),
    projectRecordFixture({ id: 'project_garden_b', name: 'Garden' }),
    projectRecordFixture({ id: 'project_zephyr', name: 'Zephyr Launch' }),
  ] })
  return testReadModelView(index)
}

describe('a non-interactive chooser resolves its text once, to an id or nothing (KIND-3)', () => {
  it('answers the one object a text names, and refuses to pick among same-name objects', async () => {
    const view = await projectsView()
    expect(chooseReferenceOverView(view, 'project', 'zephyr launch')).toEqual({ status: 'resolved', id: 'project_zephyr' })
    expect(chooseReferenceOverView(view, 'project', 'project_zephyr')).toEqual({ status: 'resolved', id: 'project_zephyr' })
    const garden = chooseReferenceOverView(view, 'project', 'Garden')
    expect(garden.status).toBe('ambiguous')
    expect(chosenReferenceId(garden)).toBe('')
    expect(chooseReferenceOverView(view, 'project', 'Nothing like it')).toEqual({ status: 'none' })
  })

  it('takes the one search match only in unique mode (a slash command\'s word)', async () => {
    const view = await projectsView()
    expect(chooseReferenceOverView(view, 'project', 'zeph')).toEqual({ status: 'none' })
    expect(chooseReferenceOverView(view, 'project', 'zeph', { mode: 'unique' })).toEqual({ status: 'resolved', id: 'project_zephyr' })
    expect(chooseReferenceOverView(view, 'project', 'gard', { mode: 'unique' }).status).toBe('ambiguous')
  })

  it('takes the closest title only in closest mode (dictation)', async () => {
    const view = await projectsView()
    expect(chooseReferenceOverView(view, 'project', 'zephyr lunch')).toEqual({ status: 'none' })
    expect(chooseReferenceOverView(view, 'project', 'zephyr lunch', { mode: 'closest' })).toEqual({ status: 'resolved', id: 'project_zephyr' })
  })

  it('answers a known object the vault may not hold yet, only for its own kind', async () => {
    const view = await projectsView()
    expect(chooseReferenceOverView(view, 'project', 'inbox', { known: [inboxKnownReference] })).toEqual({ status: 'resolved', id: inboxKnownReference.id })
    expect(chooseReferenceOverView(view, 'task', 'inbox', { known: [inboxKnownReference] })).toEqual({ status: 'none' })
  })

  it('resolves people through the one person resolver: me, exact names, never a silent pick', async () => {
    const people = [
      person('person_current', 'Riley', 'Example'),
      person('person_taylor', 'Taylor', 'Example', { emails: ['taylor@example.com'] }),
      person('person_casey01', 'Casey', 'Morgan'),
      person('person_casey02', 'Casey', 'Morgan'),
    ]
    const view = testReadModelView((await createWorkspaceIndex('/vault', [], [], people)).index)
    const options = { personRecords: people, currentUserId: 'person_current' }
    expect(chooseReferenceOverView(view, 'person', 'me', options)).toEqual({ status: 'resolved', id: 'person_current' })
    expect(chooseReferenceOverView(view, 'person', 'Taylor', options)).toEqual({ status: 'resolved', id: 'person_taylor' })
    expect(chooseReferenceOverView(view, 'person', 'taylor@example.com', options)).toEqual({ status: 'resolved', id: 'person_taylor' })
    expect(chosenReferenceId(chooseReferenceOverView(view, 'person', 'Casey Morgan', options))).toBe('')
    // Ambiguous stays ambiguous, so the caller can say several people match.
    expect(chooseReferenceOverView(view, 'person', 'Casey Morgan', options)).toEqual({ status: 'ambiguous', ids: ['person_casey01', 'person_casey02'] })
  })

  it('stores the id, or the text itself as unresolved — never a name matched later', async () => {
    const view = await projectsView()
    expect(referenceChoiceDraftValue(chooseReferenceOverView(view, 'project', 'Zephyr Launch'), 'Zephyr Launch')).toBe('project_zephyr')
    expect(referenceChoiceDraftValue(chooseReferenceOverView(view, 'project', 'Garden'), ' Garden ')).toBe('Garden')
  })

  it('answers nothing without a read model (fails closed)', () => {
    expect(chooseReferenceOverView(null, 'project', 'Zephyr Launch')).toEqual({ status: 'none' })
  })
})
