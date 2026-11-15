import { defaultSaveOf } from '../../test/kindSaveHarness'
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoutineRecord } from '../../domain/types'
import { type SaveObjectRequest, makeEmptyObjectMutationReport } from '../objectMutationCoordinator'
import { makeRoutineOrchestrators, type RoutineOrchestratorContext } from './routineOrchestrators'
import { bindRoutinePanelVault } from './routinePanelVaults'
import { at } from '../../test/at';
import { forgetOpenedDraft, openedDraftRecord } from '../openedDrafts'
import { shownAppError } from '../../test/shownAppError'

function context(overrides: Partial<RoutineOrchestratorContext> = {}) {
  const saved: SaveObjectRequest[] = []
  const ctx = {
    workspaceReady: true,
    routineRecords: [],
    draftField: (_key: string, _field: string, fallback: unknown) => fallback,
    patchDrafts: vi.fn(),
    saveObjectMutation: vi.fn(async (request: SaveObjectRequest) => { saved.push(request); return makeEmptyObjectMutationReport() }),
    showAppError: vi.fn(),
    routineEditorState: () => ({ valid: true }),
    openRoutinePanel: vi.fn(),
    localDeviceId: () => 'device_creating_mac',
    ...overrides,
  } as unknown as RoutineOrchestratorContext
  return { ctx, saved }
}

afterEach(() => {
  bindRoutinePanelVault('routine_x', undefined)
})

describe('routineCreateFromButton — "Runs on" defaults to the creating device', () => {
  function openedRoutine(ctx: RoutineOrchestratorContext) {
    const id = String(vi.mocked(ctx.openRoutinePanel).mock.calls[0]?.[0])
    const routine = openedDraftRecord('routine', id)
    forgetOpenedDraft(id)
    return routine
  }

  it.each(['blank', 'daily-briefing'] as const)('a new %s routine opens on this device, unsaved', (template) => {
    const { ctx, saved } = context()
    makeRoutineOrchestrators(ctx).routineCreateFromButton({ template })
    expect(openedRoutine(ctx)?.runsOnDeviceId).toBe('device_creating_mac')
    expect(saved).toHaveLength(0)
  })

  it('a typed name is a draft and the 05:00 briefing preset does not replace it', () => {
    const { ctx, saved } = context()
    makeRoutineOrchestrators(ctx).routineCreateFromButton({ display: 'New routine', template: 'daily-briefing' })
    const routine = openedRoutine(ctx)
    expect(ctx.patchDrafts).toHaveBeenCalledWith(routine?.id, { name: 'New routine' })
    expect(routine?.enabled === true && routine.cron === '0 5 * * *').toBe(false)
    expect(routine?.prompt).toBe('')
    expect(saved).toHaveLength(0)
  })

  it('saving writes the device chosen in the "Runs on" picker', async () => {
    const { ctx, saved } = context({ draftField: ((_key: string, field: string, fallback: unknown) => field === 'runsOnDeviceId' ? 'sync-phone' : fallback) as RoutineOrchestratorContext['draftField'] })
    const record = { id: 'routine_x', name: 'x', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'p', runsOnDeviceId: 'sync-mac', createdAt: '', updatedAt: '' } as RoutineRecord
    defaultSaveOf('routine', ctx)(record)
    await vi.waitFor(() => expect(saved).toHaveLength(1))
    expect((at(saved, 0).object as RoutineRecord).runsOnDeviceId).toBe('sync-phone')
  })

  it('LR2: turning a routine on stamps enabledAt; a save that leaves it on or off does not', async () => {
    const off = { id: 'routine_x', name: 'x', cron: '0 5 * * *', enabled: false, actionType: 'prompt', prompt: 'p', runsOnDeviceId: 'sync-mac', createdAt: '', updatedAt: '' } as RoutineRecord
    const turnOn = context({ draftField: (_key: string, field: string, fallback: unknown) => (field === 'enabled' ? true : fallback) })
    defaultSaveOf('routine', turnOn.ctx)(off)
    await vi.waitFor(() => expect(turnOn.saved).toHaveLength(1))
    const saved = at(turnOn.saved, 0).object as RoutineRecord
    expect(saved.enabled).toBe(true)
    expect(saved.enabledAt).toBe(saved.updatedAt)
    const stayOn = context()
    defaultSaveOf('routine', stayOn.ctx)({ ...off, enabled: true, enabledAt: '2026-07-01T08:00:00.000Z' })
    await vi.waitFor(() => expect(stayOn.saved).toHaveLength(1))
    expect((at(stayOn.saved, 0).object as RoutineRecord).enabledAt).toBe('2026-07-01T08:00:00.000Z')
  })

  it('saving an edited routine keeps the device it runs on', async () => {
    const { ctx, saved } = context()
    const record = { id: 'routine_x', name: 'x', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'p', runsOnDeviceId: 'device_other', createdAt: '', updatedAt: '' } as RoutineRecord
    defaultSaveOf('routine', ctx)(record)
    await vi.waitFor(() => expect(saved).toHaveLength(1))
    expect((at(saved, 0).object as RoutineRecord).runsOnDeviceId).toBe('device_other')
  })

  it('saves a routine open in another vault through that vault, not the primary', async () => {
    const { ctx, saved } = context()
    const writer = vi.fn(async () => undefined)
    bindRoutinePanelVault('routine_x', 'vault_other', writer)
    const record = { id: 'routine_x', name: 'x', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'p', createdAt: '', updatedAt: '' } as RoutineRecord
    expect(defaultSaveOf('routine', ctx)(record)).toBe(true)
    await vi.waitFor(() => expect(writer).toHaveBeenCalledWith('vault_other', expect.objectContaining({ id: 'routine_x' })))
    expect(saved).toHaveLength(0)
  })

  it('refuses a routine whose vault is not open on this device', () => {
    const { ctx, saved } = context()
    bindRoutinePanelVault('routine_x', 'vault_other', () => 'missing')
    const record = { id: 'routine_x', name: 'x', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'p', createdAt: '', updatedAt: '' } as RoutineRecord
    expect(defaultSaveOf('routine', ctx)(record)).toBe(false)
    expect(saved).toHaveLength(0)
    expect(ctx.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'routine/routine_x.toml', message: 'This vault is not open on this device.' }))
  })
})
