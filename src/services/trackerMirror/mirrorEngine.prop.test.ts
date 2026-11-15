import { recordWithDefaults } from '../../domain/newRecord'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { createMockTrackerConnector } from './mockTrackerConnector'
import { fetchTrackerTransport } from './trackerHttp'
import { assertProperty, operationSequence, propertyTestTimeout } from '../../test/propertyTesting'
import { startMockTrackerServer, type MockTrackerItem, type MockTrackerServer, type MockTrackerStatus } from '../../test/mockTracker/mockTrackerServer'
import { personDirectoryFromCandidates } from '../../domain/personResolver'
import type { TaskRecord, TaskStatus } from '../../domain/types'
import { mirrorConflictId, type MirrorClashConflict } from '../../domain/trackerMirror/mirrorConflicts'
import { runMirrorLink, type MirrorRunContext } from '../../domain/trackerMirror/mirrorEngine'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory, noMirrorTeams, type MirrorConflictInbox, type MirrorRecordStore, type MirrorTaskStore } from '../../domain/trackerMirror/mirrorPorts'
import { emptyMirrorRunCounts, type MirrorLink, type MirrorRecord, type MirrorRunCounts, type MirrorRunSummary } from '../../domain/trackerMirror/mirrorTypes'

/**
 * Model-based test of the tracker mirror (J1): random Poutine-side and tracker-side
 * field edits, archives, deletes, new tasks/items, inbox resolutions ("keep mine" /
 * "keep theirs") and full or incremental polls, run through the REAL mirror engine,
 * mock-tracker connector and HTTP mock tracker, against a reference model of the
 * documented field-level three-way merge (docs/tracker-mirror.md, mirrorMerge.ts):
 *   - a field changed on one side takes that side on the other;
 *   - the same field changed differently on both sides is a clash: one conflict
 *     inbox entry, both sides untouched until resolved (a resolution's tracker
 *     value becomes the base: "keep theirs" settles, "keep mine" pushes);
 *   - archiving wins over unarchiving; a task deleted in Poutine archives the
 *     tracker item, an item deleted in the tracker archives the task (seen by a
 *     full poll, or by an incremental one that tries to push to it); nothing is
 *     ever hard-deleted by the mirror;
 *   - an immediate re-poll writes nothing anywhere (idempotent).
 */

const projectId = 'project_alpha'
type Fields = { title: string; status: TaskStatus; dueDate: string | null; urgent: boolean; archived: boolean }
type Field = keyof Fields
const mergedFields: Field[] = ['title', 'status', 'dueDate', 'urgent', 'archived']
const toRemoteStatus: Record<TaskStatus, MockTrackerStatus> = { new: 'todo', open: 'in_progress', done: 'done', skipped: 'done' }
const fromRemoteStatus: Record<MockTrackerStatus, TaskStatus> = { todo: 'new', in_progress: 'open', done: 'done' }

const slotArb = fc.nat({ max: 5 })
const valueArb: fc.Arbitrary<{ field: Exclude<Field, 'archived'>; value: Fields[Exclude<Field, 'archived'>] }> = fc.oneof(
  fc.constantFrom('Alpha', 'Bravo', 'Charlie').map((value) => ({ field: 'title' as const, value })),
  fc.constantFrom<TaskStatus>('new', 'open', 'done').map((value) => ({ field: 'status' as const, value })),
  fc.constantFrom(null, '2026-10-01', '2026-10-02').map((value) => ({ field: 'dueDate' as const, value })),
  fc.boolean().map((value) => ({ field: 'urgent' as const, value })),
)

