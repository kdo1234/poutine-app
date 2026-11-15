import { recordWithDefaults } from '../../domain/newRecord'
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockTrackerServer, type MockTrackerServer, type MockTrackerUser } from '../../test/mockTracker/mockTrackerServer'
import { createMockTrackerConnector } from './mockTrackerConnector'
import { fetchTrackerTransport } from './trackerHttp'
import { personDirectoryFromCandidates } from '../../domain/personResolver'
import type { PersonRecord, TaskRecord } from '../../domain/types'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory, noMirrorTeams } from '../../domain/trackerMirror/mirrorPorts'
import type { MirrorConflictInbox, MirrorRecordStore, MirrorTaskStore, MirrorTeamPort } from '../../domain/trackerMirror/mirrorPorts'
import { buildMirrorClashConflict, type MirrorClashConflict } from '../../domain/trackerMirror/mirrorConflicts'
import { mirrorOthersChangeGraceMs, runMirrorLink, type MirrorRunContext } from '../../domain/trackerMirror/mirrorEngine'
import { mirrorTaskIdForExternal } from '../../domain/trackerMirror/mirrorPoutineFields'
import type { MirrorLink, MirrorRecord, TrackerConnector } from '../../domain/trackerMirror/mirrorTypes'
import { at } from '../../test/at';

const projectId = 'project_alpha'
let server: MockTrackerServer
let tasks: Map<string, TaskRecord>
let people: PersonRecord[]
let savedRecords: MirrorRecord[]
let recordSaves: number
let persistRecords: boolean
let conflicts: Map<string, MirrorClashConflict>
let taskWrites: number
let clock: number

function link(overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_one',
    tracker: 'mock',
    siteUrl: server.url,
    external: { projectKey: 'MOCK' },
    poutineProjectId: projectId,
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id,
    name: id,
    status: 'new',
    assignees: [],
    urgent: false,
    projectId,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  })
}

/** A MirrorTeamPort test double matching src/app/trackerMirrorPorts.ts'
 *  createReadModelMirrorTeamPort (T1 wiring): name match, case-insensitive;
 *  an unrecognized external team is left unmapped; a matched external ref
 *  is remembered for externalForTeam within the run, falling back to a
 *  `known` map (as if loaded from a previous run's persisted cache). */
function nameMatchTeams(rows: Array<{ id: string; title: string }>, known: Record<string, { externalId: string; name?: string }> = {}): MirrorTeamPort {
  const learned = new Map<string, { externalId: string; name?: string }>()
  return {
    isTeamId: (id) => id.startsWith('team_'),
    teamForExternal: (_link, ref) => {
      const name = (ref.name ?? '').trim().toLowerCase()
      if (!name) return null
      const row = rows.find((candidate) => candidate.title.trim().toLowerCase() === name)
      if (!row) return null
      learned.set(row.id, { externalId: ref.externalId, ...(ref.name ? { name: ref.name } : {}) })
      return row.id
    },
    externalForTeam: (_link, teamId) => learned.get(teamId) ?? known[teamId] ?? null,
  }
}

const taskStore: MirrorTaskStore = {
  listProjectTasks: (id) => Promise.resolve([...tasks.values()].filter((candidate) => candidate.projectId === id).map((candidate) => ({ ...candidate }))),
  readTask: (id) => Promise.resolve(tasks.has(id) ? { ...tasks.get(id) as TaskRecord } : null),
  createTask: (record) => {
    taskWrites += 1
    tasks.set(record.id, { ...record })
    return Promise.resolve()
  },
  patchTask: (id, patch) => {
    taskWrites += 1
    const current = tasks.get(id)
    if (!current) return Promise.reject(new Error(`missing ${id}`))
    tasks.set(id, { ...current, ...patch })
    return Promise.resolve()
  },
}

const recordStore: MirrorRecordStore = {
  load: () => Promise.resolve(savedRecords.map((record) => structuredClone(record))),
  save: (_linkId, records) => {
    if (!persistRecords) return Promise.resolve()
    recordSaves += 1
    savedRecords = records.map((record) => structuredClone(record))
    return Promise.resolve()
  },
}

const inbox: MirrorConflictInbox = {
  openConflictIds: () => Promise.resolve(new Set(conflicts.keys())),
  record: (conflict) => {
    conflicts.set(conflict.id, conflict)
    return Promise.resolve()
  },
}

