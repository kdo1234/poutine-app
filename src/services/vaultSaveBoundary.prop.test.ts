import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  createLocalObjectMergeHints,
  markLocalObjectDeleteConfirmed,
  markLocalObjectDeleteStarted,
  markLocalObjectWriteConfirmed,
  markLocalObjectWriteStarted,
  clearLocalObjectWriteHint,
  type LocalObjectMergeHints,
} from './localObjectMergeHints'
import { vaultPathForObject } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import type { TaskRecord, WorkspaceObject } from '../domain/types'
import { assertProperty, operationSequence, propertyTestTimeout, releaseMocks } from '../test/propertyTesting'
import { createTestVault, seededTask, type TestVault, type TestVaultApi } from '../test/testVaultFactory'
import { conflictInboxRelativePath, localSaveConflictCopyPath, localSaveConflictId } from './localSaveConflictInbox'
import { applyScopedVaultReindex } from './scopedVaultReindex'
import type { SqlConsoleResult } from './readModel/sqlConsole'
import { testDeviceIndex } from '../test/deviceIndexTestService'
import { loadVaultFiles } from './vault'
import { adoptDiskBasesForCleanObjects, clearObjectBases } from './vaultObjectBaseRevisions'
import { preferInAppVersionOnNextSave, reloadObjectFromDisk } from './vaultSaveBoundary'
import { VaultObjectExistsError, VaultSaveConflictError } from './vaultSaveErrors'
import type { VaultObjectMutationResult } from './vaultMutationTypes'
import { createVaultWriteCoordinator, type VaultWriteCoordinator } from './vaultWriteCoordinator'
import { at } from '../test/at';
import { scalarText } from '../domain/scalarText'

/**
 * Model-based test of the vault save boundary + SQLite index (the data core under
 * every object panel). Random sequences of app creates/edits/renames/deletes, drafts,
 * external edits (seen by the watcher now, later, or only after a relaunch), edits
 * landing between the boundary's read and its conditional write, conflict
 * resolutions and relaunches run against the REAL layers — vault save boundary,
 * write coordinator, scoped reindex (the watcher/save path), the device index (READ-6:
 * told of every write by the queue, of another writer's change by its report, rebuilt on
 * the explicit rebuild) — on a real temporary vault, and against a field-level reference
 * model. After every step:
 *   - the files on disk equal the model (external edits are never lost; nothing is
 *     silently overwritten; a stale blank tab never writes over a file);
 *   - every task file parses and has a name (no blank-over-content write);
 *   - the device index equals the vault once every change has been delivered;
 *   - a clash is a VaultSaveConflictError with the file untouched and an entry in
 *     the conflict inbox holding both versions.
 *
 * Reference merge contract (field level): base = the version the in-app copy is
 * based on, local = what the app saves, disk = the file now. A field changed on one
 * side takes that side; a field changed on both sides to different values is a
 * conflict (updatedAt takes the later one). Title words are generated as single
 * tokens so the boundary's word-level text merge agrees with a field-level model;
 * status, dueDate and urgent are atomic scalars.
 */

const kind = 'task' as const
const slots = ['task_prop0001', 'task_prop0002', 'task_prop0003'] as const
type Slot = 0 | 1 | 2
type Field = 'name' | 'status' | 'dueDate' | 'urgent'
type Fields = { name: string; status: string; dueDate: string; urgent: boolean; updatedAt: string }
const mergeFields: Array<keyof Fields> = ['name', 'status', 'dueDate', 'urgent', 'updatedAt']

