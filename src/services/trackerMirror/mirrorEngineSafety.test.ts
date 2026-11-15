import { HttpError } from '../../domain/httpClient'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockTrackerServer, type MockTrackerServer } from '../../test/mockTracker/mockTrackerServer'
import { createMirrorMemoryWorld, mirrorTestLink, mirrorTestTask, type MirrorMemoryWorld } from '../../test/mirrorMemoryWorld'
import { createMockTrackerConnector } from './mockTrackerConnector'
import { fetchTrackerTransport } from './trackerHttp'
import type { TaskRecord } from '../../domain/types'
import { noMirrorTeams, type MirrorCreateAttemptStore } from '../../domain/trackerMirror/mirrorPorts'
import { mirrorCursorMarginMs, runMirrorLink, type MirrorRunContext } from '../../domain/trackerMirror/mirrorEngine'
import { mirrorTaskIdForExternal } from '../../domain/trackerMirror/mirrorPoutineFields'
import type { MirrorLink, TrackerConnector } from '../../domain/trackerMirror/mirrorTypes'
import { at } from '../../test/at';

/**
 * The mirror never archives or overwrites on a guess (docs/tracker-mirror.md "A run",
 * "Deletes"): a task this link has not mirrored is adopted or skipped, never archived; an
 * unreadable task file is not "deleted"; an item a listing left out is read by id before
 * anything is archived; an incremental push reads the item first; a create is looked up by
 * its marker before it is sent again.
 */
const projectId = 'project_alpha'
let server: MockTrackerServer
let world: MirrorMemoryWorld
let clock: number

const link = (overrides: Partial<MirrorLink> = {}) => mirrorTestLink(server.url, overrides)
const task = mirrorTestTask

function mockConnector(): TrackerConnector {
  return createMockTrackerConnector(fetchTrackerTransport(server.url, server.token), { sleep: () => Promise.resolve() })
}

function context(overrides: Partial<MirrorRunContext> = {}): MirrorRunContext {
  return {
    link: link(),
    connector: mockConnector(),
    tasks: world.taskStore,
    people: world.peoplePort({ now: () => new Date(clock) }),
    teams: noMirrorTeams,
    inbox: world.inbox,
    records: world.records,
    now: () => new Date((clock += 1000)),
    ...overrides,
  }
}

const archiveRequests = () => server.requestLog().filter((entry) => entry.method === 'POST' && entry.path.endsWith('/archive'))
const createRequests = () => server.requestLog().filter((entry) => entry.method === 'POST' && entry.path.endsWith('/items'))

function memoryAttempts(): MirrorCreateAttemptStore & { saved: Record<string, string>; saves: number } {
  const store = {
    saved: {} as Record<string, string>,
    saves: 0,
    load: () => Promise.resolve({ ...store.saved }),
    save: (_linkId: string, attempts: Record<string, string>) => {
      store.saves += 1
      store.saved = { ...attempts }
      return Promise.resolve()
    },
  }
  return store
}

beforeEach(async () => {
  // The tracker's clock is near this device's (a create is looked up from a day before its attempt).
  server = await startMockTrackerServer({ clockStart: '2026-09-27T09:00:00.000Z' })
  world = createMirrorMemoryWorld()
  clock = Date.parse('2026-09-27T10:00:00.000Z')
})

afterEach(async () => {
  await server.close()
})

