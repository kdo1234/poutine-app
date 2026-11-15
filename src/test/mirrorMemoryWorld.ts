import { recordWithDefaults } from '../domain/newRecord'
import { deviceAssignmentField } from '../domain/deviceAssignment'
import type { MirrorClashConflict } from '../domain/trackerMirror/mirrorConflicts'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory, type MirrorConflictInbox, type MirrorPeoplePort, type MirrorRecordStore, type MirrorTaskStore, type MirrorTrackerAccountStore } from '../domain/trackerMirror/mirrorPorts'
import type { MirrorLink, MirrorRecord } from '../domain/trackerMirror/mirrorTypes'
import { personDirectoryFromCandidates } from '../domain/personResolver'
import type { PersonRecord, TaskRecord } from '../domain/types'

/**
 * An in-memory Poutine side for tracker-mirror end-to-end tests: tasks,
 * people (with `[external] trackerAccounts`, like createAppMirrorTrackerAccounts),
 * records and the conflict inbox, counting task and person writes.
 */
export type MirrorMemoryWorld = {
  tasks: Map<string, TaskRecord>
  people: PersonRecord[]
  savedRecords: MirrorRecord[]
  conflicts: Map<string, MirrorClashConflict>
  taskWrites: number
  personWrites: number
  taskStore: MirrorTaskStore
  records: MirrorRecordStore
  inbox: MirrorConflictInbox
  accounts: MirrorTrackerAccountStore
  peoplePort(options: { now: () => Date; vaultId?: string }): MirrorPeoplePort
  /** What Settings → People does: the tracker account key goes on the chosen person. */
  mapAccount(personId: string, key: string): void
}

/** A mock-tracker link into `project_alpha`, run by `device_a`. */
export function mirrorTestLink(siteUrl: string, overrides: Partial<MirrorLink> = {}): MirrorLink {
  return { id: 'mirror_one', tracker: 'mock', siteUrl, external: { projectKey: 'MOCK' }, poutineProjectId: 'project_alpha', ...deviceAssignmentField('device_a'), enabled: true, createdAt: '2026-09-01T00:00:00Z', ...overrides }
}

/** A new task of `project_alpha`. */
export function mirrorTestTask(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', { id, name: id, status: 'new', assignees: [], urgent: false, projectId: 'project_alpha', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', ...overrides })
}

/** A person's `[external] trackerAccounts` (the flat external table holds any value). */
export function personTrackerAccountKeys(person: PersonRecord | undefined): string[] {
  const value = person?.external?.trackerAccounts
  return Array.isArray(value) ? [...value] : []
}

export function createMirrorMemoryWorld(people: PersonRecord[] = []): MirrorMemoryWorld {
  const world: MirrorMemoryWorld = {
    tasks: new Map(),
    people,
    savedRecords: [],
    conflicts: new Map(),
    taskWrites: 0,
    personWrites: 0,
    taskStore: {
      listProjectTasks: (id) => Promise.resolve([...world.tasks.values()].filter((candidate) => candidate.projectId === id).map((candidate) => ({ ...candidate }))),
      readTask: (id) => Promise.resolve(world.tasks.has(id) ? { ...world.tasks.get(id) as TaskRecord } : null),
      createTask: (record) => {
        world.taskWrites += 1
        world.tasks.set(record.id, { ...record })
        return Promise.resolve()
      },
      patchTask: (id, patch) => {
        world.taskWrites += 1
        world.tasks.set(id, { ...world.tasks.get(id) as TaskRecord, ...patch })
        return Promise.resolve()
      },
    },
    records: {
      load: () => Promise.resolve(structuredClone(world.savedRecords)),
      save: (_linkId, next) => {
        world.savedRecords = structuredClone(next)
        return Promise.resolve()
      },
    },
    inbox: {
      openConflictIds: () => Promise.resolve(new Set(world.conflicts.keys())),
      record: (conflict) => {
        world.conflicts.set(conflict.id, conflict)
        return Promise.resolve()
      },
    },
    accounts: {
      personFor: (key) => world.people.find((candidate) => personTrackerAccountKeys(candidate).includes(key))?.id ?? null,
      accountsOf: (personId) => personTrackerAccountKeys(world.people.find((candidate) => candidate.id === personId)),
      add: (personId, key) => {
        world.personWrites += 1
        world.people = world.people.map((candidate) => (candidate.id === personId
          ? { ...candidate, external: { ...candidate.external, trackerAccounts: [...new Set([...personTrackerAccountKeys(candidate), key])].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)) } }
          : candidate))
        return Promise.resolve()
      },
    },
    peoplePort: ({ now, vaultId = 'vault_test' }) => createMirrorPeoplePort({
      people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates(world.people)),
      createPerson: (created) => {
        world.personWrites += 1
        world.people.push(created)
        return Promise.resolve()
      },
      vaultId,
      now,
      trackerAccounts: world.accounts,
    }),
    mapAccount: (personId, key) => {
      world.people = world.people.map((candidate) => (candidate.id === personId ? { ...candidate, external: { ...candidate.external, trackerAccounts: [key] } } : candidate))
    },
  }
  return world
}