const slotArb = fc.constantFrom<Slot>(0, 1, 2)
const nameArb = fc.constantFrom('Alpha', 'Bravo', 'Charlie')
const fieldValueArb: fc.Arbitrary<{ field: Field; value: string | boolean }> = fc.oneof(
  nameArb.map((value) => ({ field: 'name' as const, value })),
  fc.constantFrom('new', 'open', 'done').map((value) => ({ field: 'status' as const, value })),
  // Dates that differ in month, in day, or in both: a token-level merge of two
  // edits to the same date would invent a third date nobody entered.
  fc.constantFrom('2026-05-19', '2026-06-19', '2026-05-20', '2026-06-20').map((value) => ({ field: 'dueDate' as const, value })),
  fc.boolean().map((value) => ({ field: 'urgent' as const, value })),
)

type Op =
  | { op: 'create'; slot: Slot; name: string }
  | { op: 'type'; slot: Slot; field: Field; value: string | boolean }
  | { op: 'save'; slot: Slot }
  | { op: 'edit'; slot: Slot; field: Field; value: string | boolean }
  | { op: 'external'; slot: Slot; field: Field; value: string | boolean; observed: boolean }
  | { op: 'externalCreate'; slot: Slot; name: string; observed: boolean }
  | { op: 'raceSave'; slot: Slot; field: Field; value: string | boolean }
  | { op: 'watcher' }
  | { op: 'appDelete'; slot: Slot }
  | { op: 'externalDelete'; slot: Slot }
  | { op: 'blankTab'; slot: Slot }
  | { op: 'discardDraft'; slot: Slot }
  | { op: 'saveOver'; slot: Slot }
  | { op: 'relaunch' }

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ op: fc.constant('create' as const), slot: slotArb, name: nameArb }) },
  { weight: 3, arbitrary: fc.tuple(slotArb, fieldValueArb).map(([slot, { field, value }]) => ({ op: 'type' as const, slot, field, value })) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('save' as const), slot: slotArb }) },
  { weight: 3, arbitrary: fc.tuple(slotArb, fieldValueArb).map(([slot, { field, value }]) => ({ op: 'edit' as const, slot, field, value })) },
  { weight: 4, arbitrary: fc.tuple(slotArb, fieldValueArb, fc.boolean()).map(([slot, { field, value }, observed]) => ({ op: 'external' as const, slot, field, value, observed })) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('externalCreate' as const), slot: slotArb, name: nameArb, observed: fc.boolean() }) },
  { weight: 2, arbitrary: fc.tuple(slotArb, fieldValueArb).map(([slot, { field, value }]) => ({ op: 'raceSave' as const, slot, field, value })) },
  { weight: 2, arbitrary: fc.constant({ op: 'watcher' as const }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('appDelete' as const), slot: slotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('externalDelete' as const), slot: slotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('blankTab' as const), slot: slotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('discardDraft' as const), slot: slotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('saveOver' as const), slot: slotArb }) },
  { weight: 1, arbitrary: fc.constant({ op: 'relaunch' as const }) },
)

// ---------------------------------------------------------------------------
// Reference model

type Model = {
  /** What must be on disk. */
  disk: Map<string, Fields>
  /** The version the app's copy of each object is based on (merge base). */
  base: Map<string, Fields>
  /** Unsaved in-app edits per object. */
  drafts: Map<string, Partial<Fields>>
  /** External changes the watcher has not delivered yet. */
  pending: Set<string>
  /** Objects the app knows are in the vault (its persisted-id set). */
  known: Set<string>
  /** Paths that ever had a recorded save conflict. */
  conflictPaths: Set<string>
}

type MergeOutcome = { status: 'merged'; fields: Fields } | { status: 'conflict'; fields: string[] }

function referenceMerge(base: Fields, local: Fields, disk: Fields, preferLocal = false): MergeOutcome {
  const merged = { ...local }
  const conflicts: string[] = []
  for (const key of mergeFields) {
    const b = base[key]
    const l = local[key]
    const r = disk[key]
    if (l === r || r === b) continue
    if (l === b) {
      Object.assign(merged, { [key]: r })
      continue
    }
    if (key === 'updatedAt') {
      merged.updatedAt = [String(l), String(r)].sort().at(-1) ?? String(l)
      continue
    }
    if (!preferLocal) conflicts.push(key)
  }
  return conflicts.length > 0 ? { status: 'conflict', fields: conflicts } : { status: 'merged', fields: merged }
}