type Op =
  | { op: 'createLocal'; title: string }
  | { op: 'createRemote'; title: string }
  | { op: 'localEdit'; slot: number; field: Exclude<Field, 'archived'>; value: Fields[Exclude<Field, 'archived'>] }
  | { op: 'remoteEdit'; slot: number; field: Exclude<Field, 'archived'>; value: Fields[Exclude<Field, 'archived'>] }
  | { op: 'localArchive'; slot: number; archived: boolean }
  | { op: 'remoteArchive'; slot: number; archived: boolean }
  | { op: 'localDelete'; slot: number }
  | { op: 'remoteDelete'; slot: number }
  | { op: 'resolve'; slot: number; field: Field; keep: 'local' | 'remote' }
  | { op: 'poll'; full: boolean }

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 1, arbitrary: fc.record({ op: fc.constant('createLocal' as const), title: fc.constantFrom('Alpha', 'Bravo') }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('createRemote' as const), title: fc.constantFrom('Alpha', 'Charlie') }) },
  { weight: 5, arbitrary: fc.tuple(slotArb, valueArb).map(([slot, { field, value }]) => ({ op: 'localEdit' as const, slot, field, value })) },
  { weight: 5, arbitrary: fc.tuple(slotArb, valueArb).map(([slot, { field, value }]) => ({ op: 'remoteEdit' as const, slot, field, value })) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('localArchive' as const), slot: slotArb, archived: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('remoteArchive' as const), slot: slotArb, archived: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('localDelete' as const), slot: slotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('remoteDelete' as const), slot: slotArb }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('resolve' as const), slot: slotArb, field: fc.constantFrom<Field>(...mergedFields), keep: fc.constantFrom<'local' | 'remote'>('local', 'remote') }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('poll' as const), full: fc.boolean() }) },
)

// ---------------------------------------------------------------------------
// Reference model

type Pending = { remote: Fields[Field]; open: boolean }
type Pair = {
  taskId: string | null
  externalId: string | null
  local: Fields | null
  remote: Fields | null
  base: Fields | null
  localDeleted: boolean
  remoteDeleted: boolean
  /** The engine stopped mirroring the pair (a side was deleted). */
  frozen: boolean
  pending: Partial<Record<Field, Pending>>
}

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** One pair through one poll — the documented merge, written out on its own. */
function modelPoll(pair: Pair, full: boolean, remoteListed: boolean) {
  if (pair.frozen) return
  if (pair.base === null) {
    // New on one side: the poll creates it on the other; base = its values.
    if (pair.local && !pair.localDeleted && !pair.local.archived && !pair.remote) {
      pair.remote = { ...pair.local }
      pair.base = { ...pair.local }
    } else if (pair.remote && !pair.remoteDeleted && !pair.remote.archived && !pair.local) {
      pair.local = { ...pair.remote }
      pair.base = { ...pair.remote }
    }
    return
  }
  if (pair.localDeleted) {
    // Deleted in Poutine: archive the tracker item (never delete it), stop mirroring.
    if (pair.remote && !pair.remoteDeleted) pair.remote.archived = true
    pair.frozen = true
    return
  }
  const local = pair.local!
  if (pair.remoteDeleted && (full || !remoteListed)) {
    // A resolved clash's tracker value is the base the engine compares against.
    const baseFor = (field: Field) => (pair.pending[field] ? pair.pending[field].remote : pair.base![field])
    const pushes = mergedFields.some((field) => !pair.pending[field]?.open && !same(local[field], baseFor(field)))
    if (full || pushes) {
      local.archived = true
      pair.frozen = true
    }
    return
  }
  const remote = pair.remote!
  const base = pair.base
  for (const field of mergedFields) {
    const pending = pair.pending[field]
    if (pending?.open) {
      pending.remote = remote[field]
      continue
    }
    if (pending) {
      ;(base as Record<Field, unknown>)[field] = pending.remote
      delete pair.pending[field]
    }
    const l = local[field]
    const r = remote[field]
    const b = base[field]
    if (same(l, r)) {
      ;(base as Record<Field, unknown>)[field] = l
      continue
    }
    if (field === 'archived') {
      if (r === true) local.archived = true
      else remote.archived = local.archived
      base.archived = local.archived
      continue
    }
    const localChanged = !same(l, b)
    const remoteChanged = !same(r, b)
    if (localChanged && remoteChanged) {
      pair.pending[field] = { remote: r, open: true }
    } else if (localChanged) {
      ;(remote as Record<Field, unknown>)[field] = l
      ;(base as Record<Field, unknown>)[field] = l
    } else {
      ;(local as Record<Field, unknown>)[field] = r
      ;(base as Record<Field, unknown>)[field] = r
    }
  }
}