describe('mirror adoption never archives a task this link has not mirrored', () => {
  it('re-linking the tracker project to another Poutine project moves its tasks there; nothing is archived', async () => {
    server.seedItem({ title: 'from tracker' })
    world.tasks.set('task_local', task('task_local'))
    await runMirrorLink(context())
    // Unlink (records dropped), then link the same tracker project to project_beta.
    world.savedRecords = []
    server.clearRequestLog()
    const summary = await runMirrorLink(context({ link: link({ id: 'mirror_two', poutineProjectId: 'project_beta' }) }))

    expect(summary.itemErrors).toEqual([])
    expect(archiveRequests()).toEqual([])
    expect(server.items().every((item) => !item.archived)).toBe(true)
    expect([...world.tasks.values()].map((record) => [record.projectId, record.archived === true])).toEqual([['project_beta', false], ['project_beta', false]])
    expect(world.savedRecords.every((record) => !record.localGone)).toBe(true)
    expect(summary.counts).toMatchObject({ createdLocal: 0, createdRemote: 0, archivedRemote: 0 })
  })

  it('two links on one tracker project: the second skips tasks the first mirrors, and archives none', async () => {
    const remote = server.seedItem({ title: 'shared' })
    world.tasks.set('task_local', task('task_local'))
    await runMirrorLink(context())
    const firstRecords = world.savedRecords
    world.savedRecords = []
    server.clearRequestLog()
    const summary = await runMirrorLink(context({
      link: link({ id: 'mirror_two', poutineProjectId: 'project_beta' }),
      otherLinkedProjectIds: new Set([projectId]),
    }))

    expect(archiveRequests()).toEqual([])
    expect(summary.itemErrors).toHaveLength(2)
    expect(summary.itemErrors.join(' ')).toMatch(/another tracker link/)
    expect(world.tasks.get(mirrorTaskIdForExternal(link(), remote.id))).toMatchObject({ projectId })
    expect(world.tasks.get(mirrorTaskIdForExternal(link(), remote.id))?.archived).toBeFalsy()
    expect(world.tasks.get('task_local')).toMatchObject({ projectId })
    expect(world.savedRecords).toEqual([])
    expect(firstRecords).toHaveLength(2)
  })

  it('another vault on the same tracker project imports its items (markers of tasks it does not have) instead of archiving them', async () => {
    // Vault A created this item from its task; this vault has no such task.
    const remote = server.seedItem({ title: 'made in vault A', externalRef: 'task_from_vault_a' })
    const summary = await runMirrorLink(context())

    expect(archiveRequests()).toEqual([])
    expect(server.item(remote.id)?.archived).toBe(false)
    const imported = world.tasks.get(mirrorTaskIdForExternal(link(), remote.id))
    expect(imported).toMatchObject({ name: 'made in vault A', projectId })
    expect(summary.counts).toMatchObject({ createdLocal: 1, archivedRemote: 0 })
    // And it settles: the next run changes nothing.
    server.clearRequestLog()
    const again = await runMirrorLink(context())
    expect(again.counts).toMatchObject({ createdLocal: 0, archivedRemote: 0, archivedLocal: 0, updatedRemote: 0 })
    expect(server.requestLog().filter((entry) => entry.method !== 'GET')).toEqual([])
  })
})

describe('an unreadable task file is never "deleted" (READ-2)', () => {
  it('skips the pair for the run: no archive on the tracker, the record kept, an item error', async () => {
    world.tasks.set('task_local', task('task_local'))
    await runMirrorLink(context())
    const records = structuredClone(world.savedRecords)
    server.clearRequestLog()
    const unreadable = {
      ...world.taskStore,
      listProjectTasks: (id: string) => world.taskStore.listProjectTasks(id).then((tasks) => tasks.filter((record) => record.id !== 'task_local')),
      readTask: (id: string) => (id === 'task_local' ? Promise.reject(new Error('task/task_local.toml could not be read')) : world.taskStore.readTask(id)),
    }
    const summary = await runMirrorLink(context({ tasks: unreadable }))

    expect(summary.itemErrors.join(' ')).toMatch(/could not be read/)
    expect(server.requestLog().filter((entry) => entry.method !== 'GET')).toEqual([])
    expect(world.savedRecords).toEqual(records)
    // Readable again: the pair mirrors as before.
    const next = await runMirrorLink(context())
    expect(next.counts.archivedRemote).toBe(0)
  })
})