function fieldsOf(task: TaskRecord): Fields {
  return { name: task.name, status: task.status, dueDate: task.dueDate ?? '', urgent: task.urgent, updatedAt: task.updatedAt }
}

function taskWith(id: string, fields: Fields, createdAt = '2026-07-01T00:00:00.000Z'): TaskRecord {
  const { dueDate, ...rest } = fields
  const task = seededTask({ id, ...rest, status: rest.status as TaskRecord['status'], assignees: [], projectId: undefined, createdAt, dueDate: dueDate || undefined }) as TaskRecord
  if (!dueDate) delete (task as Partial<TaskRecord>).dueDate
  if (task.projectId === undefined) delete (task as Partial<TaskRecord>).projectId
  return task
}

// ---------------------------------------------------------------------------
// The app session driving the real layers

type Session = {
  vault: TestVault
  root: string
  /** The vault's id in the device index. */
  vaultId: string
  state: WorkspaceObject[]
  hints: LocalObjectMergeHints
  writer: VaultWriteCoordinator
  deps: {
    setWorkspaceObjects: (action: WorkspaceObject[] | ((current: WorkspaceObject[]) => WorkspaceObject[])) => void
    onIncomingWorkspaceObjects?: (objects: readonly WorkspaceObject[]) => void
  }
  /** Watcher changes not yet delivered (path relative to the vault, git status). */
  queued: Array<{ path: string; status: 'M' | 'D' }>
  isDirty: (id: string) => boolean
  generation: number
}

function relativePathFor(id: string) {
  return vaultPathForObject(kind, id)
}

async function openSession(vault: TestVault, isDirty: (id: string) => boolean): Promise<Session> {
  clearObjectBases()
  const root = vault.root
  // The device index builds the vault (its first open, or the rebuild at a relaunch).
  await vault.rebuildIndex()
  const ready = await testDeviceIndex().platform.indexServiceVaultReady(root)
  const session = {
    vault,
    root,
    vaultId: ready.ok ? ready.vaultId : '',
    state: [] as WorkspaceObject[],
    hints: createLocalObjectMergeHints(),
    queued: [],
    isDirty,
    generation: 0,
  } as unknown as Session
  session.deps = {
    setWorkspaceObjects: (action) => { session.state = typeof action === 'function' ? action(session.state) : action },
    onIncomingWorkspaceObjects: (objects) => adoptDiskBasesForCleanObjects(root, objects, (object) => isDirty(object.id)),
  }
  session.writer = createVaultWriteCoordinator({ hooks: { applyReadModelMutation: (result) => applySessionReadModelMutation(session, result) } })
  // Panels open every object through the repository (loadVaultFiles), which records save bases.
  const paths = slots.map((id) => `${root}/${relativePathFor(id)}`).filter((path) => existsInVault(vault, path))
  const loaded = await loadVaultFiles(root, paths)
  expect(loaded.errors).toEqual([])
  session.state = loaded.objects
  return session
}

function existsInVault(vault: TestVault, path: string) {
  try {
    vault.readFile(path)
    return true
  } catch {
    return false
  }
}

/** The scoped reindex the write coordinator runs after a save. The caller passes the clock. */
function scopedReindexDeps(session: Session) {
  return {
    root: session.root,
    reportReadErrors: () => undefined,
    setWorkspaceObjects: session.deps.setWorkspaceObjects,
    setPersistedObjectIds: () => undefined,
    hints: session.hints,
    nowMs: () => Date.now(),
    onIncomingWorkspaceObjects: session.deps.onIncomingWorkspaceObjects,
  }
}