function context(overrides: Partial<MirrorRunContext> = {}): MirrorRunContext {
  return {
    link: link(),
    connector: createMockTrackerConnector(fetchTrackerTransport(server.url, server.token), { sleep: () => Promise.resolve() }),
    tasks: taskStore,
    people: createMirrorPeoplePort({
      people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates(people)),
      createPerson: (person) => {
        people.push(person)
        return Promise.resolve()
      },
      vaultId: 'vault_test',
      now: () => new Date(clock),
    }),
    teams: noMirrorTeams,
    inbox,
    records: recordStore,
    now: () => new Date((clock += 1000)),
    ...overrides,
  }
}

function writeRequests() {
  return server.requestLog().filter((entry) => entry.method !== 'GET')
}

beforeEach(async () => {
  server = await startMockTrackerServer({
    users: [
      { accountId: 'acct-ana', email: 'ana@example.com', name: 'Ana Silva' },
      { accountId: 'acct-bo', email: 'bo@example.com', name: 'Bo Chen' },
    ],
  })
  tasks = new Map()
  people = [recordWithDefaults('person', { id: 'person_ana', firstName: 'Ana', lastName: 'Silva', emails: ['ana@example.com'], primaryEmail: 'ana@example.com', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })]
  savedRecords = []
  recordSaves = 0
  persistRecords = true
  conflicts = new Map()
  taskWrites = 0
  clock = Date.parse('2026-09-27T10:00:00.000Z')
})

afterEach(async () => {
  await server.close()
})

describe('runMirrorLink — unreadable records (READ-2)', () => {
  it('stops the run when the records cannot be read, so nothing is created on the tracker again', async () => {
    tasks.set('task_local', task('task_local', { name: 'Already mirrored' }))
    const summary = await runMirrorLink(context({
      records: { load: () => Promise.reject(new Error('EACCES: permission denied')), save: () => Promise.reject(new Error('must not save')) },
    }))

    expect(summary.error).toMatch(/records could not be read/)
    expect(writeRequests()).toEqual([])
    expect(taskWrites).toBe(0)
  })
})

describe('runMirrorLink — create both ways', () => {
  it('imports tracker items as tasks and pushes project tasks to the tracker', async () => {
    const remote = server.seedItem({ title: 'From Jira-ish', status: 'in_progress', priority: 'high', dueDate: '2026-10-02', assignees: [{ accountId: 'acct-ana', email: 'ana@example.com', name: 'Ana Silva' }] })
    tasks.set('task_local', task('task_local', { name: 'From Poutine', status: 'open', assignees: ['person_ana'], dueDate: '2026-10-05' }))
    tasks.set('task_elsewhere', task('task_elsewhere', { projectId: 'project_other' }))
    tasks.set('task_archived', task('task_archived', { archived: true }))

    const summary = await runMirrorLink(context())

    expect(summary.error).toBeUndefined()
    expect(summary.counts).toMatchObject({ createdLocal: 1, createdRemote: 1 })
    const importedId = mirrorTaskIdForExternal(link(), remote.id)
    expect(tasks.get(importedId)).toMatchObject({ name: 'From Jira-ish', status: 'open', urgent: true, dueDate: '2026-10-02', assignees: ['person_ana'], projectId })
    const pushed = server.items().find((item) => item.externalRef === 'task_local')
    expect(pushed).toMatchObject({ title: 'From Poutine', status: 'in_progress', dueDate: '2026-10-05' })
    expect(pushed?.assignees.filter((assignee): assignee is MockTrackerUser => !('kind' in assignee)).map((user) => user.email)).toEqual(['ana@example.com'])
    expect(server.items()).toHaveLength(2)
    expect(savedRecords.map((record) => record.taskId).sort()).toEqual([importedId, 'task_local'].sort())
  })

  it('turns an unknown tracker user into an email-keyed person', async () => {
    server.seedItem({ title: 'Bo task', assignees: [{ accountId: 'acct-bo', email: 'bo@example.com', name: 'Bo Chen' }] })
    await runMirrorLink(context())
    const bo = people.find((person) => person.emails?.includes('bo@example.com'))
    expect(bo).toMatchObject({ firstName: 'Bo', lastName: 'Chen', primaryEmail: 'bo@example.com' })
    expect(bo?.id.startsWith('person_e_')).toBe(true)
    const imported = [...tasks.values()].find((candidate) => candidate.name === 'Bo task')
    expect(imported?.assignees).toEqual([bo?.id])
  })
})

