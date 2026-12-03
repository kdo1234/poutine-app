import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import type { RoutineRecord } from '../domain/types'
import { createTestVault } from '../test/testVaultFactory'
import { createRoutineService } from './routineService'
import { noRecurringChains } from '../test/routineVaultHarness'
import { saveWorkspaceObject } from './vault'
import { clearObjectBases } from './vaultObjectBaseRevisions'
import { patchedObjectFromDisk } from './vaultObjectPatch'
import { routineRecord } from '../test/recordFixtures'
import { slashPath } from '../domain/vaultPathIdentity'

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  clearObjectBases()
})

const schedulePath = 'routine/routine_briefing1.toml'



function vaultWithSchedule(onDisk: RoutineRecord) {
  const vault = createTestVault({
    files: { [schedulePath]: `${serializeWorkspaceObject('routine', onDisk, { preserveUnknownFrom: null })}notes = "kept by the user"\n` },
  })
  vault.installElectronApi()
  return vault
}

describe('a routine run and the routine file', () => {
  it('a scheduler run writes its run record and leaves the routine file as it is on disk (RD-8)', async () => {
    // The read model is stale: the user edited the prompt on disk after the row was indexed.
    const readModelRow = routineRecord({ id: 'routine_briefing1', name: 'Daily briefing', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'Summarize my day.', modelProvider: 'openai', model: 'gpt-schedule', runsOnDeviceId: 'device_test', createdAt: '2026-07-01T15:00:00.000Z', updatedAt: '2026-07-01T15:00:00.000Z', pinned: false, archived: false })
    const vault = vaultWithSchedule(routineRecord({ id: 'routine_briefing1', name: 'Daily briefing', cron: '0 5 * * *', enabled: true, actionType: 'prompt', modelProvider: 'openai', model: 'gpt-schedule', runsOnDeviceId: 'device_test', createdAt: '2026-07-01T15:00:00.000Z', updatedAt: '2026-07-01T15:00:00.000Z', pinned: false, archived: false, prompt: 'Edited on disk while the run was in flight.' }))
    const root = vault.root

    await createRoutineService({
      acquireRunLease: async () => true,
      localDeviceId: () => 'device_test',
      loadRoutines: () => [readModelRow],
      readRoutine: async () => readModelRow,
      lastRunOccurrence: () => '2026-07-05T12:00:00.000Z',
      ...noRecurringChains,
      saveObject: (kind, object) => saveWorkspaceObject(root, kind, object).then(() => undefined),
      patchObject: async (kind, id, patch) => {
        const patched = await patchedObjectFromDisk(root, kind, id, patch)
        if (patched) await saveWorkspaceObject(root, kind, patched.next)
      },
      runModel: vi.fn(async () => ({ content: 'ok' })),
      defaultModel: () => ({ provider: 'ollama', model: 'app-default' }),
      publishJobs: () => undefined,
      now: () => new Date('2026-07-06T16:00:00.000Z'),
    }).tick()

    const text = vault.readFile(schedulePath)
    const saved = parseWorkspaceObjectForKind(text, 'routine') as RoutineRecord
    expect(saved.prompt).toBe('Edited on disk while the run was in flight.')
    expect(saved).toMatchObject({ modelProvider: 'openai', model: 'gpt-schedule', updatedAt: '2026-07-01T15:00:00.000Z' })
    expect(text).toBe(`${serializeWorkspaceObject('routine', routineRecord({ id: 'routine_briefing1', name: 'Daily briefing', cron: '0 5 * * *', enabled: true, actionType: 'prompt', modelProvider: 'openai', model: 'gpt-schedule', runsOnDeviceId: 'device_test', createdAt: '2026-07-01T15:00:00.000Z', updatedAt: '2026-07-01T15:00:00.000Z', pinned: false, archived: false, prompt: 'Edited on disk while the run was in flight.' }), { preserveUnknownFrom: null })}notes = "kept by the user"\n`)
    expect(vault.listFiles().some((file) => slashPath(file.path).includes('/report/'))).toBe(true)
  })

  it('patchedObjectFromDisk returns null when the object file is gone', async () => {
    const vault = createTestVault()
    vault.installElectronApi()

    await expect(patchedObjectFromDisk(vault.root, 'routine', 'routine_missing', { name: 'x' })).resolves.toBeNull()
  })
})