function mutationChanges(result: VaultObjectMutationResult) {
  if (!result.relativePath) throw new Error('Saved object mutation did not include a relative path for read-model update.')
  if (result.operation === 'path-move') {
    if (!result.oldRelativePath || !result.newRelativePath) {
      throw new Error('Path-move mutation did not include old and new relative paths.')
    }
    return [
      { path: result.oldRelativePath, status: 'D' as const },
      { path: result.newRelativePath, status: 'M' as const },
    ]
  }
  return [{ path: result.relativePath, status: result.operation === 'delete' ? 'D' as const : 'M' as const }]
}

async function applySessionReadModelMutation(session: Session, result: VaultObjectMutationResult) {
  const applied = await applyScopedVaultReindex(scopedReindexDeps(session), mutationChanges(result))
  if (!applied) throw new Error(`Read-model scoped update failed for ${result.relativePath}.`)
}

/** Changes another writer (a sync's changedPaths, another window's queue writes) reports, per path: the last one wins. */
function queueChange(session: Session, path: string, status: 'M' | 'D') {
  session.queued = [...session.queued.filter((change) => change.path !== path), { path, status }]
}

async function deliverWatcher(session: Session) {
  if (session.queued.length === 0) return
  const changes = session.queued.splice(0)
  // The other writer's report reaches the device index (a sync's changedPaths, another window's queue).
  await testDeviceIndex().syncChanged(session.root, changes)
  const applied = await applyScopedVaultReindex(scopedReindexDeps(session), changes)
  expect(applied).toBe(true)
}

function viewOf(session: Session, id: string) {
  return session.state.find((object) => object.id === id) as TaskRecord | undefined
}

async function readIndexTasks(session: Session) {
  const sql = `select id, name, status, dueDate, urgent, updatedAt, path from tasks where vault_id = '${session.vaultId}' order by id`
  const [result] = await testDeviceIndex().read('sqlConsole', { sql }, session.vaultId) as SqlConsoleResult[]
  return (result?.values ?? []).map((row) => ({
    id: String(row[0]),
    name: String(row[1]),
    status: String(row[2]),
    dueDate: row[3] === null ? '' : scalarText(row[3]),
    urgent: Boolean(row[4]),
    updatedAt: String(row[5]),
    path: String(row[6]),
  }))
}

function diskTasks(vault: TestVault) {
  const tasks = new Map<string, Fields>()
  for (const id of slots) {
    const path = `${vault.root}/${relativePathFor(id)}`
    if (!existsInVault(vault, path)) continue
    const text = vault.readFile(path)
    expect(text.trim(), `${id} is blank on disk`).not.toBe('')
    const task = parseWorkspaceObjectForKind(text, kind) as TaskRecord
    expect(task.id).toBe(id)
    expect(task.name, `${id} lost its name`).not.toBe('')
    tasks.set(id, fieldsOf(task))
  }
  return tasks
}

async function expectIndexMatchesVault(session: Session, vault: TestVault, label: string) {
  expect(session.vaultId, `${label}: no device index vault`).not.toBe('')
  const disk = diskTasks(vault)
  const expected = [...disk.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, fields]) => ({ id, ...fields, path: relativePathFor(id) }))
  const index = await readIndexTasks(session)
  expect(index, `${label}: index != vault`).toEqual(expected)
  return { index, expected }
}

function readInbox(vault: TestVault): Array<Record<string, unknown>> {
  if (!existsInVault(vault, `${vault.root}/${conflictInboxRelativePath}`)) return []
  return JSON.parse(vault.readFile(conflictInboxRelativePath)) as Array<Record<string, unknown>>
}

// ---------------------------------------------------------------------------
// Running one operation against both

type Run = { vault: TestVault; api: TestVaultApi; session: Session; model: Model; clock: number; lastExternalText?: string }

function tick(run: Run) {
  run.clock += 1
  return new Date(Date.UTC(2026, 6, 1, 0, 0, run.clock)).toISOString()
}