// ---------------------------------------------------------------------------
// The real engine and its stores

type World = {
  server: MockTrackerServer
  tasks: Map<string, TaskRecord>
  records: MirrorRecord[]
  conflicts: Map<string, MirrorClashConflict>
  taskWrites: number
  clock: number
  since: string | undefined
  pairs: Pair[]
  created: number
}

function link(world: World): MirrorLink {
  return {
    id: 'mirror_prop',
    tracker: 'mock',
    siteUrl: world.server.url,
    external: { projectKey: 'MOCK' },
    poutineProjectId: projectId,
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
  }
}

function context(world: World, full: boolean): MirrorRunContext {
  const tasks: MirrorTaskStore = {
    listProjectTasks: (id) => Promise.resolve([...world.tasks.values()].filter((task) => task.projectId === id).map((task) => ({ ...task }))),
    readTask: (id) => Promise.resolve(world.tasks.has(id) ? { ...world.tasks.get(id)! } : null),
    createTask: (record) => {
      world.taskWrites += 1
      world.tasks.set(record.id, { ...record })
      return Promise.resolve()
    },
    patchTask: (id, patch) => {
      world.taskWrites += 1
      const current = world.tasks.get(id)
      if (!current) return Promise.reject(new Error(`missing ${id}`))
      world.tasks.set(id, { ...current, ...patch })
      return Promise.resolve()
    },
  }
  const records: MirrorRecordStore = {
    load: () => Promise.resolve(world.records.map((record) => structuredClone(record))),
    save: (_linkId, next) => {
      world.records = next.map((record) => structuredClone(record))
      return Promise.resolve()
    },
  }
  const inbox: MirrorConflictInbox = {
    openConflictIds: () => Promise.resolve(new Set(world.conflicts.keys())),
    record: (conflict) => {
      world.conflicts.set(conflict.id, conflict)
      return Promise.resolve()
    },
  }
  return {
    link: link(world),
    connector: createMockTrackerConnector(fetchTrackerTransport(world.server.url, world.server.token), { sleep: () => Promise.resolve() }),
    tasks,
    people: createMirrorPeoplePort({
      people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates([])),
      createPerson: () => Promise.resolve(),
      vaultId: 'vault_prop',
      now: () => new Date(world.clock),
    }),
    teams: noMirrorTeams,
    inbox,
    records,
    now: () => new Date((world.clock += 1000)),
    ...(full ? {} : world.since ? { since: world.since } : {}),
  }
}

function localFields(task: TaskRecord): Fields {
  return { title: task.name, status: task.status, dueDate: task.dueDate || null, urgent: task.urgent === true, archived: task.archived === true }
}

function remoteFields(item: MockTrackerItem): Fields {
  return { title: item.title, status: fromRemoteStatus[item.status], dueDate: item.dueDate || null, urgent: item.priority === 'high', archived: item.archived }
}

function pairFor(world: World, slot: number) {
  return world.pairs.length === 0 ? null : world.pairs[slot % world.pairs.length]
}

/** Links pairs created on one side to the id the engine gave the other side. */
function adoptIds(world: World) {
  for (const pair of world.pairs) {
    const record = world.records.find((candidate) => (pair.taskId && candidate.taskId === pair.taskId) || (pair.externalId && candidate.externalId === pair.externalId))
    if (!record) continue
    pair.taskId = record.taskId
    pair.externalId = record.externalId
  }
}

async function poll(world: World, full: boolean): Promise<MirrorRunSummary> {
  const summary = await runMirrorLink(context(world, full))
  expect(summary.error, `poll error: ${summary.error ?? ''} ${summary.itemErrors.join('; ')}`).toBeUndefined()
  expect(summary.itemErrors).toEqual([])
  if (summary.remoteCursor) world.since = summary.remoteCursor
  return summary
}

