// @vitest-environment node
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { vaultPathForObject } from '../domain/objectSchemas'
import { objectKindForId } from '../domain/objectKindConfig'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import { emailBornPersonId } from '../domain/personEmailBornId'
import { personEmails } from '../domain/personRecord'
import type { ObjectKind, PersonRecord, TaskRecord, TeamRecord, WorkspaceObject } from '../domain/types'
import { type PoutineIndex } from '../services/sqliteIndex'
import { createWorkspaceIndex } from '../test/nodeSqliteIndex'
import { assertProperty, operationSequence, propertyTestTimeout } from '../test/propertyTesting'
import type { ObjectMutationReport, SaveManyRequest } from './objectMutationCoordinator'
import { runPersonMergeConvergence } from './personMergeConvergence'
import { currentUserAfterPersonMerges } from './personCurrentUserRedirect'
import { testReadModelReader } from '../test/readModelTestClient'
import type { ReadModelReader } from '../services/readModel/client/types'
import { at } from '../test/at';

/**
 * Model-based test that people are never merged without the user (FR69, FR70, FR72):
 * people created by email or by name, emails added later (so addresses are shared,
 * across case variants, including the role address team@ and the placeholder none@),
 * same-name people, references from tasks / teams / the current user,
 * and a reopen after any step (REAL read model: person_emails / object_refs /
 * person_merged_ids, the REAL convergence pass and current-user redirect, real
 * serializer).
 *
 * After every reopen:
 *   - nothing was written: every file is byte-identical, none deleted (opening a
 *     vault writes nothing, however many people share an address);
 *   - every person ever created still exists with exactly the emails given to it;
 *   - every reference (task assignee, team member, current user)
 *     still names the person it was given.
 */

const vaultRoot = '/vault/people'
const vaultId = 'vault_prop'
const emailPool = ['alex@example.com', 'ALEX@Example.com', 'morgan@example.com', 'team@example.com', 'none@example.com', 'NONE@example.com', 'riley@example.com'] as const
const namePool = ['Alex', 'Morgan', 'Riley', 'Casey'] as const

type PersonSlot = number
type Op =
  | { op: 'createByEmail'; email: number }
  | { op: 'createByName'; name: number }
  | { op: 'addEmail'; person: PersonSlot; email: number }
  | { op: 'link'; person: PersonSlot; other: PersonSlot }
  | { op: 'assignTask'; task: number; person: PersonSlot }
  | { op: 'teamMember'; person: PersonSlot }
  | { op: 'currentUser'; person: PersonSlot }
  | { op: 'reopen' }

const personSlotArb = fc.nat({ max: 3 })
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ op: fc.constant('createByEmail' as const), email: fc.nat({ max: emailPool.length - 1 }) }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('createByName' as const), name: fc.nat({ max: namePool.length - 1 }) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('addEmail' as const), person: personSlotArb, email: fc.nat({ max: emailPool.length - 1 }) }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant('link' as const), person: personSlotArb, other: personSlotArb }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('assignTask' as const), task: fc.nat({ max: 2 }), person: personSlotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('teamMember' as const), person: personSlotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('currentUser' as const), person: personSlotArb }) },
  { weight: 3, arbitrary: fc.constant({ op: 'reopen' as const }) },
)

// ---------------------------------------------------------------------------
// Devices

/** A device: the vault's files (text), its device-local current user, and its
 *  read model (reindexed incrementally over the files, as after a sync or a reopen). */
type Device = { files: Map<string, string>; currentUser: string; clock: number; index: PoutineIndex | null; reader?: ReadModelReader }

function stamp(device: Device) {
  device.clock += 1
  return new Date(Date.UTC(2026, 6, 1, 0, 0, device.clock)).toISOString()
}

function readObject<T extends WorkspaceObject>(device: Device, kind: ObjectKind, id: string): T | null {
  const text = device.files.get(vaultPathForObject(kind, id))
  return text === undefined ? null : parseWorkspaceObjectForKind(text, kind) as T
}

function writeObject(device: Device, kind: ObjectKind, object: WorkspaceObject) {
  device.files.set(vaultPathForObject(kind, object.id), serializeWorkspaceObject(kind, object, { preserveUnknownFrom: null }))
}