describe('runMirrorLink — idempotent polling', () => {
  it('writes nothing on either side when nothing changed', async () => {
    server.seedItem({ title: 'Remote', assignees: [{ accountId: 'acct-bo', email: 'bo@example.com', name: 'Bo Chen' }] })
    tasks.set('task_local', task('task_local', { assignees: ['person_ana', 'person_no_email'] }))
    await runMirrorLink(context())
    server.clearRequestLog()
    const writesBefore = taskWrites
    const savesBefore = recordSaves
    const peopleBefore = people.length

    const second = await runMirrorLink(context())
    const third = await runMirrorLink(context({ since: second.remoteCursor }))

    expect(second.counts).toEqual({ createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 })
    expect(third.counts).toEqual(second.counts)
    expect(writeRequests()).toEqual([])
    expect(taskWrites).toBe(writesBefore)
    expect(recordSaves).toBe(savesBefore)
    expect(people.length).toBe(peopleBefore)
  })
})

describe('runMirrorLink — field-level merge', () => {
  it.each([false, true])('S28: pushes a skipped occurrence as a closed item with the skipped label, never as done, and then settles (archived: %s)', async (archived) => {
    const remote = server.seedItem({ title: 'Weekly' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    tasks.set(id, { ...tasks.get(id) as TaskRecord, status: 'skipped', ...(archived ? { archived: true } : {}) })

    await runMirrorLink(context())
    expect(server.item(remote.id)).toMatchObject({ status: 'done', labels: ['poutine-skipped'], archived })
    server.clearRequestLog()
    const second = await runMirrorLink(context())

    expect(tasks.get(id)).toMatchObject({ status: 'skipped' })
    expect(second.counts).toMatchObject({ updatedLocal: 0, updatedRemote: 0, conflicts: 0 })
    expect(writeRequests()).toEqual([])
  })

  it('applies a Poutine title change and a tracker status change together', async () => {
    const remote = server.seedItem({ title: 'Shared' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    tasks.set(id, { ...tasks.get(id) as TaskRecord, name: 'Renamed in Poutine' })
    server.editItem(remote.id, { status: 'done' })

    const summary = await runMirrorLink(context())

    expect(summary.counts).toMatchObject({ updatedLocal: 1, updatedRemote: 1, conflicts: 0 })
    expect(server.item(remote.id)).toMatchObject({ title: 'Renamed in Poutine', status: 'done' })
    expect(tasks.get(id)).toMatchObject({ name: 'Renamed in Poutine', status: 'done' })
    expect(tasks.get(id)?.completedAt).toBe('2026-09-27')
  })

  it('pushes local changes in incremental runs even when the item is not listed', async () => {
    const other = server.seedItem({ title: 'other' })
    tasks.set('task_local', task('task_local'))
    await runMirrorLink(context())
    server.editItem(other.id, { title: 'other, edited later' })
    const second = await runMirrorLink(context())
    tasks.set('task_local', { ...tasks.get('task_local') as TaskRecord, urgent: true })
    server.clearRequestLog()
    await runMirrorLink(context({ since: second.remoteCursor }))
    const pushed = server.items().find((item) => item.externalRef === 'task_local')
    const listing = server.requestLog().find((entry) => entry.method === 'GET')
    expect(listing?.path).toContain('updatedSince=')
    expect(pushed?.priority).toBe('high')
  })
})

describe('runMirrorLink — same-field clash → conflict inbox', () => {
  async function clash() {
    const remote = server.seedItem({ title: 'Base' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    tasks.set(id, { ...tasks.get(id) as TaskRecord, name: 'Poutine side' })
    server.editItem(remote.id, { title: 'Tracker side', status: 'in_progress' })
    const summary = await runMirrorLink(context())
    return { remote, id, summary }
  }

  it('records a field-level inbox entry, applies the other fields and writes neither side of the clash', async () => {
    const { remote, id, summary } = await clash()
    expect(summary.counts.conflicts).toBe(1)
    expect(summary.openConflicts).toBe(1)
    expect(tasks.get(id)).toMatchObject({ name: 'Poutine side', status: 'open' })
    expect(server.item(remote.id)?.title).toBe('Tracker side')
    const entry = at([...conflicts.values()], 0)
    expect(entry.entry).toMatchObject({ objectPath: `task/${id}.toml`, objectType: 'task', pendingFields: ['name'], lifecycle: 'temporary' })
    expect(entry.record).toMatchObject({ path: `task/${id}.toml`, objectType: 'task', field: 'name', baseValue: '"Base"', localValue: '"Poutine side"', remoteValue: '"Tracker side"' })
  })

  it('leaves the clash alone while it is open', async () => {
    const { remote, id } = await clash()
    server.clearRequestLog()
    const summary = await runMirrorLink(context())
    expect(summary.counts.conflicts).toBe(0)
    expect(summary.openConflicts).toBe(1)
    expect(writeRequests()).toEqual([])
    expect(tasks.get(id)?.name).toBe('Poutine side')
    expect(server.item(remote.id)?.title).toBe('Tracker side')
  })

  it('pushes the Poutine value once the clash is resolved as "keep local"', async () => {
    const { remote, id } = await clash()
    conflicts.clear()
    await runMirrorLink(context())
    expect(server.item(remote.id)?.title).toBe('Poutine side')
    expect(tasks.get(id)?.name).toBe('Poutine side')
    expect(at(savedRecords, 0).pending).toBeUndefined()
  })

  it('settles without writes once the clash is resolved as "keep remote"', async () => {
    const { remote, id } = await clash()
    conflicts.clear()
    tasks.set(id, { ...tasks.get(id) as TaskRecord, name: 'Tracker side' }) // what the inbox applies
    server.clearRequestLog()
    await runMirrorLink(context())
    expect(writeRequests()).toEqual([])
    expect(server.item(remote.id)?.title).toBe('Tracker side')
  })

  it('builds TOML literals the inbox can apply for every field type', () => {
    const built = buildMirrorClashConflict({ link: link(), taskId: 'task_x', field: 'assignees', base: ['person_a'], local: ['person_b'], remote: [], detectedAt: new Date('2026-09-27T10:00:00.123Z') })
    expect(built.record).toMatchObject({ field: 'assignees', baseValue: '["person_a"]', localValue: '["person_b"]', remoteValue: '[]' })
    // STORE-10: milliseconds, as toISOString() writes them.
    expect(built.entry.detectedAt).toBe('2026-09-27T10:00:00.123Z')
    const due = buildMirrorClashConflict({ link: link(), taskId: 'task_x', field: 'dueDate', base: '2026-10-01', local: '2026-10-02', remote: null, detectedAt: new Date() })
    expect(due.record).toMatchObject({ localValue: '2026-10-02' })
    expect(due.record.remoteValue).toBeUndefined()
  })
})

describe('runMirrorLink — deletes archive, never hard-delete', () => {
  it('archives the tracker item when the task is archived, deleted or moved out of the project', async () => {
    for (const id of ['task_archive', 'task_delete', 'task_move']) tasks.set(id, task(id))
    await runMirrorLink(context())
    tasks.set('task_archive', { ...tasks.get('task_archive') as TaskRecord, archived: true })
    tasks.delete('task_delete')
    tasks.set('task_move', { ...tasks.get('task_move') as TaskRecord, projectId: 'project_other' })

    const summary = await runMirrorLink(context())

    expect(summary.counts.archivedRemote).toBe(3)
    expect(server.items().every((item) => item.archived)).toBe(true)
    expect(server.requestLog().some((entry) => entry.method === 'DELETE')).toBe(false)
    server.clearRequestLog()
    await runMirrorLink(context())
    expect(writeRequests()).toEqual([])
    expect(tasks.has('task_delete')).toBe(false)
  })

  it('a task back after a delete is mirrored again and its tracker item unarchived', async () => {
    tasks.set('task_undo', task('task_undo'))
    await runMirrorLink(context())
    const deleted = tasks.get('task_undo') as TaskRecord
    tasks.delete('task_undo')
    await runMirrorLink(context())
    expect(server.items().every((item) => item.archived)).toBe(true)

    tasks.set('task_undo', deleted)
    await runMirrorLink(context())

    expect(server.items().some((item) => item.archived)).toBe(false)
    expect(tasks.get('task_undo')?.archived).toBe(false)
  })

  it('a task still gone stays out', async () => {
    tasks.set('task_gone', task('task_gone'))
    await runMirrorLink(context())
    tasks.delete('task_gone')
    await runMirrorLink(context())
    server.clearRequestLog()

    await runMirrorLink(context())

    expect(writeRequests()).toEqual([])
    expect(tasks.has('task_gone')).toBe(false)
    expect(server.items().every((item) => item.archived)).toBe(true)
  })

  it('archives the task when the tracker item is archived or hard-deleted', async () => {
    const archivedRemote = server.seedItem({ title: 'archive me' })
    const deletedRemote = server.seedItem({ title: 'delete me' })
    await runMirrorLink(context())
    server.editItem(archivedRemote.id, { archived: true })
    server.deleteItem(deletedRemote.id)

    const summary = await runMirrorLink(context())

    expect(summary.counts.archivedLocal).toBe(2)
    expect(tasks.get(mirrorTaskIdForExternal(link(), archivedRemote.id))?.archived).toBe(true)
    expect(tasks.get(mirrorTaskIdForExternal(link(), deletedRemote.id))?.archived).toBe(true)
    expect(tasks.size).toBe(2)
  })

  it('does not detect deletes from an incremental listing', async () => {
    const remote = server.seedItem({ title: 'stays' })
    const first = await runMirrorLink(context())
    const summary = await runMirrorLink(context({ since: first.remoteCursor }))
    expect(summary.counts.archivedLocal).toBe(0)
    expect(tasks.get(mirrorTaskIdForExternal(link(), remote.id))?.archived).toBeFalsy()
  })
})

describe('runMirrorLink — restart mid-sync', () => {
  it('converges without duplicates after a run dies before saving its records', async () => {
    for (const title of ['r1', 'r2', 'r3']) server.seedItem({ title })
    for (const id of ['task_l1', 'task_l2', 'task_l3']) tasks.set(id, task(id))
    const real = context().connector
    let creates = 0
    const dying: TrackerConnector = {
      ...real,
      createItem: async (...args) => {
        creates += 1
        if (creates === 3) throw new Error('process killed')
        return real.createItem(...args)
      },
    }
    persistRecords = false // the process dies: nothing the run wanted to save reaches disk
    await runMirrorLink(context({ connector: dying })).catch(() => undefined)
    persistRecords = true

    const summary = await runMirrorLink(context())
    await runMirrorLink(context())

    expect(summary.error).toBeUndefined()
    expect(server.items()).toHaveLength(6)
    expect(new Set(server.items().map((item) => item.externalRef).filter(Boolean))).toEqual(new Set(['task_l1', 'task_l2', 'task_l3']))
    expect(tasks.size).toBe(6)
    expect(savedRecords).toHaveLength(6)
  })

  it('stops the run on an auth error and reports it', async () => {
    const summary = await runMirrorLink(context({ connector: createMockTrackerConnector(fetchTrackerTransport(server.url, 'bad'), { sleep: () => Promise.resolve() }) }))
    expect(summary).toMatchObject({ errorCode: 'auth' })
    expect(summary.error).toContain('refused the credentials')
  })
})

describe('runMirrorLink — unlink leaves both copies', () => {
  it('a link re-created after an unlink adopts both copies instead of duplicating them', async () => {
    server.seedItem({ title: 'remote born' })
    tasks.set('task_local', task('task_local'))
    await runMirrorLink(context())
    // Unlink: records dropped, tasks and tracker items stay.
    savedRecords = []
    const summary = await runMirrorLink(context({ link: link({ id: 'mirror_two' }) }))
    expect(summary.counts).toMatchObject({ createdLocal: 0, createdRemote: 0 })
    expect(tasks.size).toBe(2)
    expect(server.items()).toHaveLength(2)
    expect(savedRecords).toHaveLength(2)
  })
})

describe('runMirrorLink — partial tracker data', () => {
  it('never clears a Poutine field because a listing left it out', async () => {
    tasks.set('task_local', task('task_local', { name: 'Keep my title', dueDate: '2026-10-01' }))
    await runMirrorLink(context())
    const real = context().connector
    const partial: TrackerConnector = {
      ...real,
      listItems: async (...args) => {
        const page = await real.listItems(...args)
        return { ...page, items: page.items.map((item) => ({ ...item, fields: { status: item.fields.status } })) }
      },
    }
    server.clearRequestLog()
    await runMirrorLink(context({ connector: partial }))
    expect(tasks.get('task_local')).toMatchObject({ name: 'Keep my title', dueDate: '2026-10-01' })
    expect(writeRequests()).toEqual([])
  })
})

describe('runMirrorLink — team mapping (T1)', () => {
  it('maps a tracker team assignee to an existing Poutine team on import', async () => {
    const remote = server.seedItem({ title: 'Design review', assignees: [{ kind: 'team', id: 'grp-design', name: 'Design' }] })
    const summary = await runMirrorLink(context({ teams: nameMatchTeams([{ id: 'team_design', title: 'Design' }]) }))
    expect(summary.itemErrors).toEqual([])
    const importedId = mirrorTaskIdForExternal(link(), remote.id)
    expect(tasks.get(importedId)?.assignees).toEqual(['team_design'])
  })

  it('leaves an unrecognized external team unmapped — the item still imports, no Poutine team is created', async () => {
    const remote = server.seedItem({ title: 'Mystery', assignees: [{ kind: 'team', id: 'grp-ghost', name: 'Ghosts' }] })
    const summary = await runMirrorLink(context({ teams: nameMatchTeams([{ id: 'team_design', title: 'Design' }]) }))
    expect(summary.itemErrors).toEqual([])
    const importedId = mirrorTaskIdForExternal(link(), remote.id)
    expect(tasks.get(importedId)?.assignees).toEqual([])
  })

  it('polling again after nothing changed does not duplicate the team assignment or write anything', async () => {
    server.seedItem({ title: 'Design review', assignees: [{ kind: 'team', id: 'grp-design', name: 'Design' }] })
    const rows = [{ id: 'team_design', title: 'Design' }]
    await runMirrorLink(context({ teams: nameMatchTeams(rows) }))
    server.clearRequestLog()
    const writesBefore = taskWrites
    const savesBefore = recordSaves

    const second = await runMirrorLink(context({ teams: nameMatchTeams(rows) }))

    expect(second.counts).toEqual({ createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 })
    expect(writeRequests()).toEqual([])
    expect(taskWrites).toBe(writesBefore)
    expect(recordSaves).toBe(savesBefore)
  })

  it('pushes a local team assignment to the tracker once the mapping is known (e.g. from a previous run)', async () => {
    tasks.set('task_local', task('task_local', { assignees: ['team_design'] }))
    const teams = nameMatchTeams([{ id: 'team_design', title: 'Design' }], { team_design: { externalId: 'grp-design', name: 'Design' } })
    await runMirrorLink(context({ teams }))
    const pushed = server.items().find((item) => item.externalRef === 'task_local')
    expect(pushed?.assignees).toEqual([{ kind: 'team', id: 'grp-design', name: 'Design' }])
  })

  it('never pushes a team assignment the tracker has not shown this device (no known mapping, no inbound match)', async () => {
    tasks.set('task_local', task('task_local', { assignees: ['team_design'] }))
    const summary = await runMirrorLink(context({ teams: nameMatchTeams([{ id: 'team_design', title: 'Design' }]) }))
    expect(summary.itemErrors).toEqual([])
    const pushed = server.items().find((item) => item.externalRef === 'task_local')
    expect(pushed?.assignees).toEqual([])
  })
})

/** The mock connector as a tracker that holds ONE person per item (Asana,
 *  Jira): writes keep the first person ref, and the connector says so. */
function onePersonConnector(): TrackerConnector {
  const base = createMockTrackerConnector(fetchTrackerTransport(server.url, server.token), { sleep: () => Promise.resolve() })
  const firstPerson = (fields: Parameters<TrackerConnector['updateItem']>[2]) => {
    if (!fields.assignees) return fields
    const person = fields.assignees.find((assignee) => assignee.kind === 'person')
    return { ...fields, assignees: [...(person ? [person] : []), ...fields.assignees.filter((assignee) => assignee.kind === 'team')] }
  }
  return {
    ...base,
    capabilities: { ...base.capabilities, maxPersonAssignees: 1 },
    createItem: (target, fields, poutineTaskId) => base.createItem(target, firstPerson(fields), poutineTaskId),
    updateItem: (target, externalId, patch) => base.updateItem(target, externalId, firstPerson(patch)),
  }
}

describe('runMirrorLink — trackers that hold one person per item', () => {
  beforeEach(() => {
    const at = '2026-01-01T00:00:00Z'
    people.push(
      recordWithDefaults('person', { id: 'person_bo', firstName: 'Bo', lastName: 'Chen', emails: ['bo@example.com'], primaryEmail: 'bo@example.com', createdAt: at, updatedAt: at }),
      recordWithDefaults('person', { id: 'person_cy', firstName: 'Cy', lastName: 'Diaz', emails: ['cy@example.com'], primaryEmail: 'cy@example.com', createdAt: at, updatedAt: at }),
    )
  })

  it('mirrors the first person only; the others stay Poutine-only and polling settles', async () => {
    tasks.set('task_local', task('task_local', { assignees: ['person_ana', 'person_bo'] }))
    await runMirrorLink(context({ connector: onePersonConnector() }))
    const pushed = server.items().find((item) => item.externalRef === 'task_local')
    expect(pushed?.assignees.map((assignee) => ('email' in assignee ? assignee.email : ''))).toEqual(['ana@example.com'])
    server.clearRequestLog()
    const writesBefore = taskWrites

    const second = await runMirrorLink(context({ connector: onePersonConnector() }))

    expect(second.counts).toEqual({ createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 })
    expect(writeRequests()).toEqual([])
    expect(taskWrites).toBe(writesBefore)
    expect(tasks.get('task_local')?.assignees).toEqual(['person_ana', 'person_bo'])
  })

  it('a reassignment on the tracker replaces the mirrored person, keeps the others, and then settles', async () => {
    tasks.set('task_local', task('task_local', { assignees: ['person_ana', 'person_bo'] }))
    await runMirrorLink(context({ connector: onePersonConnector() }))
    const pushed = server.items().find((item) => item.externalRef === 'task_local')
    server.editItem(pushed?.id ?? '', { assignees: [{ accountId: 'acct-cy', email: 'cy@example.com', name: 'Cy Diaz' }] })

    await runMirrorLink(context({ connector: onePersonConnector() }))
    expect(tasks.get('task_local')?.assignees).toEqual(['person_cy', 'person_bo'])
    server.clearRequestLog()
    const writesBefore = taskWrites

    await runMirrorLink(context({ connector: onePersonConnector() }))
    expect(writeRequests()).toEqual([])
    expect(taskWrites).toBe(writesBefore)
  })
})

describe('runMirrorLink — every member mirrors with their own token (docs/shared-vaults-design.md)', () => {
  it('pushes this device\'s own change at once and another person\'s only after the grace period', async () => {
    const remote = server.seedItem({ title: 'Shared' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    tasks.set(id, { ...tasks.get(id) as TaskRecord, name: 'Renamed by Ben' })
    const changedAt = new Date(clock)

    // Ana's app: Ben made the change; within the grace period it waits for Ben's own app.
    server.clearRequestLog()
    const waiting = await runMirrorLink(context({ localChangeOwner: () => Promise.resolve({ own: false, changedAt }) }))
    expect(waiting.counts.updatedRemote).toBe(0)
    expect(writeRequests()).toEqual([])
    expect(server.item(remote.id)).toMatchObject({ title: 'Shared' })

    // Past the grace period (Ben's app never pushed it), Ana's app pushes it.
    clock += mirrorOthersChangeGraceMs
    const late = await runMirrorLink(context({ localChangeOwner: () => Promise.resolve({ own: false, changedAt }) }))
    expect(late.counts.updatedRemote).toBe(1)
    expect(server.item(remote.id)).toMatchObject({ title: 'Renamed by Ben' })
  })

  it('pushes its own change at once', async () => {
    const remote = server.seedItem({ title: 'Shared' })
    await runMirrorLink(context())
    const id = mirrorTaskIdForExternal(link(), remote.id)
    tasks.set(id, { ...tasks.get(id) as TaskRecord, name: 'Renamed here' })
    const summary = await runMirrorLink(context({ localChangeOwner: () => Promise.resolve({ own: true }) }))
    expect(summary.counts.updatedRemote).toBe(1)
    expect(server.item(remote.id)).toMatchObject({ title: 'Renamed here' })
  })

  it('lets another person\'s new task wait for their app before creating its item', async () => {
    tasks.set('task_bens', task('task_bens', { name: 'Ben\'s task' }))
    const changedAt = new Date(clock)
    const waiting = await runMirrorLink(context({ localChangeOwner: () => Promise.resolve({ own: false, changedAt }) }))
    expect(waiting.counts.createdRemote).toBe(0)
    expect(server.items()).toHaveLength(0)
    clock += mirrorOthersChangeGraceMs
    const late = await runMirrorLink(context({ localChangeOwner: () => Promise.resolve({ own: false, changedAt }) }))
    expect(late.counts.createdRemote).toBe(1)
    expect(server.items()).toHaveLength(1)
  })
})