function checkAgainstModel(world: World, label: string) {
  for (const [index, pair] of world.pairs.entries()) {
    const name = `${label}: pair ${index}`
    if (pair.taskId && !pair.localDeleted) {
      const task = world.tasks.get(pair.taskId)
      expect(task, `${name}: the task is never hard-deleted`).toBeDefined()
      if (pair.local) expect(localFields(task!), `${name}: Poutine side`).toEqual(pair.local)
    }
    if (pair.externalId && !pair.remoteDeleted) {
      const item = world.server.item(pair.externalId)
      expect(item, `${name}: the tracker item is never hard-deleted`).toBeDefined()
      if (pair.remote) expect(remoteFields(item!), `${name}: tracker side`).toEqual(pair.remote)
    }
  }
  const expectedConflicts = world.pairs.flatMap((pair) => Object.entries(pair.pending)
    .filter(([, pending]) => pending.open && !pair.frozen)
    .map(([field]) => mirrorConflictId('mirror_prop', pair.taskId!, field as Field)))
  const openForLivePairs = [...world.conflicts.keys()].filter((id) => world.pairs.some((pair) => !pair.frozen && pair.taskId && id.includes(`:${pair.taskId}:`)))
  expect(openForLivePairs.sort(), `${label}: conflict inbox`).toEqual(expectedConflicts.sort())
}

