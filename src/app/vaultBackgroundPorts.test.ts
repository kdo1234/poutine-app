import { recordWithDefaults } from '../domain/newRecord'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { ObjectKind, TaskRecord, WorkspaceObject } from '../domain/types'
import { objectKindForId } from '../domain/objectKindConfig'
import { nodeTestIndex } from '../test/readModelTestDb'
import { personRecordFixture } from '../test/recordFixtures'
import { createRoutineService } from '../services/routineService'
import { installMultiVaultApi } from '../test/multiVaultTestApi'
import { testReadModelReader } from '../test/readModelTestClient'
import { createTestVault, type TestVault } from '../test/testVaultFactory'
import { createMountedVaultSession, type MountedVaultSession } from './mountedVaultSession'
import { loadRoutineRecurringChainHeads, routineRecurringOccurrenceTaken } from './routineReadModel'
import { routineRunContext } from './routinePromptContext'
import { createVaultBackgroundPorts, type VaultBackgroundPorts } from './vaultBackgroundPorts'
import { slashPath } from '../domain/vaultPathIdentity'

let session: MountedVaultSession | null = null
afterEach(async () => {
  await session?.dispose()
  session = null
})

const recurring = (id: string, name: string): TaskRecord => (recordWithDefaults('task', {
  id, name, status: 'done', assignees: [], urgent: false, recurrence: 'daily', dueDate: '2026-07-06',
  createdAt: '2026-07-01T08:00:00.000Z', updatedAt: '2026-07-01T08:00:00.000Z',
}))

async function vault(vaultId: string, objects: WorkspaceObject[]) {
  const test = createTestVault({ objects: objects.map((object) => ({ kind: objectKindForId(object.id) as ObjectKind, object })) })
  test.writeSettings('settings.yaml', `format: poutine.settings.v1\nvaultId: ${vaultId}\nname: ${vaultId}\nsystemPrompt: ""\n`)
  await test.rebuildIndex()
  // The vault's rows as the device index holds them (keyed by its vault id).
  const index = nodeTestIndex({ vaultId })
  index.indexWorkspace([], [], objects, test.root)
  return Object.assign(test, { index })
}