function allObjects(device: Device): WorkspaceObject[] {
  const objects: WorkspaceObject[] = []
  for (const [path, text] of device.files) {
    const id = path.slice(path.lastIndexOf('/') + 1).replace(/\.(toml|md)$/u, '')
    const kind = objectKindForId(id)
    if (kind) objects.push(parseWorkspaceObjectForKind(text, kind))
  }
  return objects
}

function people(device: Device) {
  return allObjects(device).filter((object): object is PersonRecord => object.id.startsWith('person_'))
}

/** Reindex: the first build creates the read model; later ones update it from the
 *  files (unchanged rows skipped, rows of deleted files pruned). */
async function reindex(device: Device, order?: (objects: WorkspaceObject[]) => WorkspaceObject[]) {
  const objects = order ? order(allObjects(device)) : allObjects(device)
  if (!device.index) {
    device.index = (await createWorkspaceIndex(vaultRoot, [], [], objects)).index
  } else {
    const rebuild = device.index.startRebuild(vaultRoot)
    rebuild.add(objects, [])
    rebuild.finish({ pruneMissing: true })
  }
  // The read-model client over the device's index (the same database across reindexes).
  device.reader ??= testReadModelReader(device.index)
  return device.reader
}

function newDevice(): Device {
  return { files: new Map(), currentUser: '', clock: 0, index: null }
}

/** Reopen: reindex, then the real convergence pass and current-user redirect with this
 *  device's files behind them (what usePersonMergeConvergence runs on open and on change). */
async function reopen(device: Device) {
  const readModel = await reindex(device)
  await runPersonMergeConvergence({
    readModel,
    // Like the real repository: a file that is not there is a read error.
    loadObject: async (kind, id) => {
      const object = readObject(device, kind, id)
      const path = vaultPathForObject(kind, id)
      return object
        ? { status: 'loaded' as const, kind, id, path, object, fromCache: false }
        : { status: 'error' as const, kind, id, path, error: 'ENOENT', cause: 'read' as const }
    },
    saveManyObjectMutations: async (request: SaveManyRequest) => {
      for (const mutation of request.mutations) {
        writeObject(device, mutation.kind, mutation.object)
      }
      return { ok: true, entries: [], pending: [], succeeded: [], failed: [], rolledBack: [], unreconciledObjectIds: [] } as ObjectMutationReport
    },
    personFileAbsent: async (personId) => !device.files.has(vaultPathForObject('person', personId)),
  })
  const redirected = await currentUserAfterPersonMerges(device.currentUser, readModel, (id) => device.files.has(vaultPathForObject('person', id)))
  if (redirected) device.currentUser = redirected
}

// ---------------------------------------------------------------------------
// Reference model: who was created with which emails, and what names whom

type Model = {
  /** Every person ever created, by creation slot. */
  slots: string[]
  emails: Map<string, Set<string>>
  taskRefs: Map<string, Set<string>>
  teamRefs: Set<string>
  currentUser: string
}

const modelEmail = (raw: string) => raw.trim().toLowerCase()

function personForSlot(model: Model, slot: PersonSlot) {
  return model.slots.length === 0 ? null : model.slots[slot % model.slots.length]
}