function externalWrite(run: Run, id: string, fields: Fields) {
  const path = relativePathFor(id)
  const existing = existsInVault(run.vault, `${run.vault.root}/${path}`)
    ? parseWorkspaceObjectForKind(run.vault.readFile(path), kind) as TaskRecord
    : null
  const text = serializeWorkspaceObject(kind, taskWith(id, fields, existing?.createdAt), { preserveUnknownFrom: null })
  run.vault.writeFile(path, text)
  run.lastExternalText = text
  run.model.disk.set(id, fields)
  queueChange(run.session, path, 'M')
  run.model.pending.add(id)
}

/** The model's side of the watcher delivering every queued change. */
function modelWatcher(run: Run) {
  for (const id of run.model.pending) {
    const disk = run.model.disk.get(id)
    if (disk && !run.model.drafts.has(id)) run.model.base.set(id, disk)
    if (disk) run.model.known.add(id)
  }
  run.model.pending.clear()
}

async function saveThroughApp(run: Run, id: string, options: { preferLocal?: boolean; createOnly?: boolean; object?: TaskRecord } = {}) {
  const { session, model } = run
  const view = options.object ?? viewOf(session, id)
  if (!view) return
  const draft = model.drafts.get(id) ?? {}
  const localFields: Fields = { ...fieldsOf(view), ...draft, updatedAt: tick(run) }
  const local = taskWith(id, localFields, view.createdAt)
  const disk = model.disk.get(id)
  const base = model.base.get(id)
  const relativePath = relativePathFor(id)

  let expected: { status: 'written'; fields: Fields } | { status: 'conflict' } | { status: 'exists' }
  if (options.createOnly) {
    expected = disk ? { status: 'exists' } : { status: 'written', fields: localFields }
  } else if (!disk || !base) {
    expected = { status: 'written', fields: localFields }
  } else {
    const outcome = referenceMerge(base, localFields, disk, options.preferLocal)
    expected = outcome.status === 'conflict' ? { status: 'conflict' } : { status: 'written', fields: outcome.fields }
  }

  if (options.preferLocal) preferInAppVersionOnNextSave(session.root, kind, id)
  markLocalObjectWriteStarted(session.hints, kind, local, Date.now())
  session.generation += 1
  let diskBefore = existsInVault(run.vault, `${run.vault.root}/${relativePath}`) ? run.vault.readFile(relativePath) : null
  run.lastExternalText = undefined
  let error: unknown = null
  try {
    const result = await session.writer.saveObjectMutation(session.root, kind, local, session.generation, options.createOnly ? { createOnly: true } : undefined)
    expect(result.readModelStatus, `read model update after saving ${id}`).toBe('applied')
    markLocalObjectWriteConfirmed(session.hints, id, Date.now())
  } catch (caught) {
    error = caught
    clearLocalObjectWriteHint(session.hints, id)
  }

  // An edit that raced the save's conditional write is the disk version the save had to respect.
  if (run.lastExternalText !== undefined) diskBefore = run.lastExternalText
  if (expected.status === 'written') {
    expect(error, `save of ${id} should succeed`).toBeNull()
    model.disk.set(id, expected.fields)
    model.base.set(id, localFields)
    model.drafts.delete(id)
    model.known.add(id)
    // The save read the file: a change the watcher had not delivered was merged in.
    model.pending.delete(id)
    session.queued = session.queued.filter((change) => change.path !== relativePath)
    if (!options.createOnly) {
      // A successful save (or save-over) clears this session's conflict entry.
      expect(readInbox(run.vault).some((entry) => entry.id === localSaveConflictId(relativePath))).toBe(false)
    }
    return
  }
  if (expected.status === 'exists') {
    expect(error).toBeInstanceOf(VaultObjectExistsError)
    expect(run.vault.readFile(relativePath), 'a create-only save never writes over a file').toBe(diskBefore)
    return
  }
  expect(error, `save of ${id} should conflict`).toBeInstanceOf(VaultSaveConflictError)
  expect(run.vault.readFile(relativePath), 'a conflicting save leaves the file untouched').toBe(diskBefore)
  model.conflictPaths.add(relativePath)
  const inbox = readInbox(run.vault)
  const entry = inbox.find((candidate) => candidate.id === localSaveConflictId(relativePath))
  expect(entry, 'the conflict is in the conflict inbox').toBeDefined()
  const copy = JSON.parse(run.vault.readFile(localSaveConflictCopyPath(relativePath))) as { localValue: string; remoteValue: string }
  expect(copy.localValue).toBe(diskBefore)
  expect(fieldsOf(parseWorkspaceObjectForKind(copy.remoteValue, kind) as TaskRecord)).toEqual(localFields)
}