const taskFiles = (test: TestVault) => test.listFiles().filter((file) => slashPath(file.path).includes('/task/')).map((file) => slashPath(file.path).replace(/^.*\/task\//u, '')).sort()

/** The scheduler's recurring step over one vault's ports (as src/app/routineRuntime.ts wires them). */
function schedulerOver(ports: VaultBackgroundPorts, now: Date) {
  return createRoutineService({
    acquireRunLease: async () => true,
    localDeviceId: () => 'device_test',
    stillMounted: ports.isMounted,
    loadRoutines: () => [],
    readRoutine: async () => null,
    lastRunOccurrence: () => undefined,
    loadRecurringChainHeads: (today) => loadRoutineRecurringChainHeads(ports.reader, today),
    readTask: async (id) => (await ports.readObject('task', id)) as TaskRecord | null,
    taskFilePresent: (id) => ports.objectFilePresence('task', id),
    recurringOccurrenceTaken: (rootId, date) => routineRecurringOccurrenceTaken(ports.reader, rootId, date),
    saveObject: (kind, object, options) => ports.saveObject(kind, object, options),
    patchObject: (kind, id, patch) => ports.patchObject(kind, id, patch),
    runModel: vi.fn(async () => ({ content: 'ok' })),
    defaultModel: () => ({ provider: 'ollama', model: 'm' }),
    publishJobs: () => undefined,
    now: () => now,
  })
}

describe('a mounted vault\'s background ports (multi-vault: each vault runs with its own ports)', () => {
  it('a vault mounted beside the main one reads and writes only that vault, and is refused once it leaves the window', async () => {
    const personal = await vault('vault_personal', [recurring('task_rootp001', 'Personal chore')])
    const work = await vault('vault_work', [recurring('task_rootw001', 'Work standup')])
    const api = installMultiVaultApi([personal, work])
    session = createMountedVaultSession()
    await session.mount(personal.root)
    const runtime = await session.mount(work.root)
    // The window's reader is the main (personal) vault's; the ports bind it to the work vault.
    const reader = testReadModelReader(personal.index, { vaultId: 'vault_personal', others: { [runtime.vaultId]: work.index } })
    const ports = createVaultBackgroundPorts({ runtime, reader, isMounted: () => session?.runtime(runtime.vaultId)?.writeCoordinator === runtime.writeCoordinator })
    api.accessLog.length = 0

    const result = await schedulerOver(ports, new Date(2026, 6, 6, 16, 0)).tick()

    expect(result.createdTaskIds).toEqual(['task_rootw001_20260707'])
    expect(taskFiles(work)).toEqual(['task_rootw001.toml', 'task_rootw001_20260707.toml'])
    expect(taskFiles(personal)).toEqual(['task_rootp001.toml'])
    expect(api.accessLog.filter((entry) => !slashPath(entry.path).startsWith(`${slashPath(work.root)}/`))).toEqual([])

    // The vault leaves the window while a background run still holds its ports: nothing is written anywhere.
    await session.unmount(runtime.vaultId)
    expect(ports.isMounted()).toBe(false)
    await expect(ports.saveObject('task', recurring('task_late0001', 'Late'), { createOnly: true })).rejects.toThrow(/no longer open/u)
    await expect(ports.patchObject('task', 'task_rootw001', { name: 'x' })).rejects.toThrow(/no longer open/u)
    expect(taskFiles(work)).toEqual(['task_rootw001.toml', 'task_rootw001_20260707.toml'])
    expect((parseWorkspaceObjectForKind(work.readFile('task/task_rootw001.toml'), 'task') as TaskRecord).name).toBe('Work standup')
  })

  it('a report-shaped save with no previous version is a create: it never writes over a file (READ-3)', async () => {
    const work = await vault('vault_work', [recurring('task_rootw001', 'Work standup')])
    installMultiVaultApi([work])
    session = createMountedVaultSession()
    const runtime = await session.mount(work.root)
    const ports = createVaultBackgroundPorts({ runtime, reader: testReadModelReader(null), isMounted: () => true })

    const report = await ports.saveObjectMutation({ kind: 'task', object: recurring('task_rootw001', 'Blank over it'), source: 'orchestrator' })

    expect(report.ok).toBe(false)
    expect((parseWorkspaceObjectForKind(work.readFile('task/task_rootw001.toml'), 'task') as TaskRecord).name).toBe('Work standup')
  })

  it('writes a queued-approvals file through the vault coordinator and refuses a path that leaves the vault', async () => {
    const work = await vault('vault_grants', [recurring('task_rootw001', 'Work standup')])
    installMultiVaultApi([work])
    session = createMountedVaultSession()
    const runtime = await session.mount(work.root)
    const ports = createVaultBackgroundPorts({
      runtime,
      reader: testReadModelReader(null),
      isMounted: () => session?.runtime(runtime.vaultId)?.writeCoordinator === runtime.writeCoordinator,
    })
    const body = '{"format":"poutine.queued-writes.v1","grants":[]}\n'
    await ports.writeVaultText('.poutine/runtime/queued-approvals.json', body)
    expect(work.readFile('.poutine/runtime/queued-approvals.json')).toBe(body)
    await expect(ports.writeVaultText('../outside.txt', 'no')).rejects.toThrow(/leaves the vault/)
    await expect(ports.writeVaultText('/../outside.txt', 'no')).rejects.toThrow(/leaves the vault/)
    await session.unmount(runtime.vaultId)
    await expect(ports.writeVaultText('.poutine/runtime/queued-approvals.json', body)).rejects.toThrow(/no longer open/)
  })

  it('a scheduled run\'s context comes from its own vault, and its people are the ones its tasks name', async () => {
    const personal = await vault('vault_personal', [{ ...recurring('task_rootp001', 'Personal chore'), status: 'open' }])
    const work = await vault('vault_work', [{ ...recurring('task_rootw001', 'Work standup'), status: 'open', assignees: ['person_casey'] }, personRecordFixture({ id: 'person_casey', firstName: 'Casey', lastName: 'Example' }), personRecordFixture({ id: 'person_taylor', firstName: 'Taylor', lastName: 'Sample' })])
    const reader = testReadModelReader(personal.index, { vaultId: 'vault_personal', others: { vault_work: work.index } }).withScope('vault_work')

    const context = await routineRunContext(reader, { id: 'routine_brief', reads: ['dueToday', 'people'] }, '2026-07-06')
    expect(context.workspaceContext).toContain('Work standup')
    expect(context.workspaceContext).not.toContain('Personal chore')
    expect(context.peopleContext).toBe('- Casey Example')
  })
})