function applyOp(device: Device, model: Model, op: Op, counter: { names: number }) {
  switch (op.op) {
    case 'createByEmail': {
      const email = at(emailPool, op.email)
      const id = emailBornPersonId(email, vaultId)
      // The same address always lands on the same email-born file: creating it again attaches.
      if (device.files.has(vaultPathForObject('person', id))) return
      const createdAt = stamp(device)
      writeObject(device, 'person', createBlankObjectRecord('person', { id, firstName: email.split('@')[0], emails: [email], createdAt, updatedAt: createdAt } as Partial<PersonRecord>) as PersonRecord)
      model.slots.push(id)
      model.emails.set(id, new Set([modelEmail(email)]))
      return
    }
    case 'createByName': {
      counter.names += 1
      const id = `person_n${String(counter.names).padStart(4, '0')}`
      const createdAt = stamp(device)
      writeObject(device, 'person', createBlankObjectRecord('person', { id, firstName: namePool[op.name], lastName: 'Example', createdAt, updatedAt: createdAt } as Partial<PersonRecord>) as PersonRecord)
      model.slots.push(id)
      model.emails.set(id, new Set())
      return
    }
    case 'addEmail':
    case 'link': {
      // addEmail: an address from the pool; link: someone enters another person's address on this person.
      const id = personForSlot(model, op.person)
      const person = id ? readObject<PersonRecord>(device, 'person', id) : null
      const otherId = op.op === 'link' ? personForSlot(model, op.other) : null
      const other = otherId ? readObject<PersonRecord>(device, 'person', otherId) : null
      const email = op.op === 'addEmail' ? emailPool[op.email] : other ? personEmails(other)[0] : undefined
      if (!id || !person || !email || personEmails(person).includes(modelEmail(email))) return
      writeObject(device, 'person', { ...person, emails: [...(person.emails ?? []), email], updatedAt: stamp(device) } as PersonRecord)
      model.emails.get(id)!.add(modelEmail(email))
      return
    }
    case 'assignTask': {
      const target = personForSlot(model, op.person)
      if (!target) return
      const taskId = `task_prop000${op.task + 1}`
      const existing = readObject<TaskRecord>(device, 'task', taskId)
      const task = existing ?? createBlankObjectRecord('task', { id: taskId, name: `Task ${op.task + 1}`, createdAt: stamp(device) } as Partial<TaskRecord>) as TaskRecord
      if (task.assignees.includes(target)) return
      writeObject(device, 'task', { ...task, assignees: [...task.assignees, target], updatedAt: stamp(device) })
      model.taskRefs.set(taskId, new Set([...(model.taskRefs.get(taskId) ?? []), target]))
      return
    }
    case 'teamMember': {
      const id = personForSlot(model, op.person)
      if (!id) return
      const existing = readObject<TeamRecord>(device, 'team', 'team_prop0001')
      const team = existing ?? createBlankObjectRecord('team', { id: 'team_prop0001', name: 'Team', createdAt: stamp(device) } as Partial<TeamRecord>) as TeamRecord
      if (team.members.includes(id)) return
      writeObject(device, 'team', { ...team, members: [...team.members, id], updatedAt: stamp(device) })
      model.teamRefs.add(id)
      return
    }
    case 'currentUser': {
      const id = personForSlot(model, op.person)
      if (!id) return
      device.currentUser = id
      model.currentUser = id
      return
    }
    case 'reopen':
      return
  }
}

