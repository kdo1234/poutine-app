// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => [] as string[])
vi.mock('../services/logger', async () => {
  const actual = await vi.importActual<typeof import('../services/logger')>('../services/logger')
  return { ...actual, logRuntimeError: (event: string) => { logged.push(event) } }
})
import type { TeamRecord, WorkspaceObject } from '../domain/types'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { fakeObjectRepository } from '../test/fakeObjectRepository'
import { personRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'
import { loadObjectReferrerObjects, settleWritesForReferrers } from './objectReferrerObjects'

const team: TeamRecord = {
  id: 'team_core', name: 'Core', description: '', members: ['person_bea'], leads: [], subteams: [],
  createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-01T10:00:00.000Z', pinned: false, archived: false,
} as TeamRecord
const objects: WorkspaceObject[] = [
  personRecordFixture({ id: 'person_bea', firstName: 'Bea' }),
  taskRecordFixture({ id: 'task_1', assignees: ['person_bea'] }),
  taskRecordFixture({ id: 'task_2', assignees: [] }),
  team,
]

async function indexed() {
  const index = await createSqliteIndex()
  index.indexWorkspace([], [], objects, '/vault')
  return testReadModelReader(index)
}

describe('loadObjectReferrerObjects', () => {
  it('finds a person\'s referrers of every kind through the read model, including ones not loaded in memory', async () => {
    const repository = fakeObjectRepository(objects)
    const referrers = await loadObjectReferrerObjects(await indexed(), repository.getObjectResult, ['person_bea'])

    expect(referrers?.map((object) => object.id).sort()).toEqual(['task_1', 'team_core'])
    expect(repository.getObjectResult.mock.calls.map((call) => call[1])).not.toContain('person_bea')
  })

  it('reports unknown (null) when the read model is unavailable', async () => {
    expect(await loadObjectReferrerObjects(null, fakeObjectRepository(objects).getObjectResult, ['person_bea'])).toBeNull()
    expect(await loadObjectReferrerObjects(fakeReadModelReader({}), fakeObjectRepository(objects).getObjectResult, ['person_bea'])).toBeNull()
    expect(await loadObjectReferrerObjects(testReadModelReader(null), fakeObjectRepository(objects).getObjectResult, ['person_bea'])).toBeNull()
  })

  // READ-2: a merge or delete-unlink must not run over a referrer it could not read.
  it('fails closed (null) when a referrer file is unreadable, invalid or absent', async () => {
    const index = await indexed()
    expect(await loadObjectReferrerObjects(index, fakeObjectRepository(objects, { unparseable: ['task_1'] }).getObjectResult, ['person_bea'])).toBeNull()
    expect(await loadObjectReferrerObjects(index, fakeObjectRepository(objects.filter((object) => object.id !== 'team_core')).getObjectResult, ['person_bea'])).toBeNull()
    expect(await loadObjectReferrerObjects(index, fakeObjectRepository(objects, { platformApi: false }).getObjectResult, ['person_bea'])).toBeNull()
  })

  it('logs an index or file failure and still answers null (READ-2)', async () => {
    const throwing = { query: async () => { throw new Error('down') } }
    expect(await loadObjectReferrerObjects(throwing as never, fakeObjectRepository(objects).getObjectResult, ['person_bea'])).toBeNull()
    expect(logged).toContain('index.referrers_query_failed')
    const load = async () => { throw new Error('unreadable') }
    expect(await loadObjectReferrerObjects(await indexed(), load as never, ['person_bea'])).toBeNull()
    expect(logged).toContain('vault.referrer_load_failed')
  })

  it('skips only a referrer the repository reports missing', async () => {
    const referrers = await loadObjectReferrerObjects(await indexed(), fakeObjectRepository(objects, { missingIds: ['team_core'] }).getObjectResult, ['person_bea'])
    expect(referrers?.map((object) => object.id)).toEqual(['task_1'])
  })
})

describe('settleWritesForReferrers', () => {
  it('saves the dirty edits, then flushes the writes, then waits for the index', async () => {
    const order: string[] = []
    const settled = await settleWritesForReferrers({
      saveAllDirty: async () => { order.push('save') },
      flushVaultWrites: async () => { order.push('flush') },
      vaultPath: '/no/such/vault',
    })
    expect(order).toEqual(['save', 'flush'])
    expect(typeof settled).toBe('boolean')
  })
})