async function runOp(run: Run, op: Op) {
  const { model } = run
  const id = 'slot' in op ? slots[op.slot] : ''
  switch (op.op) {
    case 'create': {
      if (viewOf(run.session, id) || model.disk.has(id)) return
      const fields: Fields = { name: op.name, status: 'new', dueDate: '', urgent: false, updatedAt: tick(run) }
      const object = taskWith(id, fields)
      run.session.state = [...run.session.state, object]
      await saveThroughApp(run, id, { createOnly: true, object })
      return
    }
    case 'type': {
      if (!viewOf(run.session, id)) return
      model.drafts.set(id, { ...model.drafts.get(id), [op.field]: op.value })
      return
    }
    case 'edit': {
      if (!viewOf(run.session, id)) return
      model.drafts.set(id, { ...model.drafts.get(id), [op.field]: op.value })
      await saveThroughApp(run, id)
      return
    }
    case 'save': {
      if (!viewOf(run.session, id) || !model.drafts.has(id)) return
      await saveThroughApp(run, id)
      return
    }
    case 'raceSave': {
      // An external edit lands after the boundary read the file and before its
      // conditional write: the write must be refused and the save start over.
      const current = model.disk.get(id)
      const view = viewOf(run.session, id)
      const base = model.base.get(id)
      if (!view || !model.drafts.has(id) || !current) return
      // A save that already clashes with the file it read never reaches the write.
      const intended = { ...fieldsOf(view), ...model.drafts.get(id), updatedAt: '9999-12-31T00:00:00.000Z' }
      if (base && referenceMerge(base, intended, current).status === 'conflict') {
        await saveThroughApp(run, id)
        return
      }
      const api = run.api
      const conditional = api.writeFileIfUnchanged.getMockImplementation()!
      const raced: Fields = { ...current, [op.field]: op.value, updatedAt: tick(run) }
      let armed = true
      api.writeFileIfUnchanged.mockImplementation(async (path, content, expected) => {
        if (armed && path.endsWith(relativePathFor(id))) {
          armed = false
          externalWrite(run, id, raced)
        }
        return conditional(path, content, expected)
      })
      // The model sees the raced edit as already on disk: the save must end up merging it.
      model.disk.set(id, raced)
      try {
        await saveThroughApp(run, id)
      } finally {
        api.writeFileIfUnchanged.mockImplementation(conditional)
      }
      expect(armed, 'the raced write happened').toBe(false)
      return
    }
    case 'external': {
      const current = model.disk.get(id)
      if (!current) return
      externalWrite(run, id, { ...current, [op.field]: op.value, updatedAt: tick(run) })
      if (op.observed) {
        await deliverWatcher(run.session)
        modelWatcher(run)
      }
      return
    }
    case 'externalCreate': {
      if (model.disk.has(id)) return
      externalWrite(run, id, { name: op.name, status: 'open', dueDate: '', urgent: false, updatedAt: tick(run) })
      if (op.observed) {
        await deliverWatcher(run.session)
        modelWatcher(run)
      }
      return
    }
    case 'watcher': {
      await deliverWatcher(run.session)
      modelWatcher(run)
      return
    }
    case 'appDelete': {
      if (!viewOf(run.session, id) || !model.disk.has(id)) return
      markLocalObjectDeleteStarted(run.session.hints, kind, id, Date.now())
      run.session.state = run.session.state.filter((object) => object.id !== id)
      run.session.generation += 1
      const result = await run.session.writer.deleteObjectMutation(run.session.root, kind, id, run.session.generation)
      expect(result.readModelStatus).toBe('applied')
      markLocalObjectDeleteConfirmed(run.session.hints, id, Date.now())
      model.disk.delete(id)
      model.base.delete(id)
      model.drafts.delete(id)
      model.pending.delete(id)
      model.known.delete(id)
      run.session.queued = run.session.queued.filter((change) => change.path !== relativePathFor(id))
      return
    }
    case 'externalDelete': {
      if (!model.disk.has(id)) return
      run.vault.deleteFile(relativePathFor(id))
      queueChange(run.session, relativePathFor(id), 'D')
      await deliverWatcher(run.session)
      modelWatcher(run)
      model.disk.delete(id)
      model.base.delete(id)
      model.drafts.delete(id)
      model.known.delete(id)
      return
    }
    case 'blankTab': {
      // A restored tab holds a blank copy of an object the app does not know is in
      // the vault: the app saves it create-only, so it can never replace a file.
      if (model.known.has(id) || viewOf(run.session, id)) return
      const object = taskWith(id, { name: 'Untitled', status: 'new', dueDate: '', urgent: false, updatedAt: tick(run) })
      run.session.state = [...run.session.state, object]
      await saveThroughApp(run, id, { createOnly: true, object })
      if (!model.known.has(id)) run.session.state = run.session.state.filter((candidate) => candidate !== object)
      return
    }
    case 'discardDraft': {
      if (!viewOf(run.session, id) || !model.drafts.has(id)) return
      const reloaded = await reloadObjectFromDisk(run.session.root, kind, id)
      const disk = model.disk.get(id)
      expect(reloaded ? fieldsOf(reloaded as TaskRecord) : undefined).toEqual(disk)
      run.session.state = run.session.state.map((object) => (object.id === id && reloaded ? reloaded : object))
      model.drafts.delete(id)
      if (disk) model.base.set(id, disk)
      expect(readInbox(run.vault).some((entry) => entry.id === localSaveConflictId(relativePathFor(id)))).toBe(false)
      return
    }
    case 'saveOver': {
      if (!viewOf(run.session, id) || !model.drafts.has(id)) return
      await saveThroughApp(run, id, { preferLocal: true })
      return
    }
    case 'relaunch': {
      // Quit: unsaved drafts are flushed (a clash stays in the conflict inbox);
      // changes the watcher has not delivered are only picked up by the rebuild.
      for (const draftId of [...model.drafts.keys()]) await saveThroughApp(run, draftId)
      const hadPending = run.session.queued.length > 0
      if (!hadPending) await expectIndexMatchesVault(run.session, run.vault, 'device index at quit')
      model.drafts.clear()
      run.session = await openSession(run.vault, (candidate) => model.drafts.has(candidate))
      model.pending.clear()
      model.base = new Map(model.disk)
      model.known = new Set(model.disk.keys())
      await expectIndexMatchesVault(run.session, run.vault, 'device index rebuilt at relaunch')
      return
    }
  }
}