function byCodePoint(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

function sortedIds(values: Iterable<string>) {
  return [...values].sort(byCodePoint)
}

function addressKey(id: string, emails: Iterable<string>) {
  return `${id}=${sortedIds(emails).join(',')}`
}

/** After a reopen: every person, address and reference is exactly as it was given. */
function checkAgainstModel(device: Device, model: Model, label: string) {
  const onDisk = people(device)
  const personIds = sortedIds(onDisk.map((person) => person.id))
  const slots = sortedIds(model.slots)
  expect(personIds, `${label}: nobody merged away`).toEqual(slots)
  for (const person of onDisk) expect(new Set(personEmails(person)), `${label}: emails of ${person.id}`).toEqual(model.emails.get(person.id))
  const addresses = onDisk.map((person) => addressKey(person.id, personEmails(person))).sort(byCodePoint)
  const modelAddresses = slots.map((id) => addressKey(id, model.emails.get(id) ?? [])).sort(byCodePoint)
  const taskAssignees = [...model.taskRefs.entries()].map(([taskId, targets]) => {
    const assignees = new Set(readObject<TaskRecord>(device, 'task', taskId)!.assignees)
    expect(assignees, `${label}: ${taskId} assignees`).toEqual(targets)
    return `${taskId}=${sortedIds(assignees).join(',')}`
  }).sort(byCodePoint)
  const modelTaskAssignees = [...model.taskRefs.entries()].map(([taskId, targets]) => `${taskId}=${sortedIds(targets).join(',')}`).sort(byCodePoint)
  const teamMembers = model.teamRefs.size === 0 ? [] : sortedIds(readObject<TeamRecord>(device, 'team', 'team_prop0001')!.members)
  if (model.teamRefs.size > 0) expect(new Set(teamMembers), `${label}: team`).toEqual(model.teamRefs)
  const modelTeamMembers = sortedIds(model.teamRefs)
  expect(device.currentUser, `${label}: current user`).toBe(model.currentUser)
  return { personIds, slots, addresses, modelAddresses, taskAssignees, modelTaskAssignees, teamMembers, modelTeamMembers, currentUser: device.currentUser, modelCurrentUser: model.currentUser }
}

async function runScenario(ops: readonly Op[]) {
  const device = newDevice()
  const model: Model = { slots: [], emails: new Map(), taskRefs: new Map(), teamRefs: new Set(), currentUser: '' }
  const counter = { names: 0 }
  try {
    for (const [step, op] of ops.entries()) {
      applyOp(device, model, op, counter)
      if (op.op !== 'reopen') continue
      const before = new Map(device.files)
      await reopen(device)
      expect(device.files, `step ${step}: a reopen writes nothing`).toEqual(before)
      checkAgainstModel(device, model, `step ${step}`)
    }
    const before = new Map(device.files)
    await reopen(device)
    expect(device.files, 'final reopen writes nothing').toEqual(before)
    return { filesBefore: before, filesAfter: new Map(device.files), ...checkAgainstModel(device, model, 'final') }
  } finally {
    device.index?.db.close()
  }
}

/** Alice and Bob share the role address team@; three placeholders share none@ (one upper-case). */
const sharedRoleAddress: Op[] = [
  { op: 'createByEmail', email: 0 }, { op: 'createByEmail', email: 2 }, { op: 'addEmail', person: 0, email: 3 }, { op: 'addEmail', person: 1, email: 3 },
  { op: 'createByName', name: 0 }, { op: 'createByName', name: 1 }, { op: 'createByName', name: 2 },
  { op: 'addEmail', person: 2, email: 4 }, { op: 'addEmail', person: 3, email: 4 }, { op: 'addEmail', person: 0, email: 5 },
  { op: 'assignTask', task: 0, person: 1 }, { op: 'currentUser', person: 1 }, { op: 'reopen' },
]

/** Two people with one real address (case variants): a suggestion, never a merge. */
const sharedRealAddress: Op[] = [
  { op: 'createByEmail', email: 0 }, { op: 'createByName', name: 0 }, { op: 'addEmail', person: 1, email: 1 }, { op: 'teamMember', person: 1 }, { op: 'reopen' },
]

describe('people are never merged without the user: model-based', () => {
  it('a reopen writes nothing and keeps every person, address and reference, whatever people share', async () => {
    const shown = await runScenario(sharedRealAddress)
    expect(shown.filesAfter, 'a reopen writes nothing').toEqual(shown.filesBefore)
    expect(shown.personIds, 'nobody merged away').toEqual(shown.slots)
    expect(shown.addresses, 'each person keeps the addresses it was given').toEqual(shown.modelAddresses)
    expect(shown.taskAssignees, 'task assignees still name the person they were given').toEqual(shown.modelTaskAssignees)
    expect(shown.teamMembers, 'team members still name the person they were given').toEqual(shown.modelTeamMembers)
    expect(shown.currentUser, 'current user').toBe(shown.modelCurrentUser)
    await assertProperty(
      'people never auto-merged',
      fc.asyncProperty(operationSequence(opArb, 30), async (ops) => {
        const run = await runScenario(ops)
        expect(run.filesAfter, 'a reopen writes nothing').toEqual(run.filesBefore)
        expect(run.personIds, 'nobody merged away').toEqual(run.slots)
        expect(run.addresses, 'each person keeps the addresses it was given').toEqual(run.modelAddresses)
        expect(run.taskAssignees, 'task assignees still name the person they were given').toEqual(run.modelTaskAssignees)
        expect(run.teamMembers, 'team members still name the person they were given').toEqual(run.modelTeamMembers)
        expect(run.currentUser, 'current user').toBe(run.modelCurrentUser)
      }),
      { runs: 15, deepRuns: 500, examples: [[sharedRoleAddress], [sharedRealAddress]] },
    )
  }, propertyTestTimeout())
})