describe('an item a full listing leaves out is read by id before anything is archived', () => {
  it('an item outside the scope for a while is kept on both sides and comes back without writes', async () => {
    const remote = server.seedItem({ title: 'sometimes filtered' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    server.setOutOfScope(remote.id, true)
    server.clearRequestLog()
    const hidden = await runMirrorLink(context())
    expect(hidden.counts).toMatchObject({ archivedLocal: 0, archivedRemote: 0 })
    expect(world.tasks.get(id)?.archived).toBeFalsy()

    server.setOutOfScope(remote.id, false)
    const back = await runMirrorLink(context())
    expect(back.counts).toMatchObject({ archivedLocal: 0, archivedRemote: 0 })
    expect(server.item(remote.id)?.archived).toBe(false)
    expect(archiveRequests()).toEqual([])
  })

  it('a Poutine-created item that falls outside the filter keeps mirroring by its record', async () => {
    world.tasks.set('task_local', task('task_local', { name: 'mine' }))
    await runMirrorLink(context())
    const created = server.items().find((item) => item.externalRef === 'task_local')
    if (!created) throw new Error('not created')
    server.setOutOfScope(created.id, true)
    world.tasks.set('task_local', { ...world.tasks.get('task_local') as TaskRecord, name: 'mine, renamed' })
    const summary = await runMirrorLink(context())
    expect(summary.counts).toMatchObject({ archivedLocal: 0, updatedRemote: 1 })
    expect(server.item(created.id)).toMatchObject({ title: 'mine, renamed', archived: false })
    expect(world.tasks.get('task_local')?.archived).toBeFalsy()
  })

  it('a deleted item still archives its task', async () => {
    const remote = server.seedItem({ title: 'deleted on the tracker' })
    await runMirrorLink(context())
    server.deleteItem(remote.id)
    const summary = await runMirrorLink(context())
    expect(summary.counts.archivedLocal).toBe(1)
    expect(world.tasks.get(mirrorTaskIdForExternal(link(), remote.id))?.archived).toBe(true)
  })

  it('a pair an earlier build marked gone is restored when the item shows up again (never archived on the tracker)', async () => {
    const remote = server.seedItem({ title: 'came back' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    // What a run of an earlier build left after one listing missed the item.
    world.tasks.set(id, { ...world.tasks.get(id) as TaskRecord, archived: true })
    world.savedRecords = world.savedRecords.map((record) => ({ ...record, remoteGone: true, base: { ...record.base, archived: true } }))
    server.clearRequestLog()
    const summary = await runMirrorLink(context())

    expect(archiveRequests()).toEqual([])
    expect(server.item(remote.id)?.archived).toBe(false)
    expect(world.tasks.get(id)?.archived).toBe(false)
    expect(at(world.savedRecords, 0).remoteGone).toBeUndefined()
    expect(summary.counts).toMatchObject({ updatedLocal: 1, archivedRemote: 0 })
  })
})

describe('incremental runs never push over a tracker edit they did not list', () => {
  it('a tracker edit made while the run was listing is listed by the next incremental run', async () => {
    server.setPageSize(1)
    const first = server.seedItem({ title: 'x, before' })
    const second = server.seedItem({ title: 'y, before' })
    await runMirrorLink(context())
    // The tracker edits x right after the run listed it, then y (listed on the next page).
    const real = mockConnector()
    let pages = 0
    const editing: TrackerConnector = {
      ...real,
      listItems: async (target, request) => {
        const page = await real.listItems(target, request)
        pages += 1
        if (pages === 1) {
          server.editItem(first.id, { title: 'x, edited during the run' })
          server.editItem(second.id, { title: 'y, edited during the run' })
        }
        return page
      },
    }
    const during = await runMirrorLink(context({ connector: editing }))
    await runMirrorLink(context({ since: during.remoteCursor }))

    expect(world.tasks.get(mirrorTaskIdForExternal(link(), first.id))?.name).toBe('x, edited during the run')
    expect(world.tasks.get(mirrorTaskIdForExternal(link(), second.id))?.name).toBe('y, edited during the run')
  })

  it('the cursor is the latest stamp listed less the run and a margin', async () => {
    const remote = server.seedItem({ title: 'stamped' })
    const summary = await runMirrorLink(context())
    const listed = server.item(remote.id)?.updated ?? ''
    expect(Date.parse(summary.remoteCursor ?? '')).toBeLessThanOrEqual(Date.parse(listed) - mirrorCursorMarginMs)
  })

  it('reads an unlisted item before pushing a local edit: a tracker edit of the same field is a clash, not overwritten', async () => {
    const remote = server.seedItem({ title: 'base' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    server.editItem(remote.id, { title: 'tracker side' })
    world.tasks.set(id, { ...world.tasks.get(id) as TaskRecord, name: 'poutine side' })
    // A cursor past the tracker edit (it was missed by the listing).
    const summary = await runMirrorLink(context({ since: '2099-01-01T00:00:00.000Z' }))

    expect(server.item(remote.id)?.title).toBe('tracker side')
    expect(summary.counts.conflicts).toBe(1)
  })

  it('an incremental run with no local edit reads nothing it was not listed', async () => {
    server.seedItem({ title: 'quiet' })
    await runMirrorLink(context())
    server.clearRequestLog()
    await runMirrorLink(context({ since: '2099-01-01T00:00:00.000Z' }))
    expect(server.requestLog().filter((entry) => entry.path.startsWith('/api/items/'))).toEqual([])
  })
})

describe('a create is looked up by its marker before it is sent again', () => {
  it('a create whose answer was lost is adopted by the next run, even outside the scope (no duplicate)', async () => {
    world.tasks.set('task_local', task('task_local', { name: 'lost answer' }))
    const attempts = memoryAttempts()
    const real = mockConnector()
    const losing: TrackerConnector = {
      ...real,
      createItem: async (target, fields, taskId) => {
        const created = await real.createItem(target, fields, taskId)
        server.setOutOfScope(created.externalId, true) // e.g. outside the link's JQL
        throw new HttpError('network', 'POST /items failed: socket hang up')
      },
    }
    const failed = await runMirrorLink(context({ connector: losing, createAttempts: attempts }))
    expect(failed.errorCode).toBe('network')
    expect(attempts.saved).toHaveProperty('task_local')

    const summary = await runMirrorLink(context({ createAttempts: attempts }))
    expect(summary.error).toBeUndefined()
    expect(server.items()).toHaveLength(1)
    expect(world.savedRecords.map((record) => record.taskId)).toEqual(['task_local'])
    expect(attempts.saved).toEqual({})
  })

  it('records every create before the first is sent (a run killed mid-create is looked up next time)', async () => {
    world.tasks.set('task_a', task('task_a'))
    world.tasks.set('task_b', task('task_b'))
    const attempts = memoryAttempts()
    const real = mockConnector()
    const seen: Array<Record<string, string>> = []
    const watching: TrackerConnector = {
      ...real,
      createItem: (target, fields, taskId) => {
        seen.push({ ...attempts.saved })
        return real.createItem(target, fields, taskId)
      },
    }
    await runMirrorLink(context({ connector: watching, createAttempts: attempts }))
    expect(seen).toHaveLength(2)
    for (const snapshot of seen) expect(Object.keys(snapshot).sort()).toEqual(['task_a', 'task_b'])
    expect(attempts.saved).toEqual({})
    expect(createRequests()).toHaveLength(2)
  })

  it('creates nothing while the creates in flight cannot be read (READ-2)', async () => {
    world.tasks.set('task_local', task('task_local'))
    const summary = await runMirrorLink(context({
      createAttempts: { load: () => Promise.reject(new Error('EACCES')), save: () => Promise.reject(new Error('must not save')) },
    }))
    expect(createRequests()).toEqual([])
    expect(summary.itemErrors.join(' ')).toMatch(/creates in flight could not be read/)
  })
})