async function checkInvariants(run: Run, step: string) {
  const disk = Object.fromEntries(diskTasks(run.vault))
  const model = Object.fromEntries(run.model.disk)
  expect(disk, `${step}: vault != model`).toEqual(model)
  const indexMatch = run.session.queued.length === 0 ? await expectIndexMatchesVault(run.session, run.vault, `${step}: device index`) : null
  const inbox = readInbox(run.vault)
  for (const entry of inbox) {
    expect(run.model.conflictPaths.has(String(entry.objectPath)), `${step}: unexpected conflict entry ${String(entry.objectPath)}`).toBe(true)
  }
  return {
    disk,
    model,
    inboxPaths: inbox.map((entry) => String(entry.objectPath)),
    conflictPaths: [...run.model.conflictPaths],
    index: indexMatch?.index ?? null,
    expectedIndex: indexMatch?.expected ?? null,
  }
}

const initialFieldsArb: fc.Arbitrary<Fields> = fc.record({
  name: nameArb,
  status: fc.constantFrom('new', 'open', 'done'),
  dueDate: fc.constantFrom('', '2026-05-19', '2026-06-19', '2026-05-20', '2026-06-20'),
  urgent: fc.boolean(),
  updatedAt: fc.constant('2026-06-30T00:00:00.000Z'),
})
const initialVaultArb = fc.tuple(fc.option(initialFieldsArb), fc.option(initialFieldsArb), fc.option(initialFieldsArb))