async function runOp(world: World, op: Op): Promise<MirrorRunCounts | undefined> {
  switch (op.op) {
    case 'createLocal': {
      const id = `task_prop${String(++world.created).padStart(4, '0')}`
      const task: TaskRecord = recordWithDefaults('task', { id, name: op.title, status: 'new', assignees: [], urgent: false, projectId, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z' })
      world.tasks.set(id, task)
      world.pairs.push({ taskId: id, externalId: null, local: localFields(task), remote: null, base: null, localDeleted: false, remoteDeleted: false, frozen: false, pending: {} })
      return
    }
    case 'createRemote': {
      const item = world.server.seedItem({ title: op.title })
      world.pairs.push({ taskId: null, externalId: item.id, local: null, remote: remoteFields(item), base: null, localDeleted: false, remoteDeleted: false, frozen: false, pending: {} })
      return
    }
    case 'localEdit':
    case 'localArchive': {
      const pair = pairFor(world, op.slot)
      if (!pair?.taskId || !pair.local || pair.localDeleted) return
      const task = world.tasks.get(pair.taskId)!
      const next: TaskRecord = op.op === 'localArchive'
        ? { ...task, archived: op.archived ? true : undefined }
        : op.field === 'title' ? { ...task, name: op.value as string }
          : op.field === 'dueDate' ? { ...task, dueDate: (op.value as string | null) ?? undefined }
            : { ...task, [op.field]: op.value }
      if (!next.dueDate) delete next.dueDate
      if (!next.archived) delete next.archived
      world.tasks.set(pair.taskId, next)
      pair.local = localFields(next)
      return
    }
    case 'remoteEdit':
    case 'remoteArchive': {
      const pair = pairFor(world, op.slot)
      if (!pair?.externalId || !pair.remote || pair.remoteDeleted) return
      const patch: Partial<MockTrackerItem> = op.op === 'remoteArchive' ? { archived: op.archived }
        : op.field === 'title' ? { title: op.value as string }
          : op.field === 'status' ? { status: toRemoteStatus[op.value as TaskStatus] }
            : op.field === 'dueDate' ? { dueDate: op.value as string | null }
              : { priority: op.value ? 'high' : 'normal' }
      pair.remote = remoteFields(world.server.editItem(pair.externalId, patch))
      return
    }
    case 'localDelete': {
      const pair = pairFor(world, op.slot)
      if (!pair?.taskId || pair.localDeleted) return
      world.tasks.delete(pair.taskId)
      pair.localDeleted = true
      if (pair.base === null) pair.frozen = true
      return
    }
    case 'remoteDelete': {
      const pair = pairFor(world, op.slot)
      if (!pair?.externalId || pair.remoteDeleted) return
      world.server.deleteItem(pair.externalId)
      pair.remoteDeleted = true
      if (pair.base === null) pair.frozen = true
      return
    }
    case 'resolve': {
      // The conflict inbox's "keep mine" / "keep theirs" for one clashed field.
      const pair = pairFor(world, op.slot)
      const pending = pair?.pending[op.field]
      if (!pair?.taskId || !pending?.open || pair.frozen || pair.localDeleted) return
      world.conflicts.delete(mirrorConflictId('mirror_prop', pair.taskId, op.field))
      pending.open = false
      if (op.keep === 'remote') {
        const task = world.tasks.get(pair.taskId)!
        const value = pending.remote
        const next: TaskRecord = op.field === 'title' ? { ...task, name: value as string }
          : op.field === 'dueDate' ? { ...task, dueDate: (value as string | null) ?? undefined }
            : op.field === 'archived' ? { ...task, archived: value ? true : undefined }
              : { ...task, [op.field]: value }
        if (!next.dueDate) delete next.dueDate
        if (!next.archived) delete next.archived
        world.tasks.set(pair.taskId, next)
        pair.local = localFields(next)
      }
      return
    }
    case 'poll': {
      const listedBefore = new Set(world.pairs.filter((pair) => pair.externalId && !pair.remoteDeleted).map((pair) => pair.externalId!))
      await poll(world, op.full)
      for (const pair of world.pairs) modelPoll(pair, op.full, pair.externalId ? listedBefore.has(pair.externalId) : false)
      adoptIds(world)
      for (const pair of world.pairs) {
        if (pair.taskId && pair.remote && !pair.local && !pair.frozen) pair.local = localFields(world.tasks.get(pair.taskId)!)
        if (pair.externalId && pair.local && !pair.remote && !pair.frozen) pair.remote = remoteFields(world.server.item(pair.externalId)!)
      }
      checkAgainstModel(world, `poll(${op.full ? 'full' : 'incremental'})`)
      // Idempotent: polling again at once writes nothing anywhere.
      world.server.clearRequestLog()
      const writes = world.taskWrites
      const conflicts = [...world.conflicts.keys()].sort()
      const again = await poll(world, op.full)
      expect(again.counts, 'an immediate re-poll changes nothing').toEqual(emptyMirrorRunCounts())
      expect(world.taskWrites, 'an immediate re-poll writes no task').toBe(writes)
      expect(world.server.requestLog().filter((entry) => entry.method !== 'GET'), 'an immediate re-poll writes nothing to the tracker').toEqual([])
      expect([...world.conflicts.keys()].sort()).toEqual(conflicts)
      return again.counts
    }
  }
}

async function runScenario(ops: readonly Op[]) {
  const server = await startMockTrackerServer({ users: [] })
  const world: World = { server, tasks: new Map(), records: [], conflicts: new Map(), taskWrites: 0, clock: Date.parse('2026-09-27T10:00:00.000Z'), since: undefined, pairs: [], created: 0 }
  try {
    // Two tasks made in Poutine and two items made in the tracker, mirrored once.
    let lastPoll: MirrorRunCounts | undefined
    for (const op of [{ op: 'createLocal', title: 'Alpha' }, { op: 'createLocal', title: 'Bravo' }, { op: 'createRemote', title: 'Charlie' }, { op: 'createRemote', title: 'Alpha' }, { op: 'poll', full: true }] as Op[]) {
      lastPoll = await runOp(world, op) ?? lastPoll
    }
    for (const [step, op] of ops.entries()) {
      try {
        lastPoll = await runOp(world, op) ?? lastPoll
      } catch (error) {
        throw new Error(`step ${step} ${JSON.stringify(op)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
      }
    }
    lastPoll = await runOp(world, { op: 'poll', full: true }) ?? lastPoll
    if (!lastPoll) throw new Error('mirror scenario never polled')
    return lastPoll
  } finally {
    await server.close()
  }
}

describe('tracker mirror: model-based', () => {
  it('field-level three-way merge, clashes to the inbox, deletes archive, idempotent polls', async () => {
    expect(await runScenario([]), 'an immediate re-poll changes nothing').toEqual(emptyMirrorRunCounts())
    await assertProperty(
      'tracker mirror merge',
      fc.asyncProperty(operationSequence(opArb, 25), async (ops) => {
        expect(await runScenario(ops), 'an immediate re-poll changes nothing').toEqual(emptyMirrorRunCounts())
      }),
      { runs: 40, deepRuns: 3000 },
    )
  }, propertyTestTimeout())
})