async function runScenario(initial: ReadonlyArray<Fields | null>, ops: readonly Op[]) {
  const vault = createTestVault({ cleanup: false })
  const model: Model = { disk: new Map(), base: new Map(), drafts: new Map(), pending: new Set(), known: new Set(), conflictPaths: new Set() }
  let api: TestVaultApi | null = null
  try {
    for (const [slot, fields] of initial.entries()) {
      if (!fields) continue
      vault.writeObject(kind, taskWith(at(slots, slot), fields))
      model.disk.set(at(slots, slot), fields)
      model.base.set(at(slots, slot), fields)
      model.known.add(at(slots, slot))
    }
    api = vault.installElectronApi()
    const session = await openSession(vault, (id) => model.drafts.has(id))
    const run: Run = { vault, api, session, model, clock: 0 }
    for (const [index, op] of ops.entries()) {
      await runOp(run, op)
      await checkInvariants(run, `step ${index} ${JSON.stringify(op)}`)
    }
    await deliverWatcher(run.session)
    modelWatcher(run)
    const shown = await checkInvariants(run, 'final')
    if (shown.index === null || shown.expectedIndex === null) throw new Error('final device index was not read')
    return shown
  } finally {
    if (api) releaseMocks(api)
    clearObjectBases()
    vault.cleanup()
  }
}

/** Seed 1392600111 (batch m61): a second delete of a re-created id wrote its undo manifest into the first delete's folder. */
const recreatedDelete: Op[] = [
  { op: 'create', slot: 0, name: 'Alpha' }, { op: 'appDelete', slot: 0 },
  { op: 'create', slot: 0, name: 'Alpha' }, { op: 'appDelete', slot: 0 },
]

describe('vault save boundary + index: model-based', () => {
  it('index == vault, external edits never lost, clashes land in the conflict inbox', async () => {
    const shown = await runScenario([null, null, null], recreatedDelete)
    expect(shown.disk, 'external edits are not lost').toEqual(shown.model)
    expect(shown.inboxPaths.filter((path) => !shown.conflictPaths.includes(path)), 'clashes land in the conflict inbox').toEqual([])
    expect(shown.index, 'index == vault').toEqual(shown.expectedIndex)
    await assertProperty(
      'vault save boundary + index',
      fc.asyncProperty(initialVaultArb, operationSequence(opArb, 25), async (initial, ops) => {
        const run = await runScenario(initial, ops)
        expect(run.disk, 'external edits are not lost').toEqual(run.model)
        expect(run.inboxPaths.filter((path) => !run.conflictPaths.includes(path)), 'clashes land in the conflict inbox').toEqual([])
        expect(run.index, 'index == vault').toEqual(run.expectedIndex)
      }),
      { runs: 30, deepRuns: 1500, examples: [[[null, null, null], recreatedDelete]] },
    )
  }, propertyTestTimeout())
})
