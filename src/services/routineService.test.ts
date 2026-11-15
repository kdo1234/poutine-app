import { recordWithDefaults } from '../domain/newRecord'
import { describe, expect, it, vi } from 'vitest'

import { createRoutineRunLease } from './routineRunLease'
import { vaultObjectPatchFields } from './vaultObjectPatch'
import { seriesBeingDeleted } from '../domain/recurringTaskMaterialization'
import { createRoutineService, QueuedApprovalsRunError, RoutineAgentNotStartedError, RoutineOfflineSkipError, routineReportWriteAttempts, type RoutineServiceDeps } from './routineService'
import { sandboxAgentModelConfig, routineModelConfig, routineModelLabel, resolveRoutineModel } from '../domain/routineModel'
import { noRecurringChains, routineVaultHarness } from '../test/routineVaultHarness'
import { createTestVault } from '../test/testVaultFactory'
import type { BackgroundJob } from '../domain/backgroundJob'
import type { ChatMessage, ModelConfig, ObjectKind, ReportRecord, RoutineRecord, TaskRecord, WorkspaceObject } from '../domain/types'
import { formatWeekdayName } from '../domain/dateDisplay'
import { routineManualRunReportId, routineRequestRunReportId, routineRunReportId } from '../domain/routineCreation'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import { testPlatformApi } from '../test/testPlatformApi'
import { routineReads } from '../domain/routineReads'
import { at } from '../test/at';
import { at as itemAt } from '../test/at';

const briefingSlot = new Date(2026, 6, 6, 5, 0)
const briefingSlotReportId = routineRunReportId('routine_briefing1', briefingSlot)
const briefingManualReportId = routineManualRunReportId('routine_briefing1', new Date(2026, 6, 6, 9, 0))

function routine(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  return recordWithDefaults('routine', {
    id: 'routine_briefing1',
    name: 'Daily briefing',
    cron: '0 5 * * *',
    enabled: true,
    actionType: 'prompt',
    prompt: 'Summarize my day.',
    runsOnDeviceId: 'device_test',
    createdAt: new Date(2026, 6, 1, 8, 0).toISOString(),
    updatedAt: new Date(2026, 6, 1, 8, 0).toISOString(),
    pinned: false,
    archived: false,
    ...overrides,
  })
}

type SavedObject = { kind: ObjectKind; object: WorkspaceObject; patch?: Readonly<Record<string, unknown>> }

function makeDeps(overrides: Partial<RoutineServiceDeps> = {}) {
  const saved: SavedObject[] = []
  let jobs: BackgroundJob[] = []
  const deps: RoutineServiceDeps = {
    acquireRunLease: async () => true,
    localDeviceId: () => 'device_test',
    loadRoutines: () => [routine()],
    readRoutine: async (id) => (await deps.loadRoutines()).find((item) => item.id === id) ?? null,
    // The newest run record ran yesterday's 05:00 slot.
    lastRunOccurrence: () => new Date(2026, 6, 5, 5, 0).toISOString(),
    ...noRecurringChains,
    hasRunReport: () => false,
    saveObject: async (kind, object) => { saved.push({ kind, object }) },
    patchObject: async (kind, id, patch) => {
      const fields = vaultObjectPatchFields({ id } as WorkspaceObject, patch)
      saved.push({ kind, object: { id, ...fields } as WorkspaceObject, patch: fields })
    },
    runModel: vi.fn(async () => ({ content: 'Generated briefing body' })),
    defaultModel: () => ({ provider: 'ollama', model: 'default-model' }),
    publishJobs: (update) => { jobs = update(jobs) },
    datePolicy: () => 'Use the current date only.',
    runContext: async () => ({ peopleContext: 'People context.', workspaceContext: '{"today": []}' }),
    now: () => new Date(2026, 6, 6, 9, 0),
    ...overrides,
  }
  return { deps, saved, jobs: () => jobs }
}

describe('routineService tick', () => {
  it('catches up the missed slot, writes an ok run record (trigger, slot), and stamps nothing on the routine', async () => {
    const { deps, saved, jobs } = makeDeps()
    const service = createRoutineService(deps)

    const result = await service.tick()

    expect(result.ranRoutineIds).toEqual(['routine_briefing1'])
    expect(result.failedRoutineIds).toEqual([])
    expect(result.createdReportIds).toHaveLength(1)

    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report.body).toBe('Generated briefing body')
    expect(report.status).toBe('ok')
    expect(report.routineId).toBe('routine_briefing1')
    expect(report.generatedAt).toBeTruthy()
    expect(report.title).toContain('Daily briefing')
    // F7: a catch-up says which slot it was and when it ran.
    expect(report.title).toMatch(/Missed .* run \(ran .*\)/u)
    expect(report).toMatchObject({ trigger: 'catch-up', occurrence: briefingSlot.toISOString(), id: briefingSlotReportId })
    // "Last run" is the newest run record: nothing is written on the routine (RD-8).
    expect(saved.filter((item) => item.kind === 'routine')).toEqual([])

    const job = jobs().find((item) => item.type === 'routine')
    expect(job?.phase).toBe('complete')
    expect(job?.sourceTabId).toBe(`report:${report.id}`)
  })

  it('B16: a run records the model that answered and how long it took; a failed one keeps both, a skipped one has neither', async () => {
    let clock = new Date(2026, 6, 8, 5, 0, 0)
    const runModel = vi.fn(async () => {
      clock = new Date(clock.getTime() + 2500)
      return { content: 'ok' }
    })
    const records: ReportRecord[] = []
    const { deps } = makeDeps({ runModel, now: () => clock, saveObject: async (_kind, object) => { records.push(object as ReportRecord) } })
    await createRoutineService(deps).runNow('routine_briefing1')
    expect(records.at(-1)).toMatchObject({ status: 'ok', model: 'ollama/default-model', durationMs: 2500 })
    expect(records.at(-1)?.reads).toEqual(routineReads({}))
    runModel.mockImplementationOnce(async () => { clock = new Date(clock.getTime() + 400); throw new Error('Model unreachable') })
    await createRoutineService(deps).runNow('routine_briefing1')
    expect(records.at(-1)).toMatchObject({ status: 'error', model: 'ollama/default-model', durationMs: 400 })
  })

  it('an offline skip is recorded as a skipped run, not an error, and gives the run lease back', async () => {
    const records: ReportRecord[] = []
    const releaseRunLease = vi.fn(async () => undefined)
    const runModel = vi.fn(async () => { throw new RoutineOfflineSkipError('the device was offline for 5 minutes, so anthropic could not be reached.') })
    const { deps } = makeDeps({ runModel, releaseRunLease, saveObject: async (_kind, object) => { records.push(object as ReportRecord) } })
    await createRoutineService(deps).runNow('routine_briefing1')
    expect(records.at(-1)).toMatchObject({ status: 'skipped' })
    expect(records.at(-1)?.body).toContain('offline')
    expect(releaseRunLease).toHaveBeenCalledTimes(1)
  })

  it('includes the routine prompt, date policy, people context, and workspace context in the model call', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const localeTags: unknown[] = []
    const original = Date.prototype.toLocaleDateString
    const localeSpy = vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      localeTags.push(locales)
      return original.call(this, locales, options)
    })
    const { deps } = makeDeps({ runModel })
    try {
      await createRoutineService(deps).tick()
    } finally {
      localeSpy.mockRestore()
    }

    expect(runModel).toHaveBeenCalledTimes(1)
    const [model, messages] = runModel.mock.calls[0] as unknown as [
      { provider: string; model: string },
      Array<{ content: string }>,
    ]
    expect(model).toEqual({ provider: 'ollama', model: 'default-model' })
    const prompt = at(messages, 0).content
    expect(prompt).toContain('Summarize my day.')
    expect(prompt).toContain('### Date Policy')
    expect(prompt).toContain('Use the current date only.')
    expect(prompt).toContain('### People Context')
    expect(prompt).toContain('People context.')
    expect(prompt).toContain('### Workspace Context')
    expect(prompt).toContain('{"today": []}')
    expect(prompt).toContain('2026-07-06')
    expect(prompt).toContain(`- weekday: ${formatWeekdayName(new Date(2026, 6, 6, 9, 0))}`)
    expect(localeTags).not.toContain('en-US')
  })

  it('runs a sandbox routine through the agent provider and writes the report', async () => {
    const runModel = vi.fn(async () => ({ content: 'Sandbox agent result' }))
    const { deps, saved } = makeDeps({
      loadRoutines: () => [routine({ actionType: 'sandbox', modelProvider: 'anthropic', model: 'claude-haiku-4-5' })],
      runModel,
    })
    const service = createRoutineService(deps)

    const result = await service.tick()

    expect(result.ranRoutineIds).toEqual(['routine_briefing1'])
    // Sandbox runs always dispatch to the agent provider (the Python sidecar),
    // regardless of the routine's model override — the override is a hint for
    // the sidecar's bridge run_model calls, not for the run itself.
    expect(runModel).toHaveBeenCalledWith(sandboxAgentModelConfig, expect.anything(), expect.anything())
    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report.body).toBe('Sandbox agent result')
    expect(report.status).toBe('ok')
  })

  it('a sandbox run that fails before its agent starts is told as agentNotStarted; one that fails in the agent is not', async () => {
    const early = makeDeps({ loadRoutines: () => [routine({ actionType: 'sandbox' })], runModel: vi.fn(async () => { throw new RoutineAgentNotStartedError('Open the main vault.') }) })
    expect((await createRoutineService(early.deps).tick()).runs[0]).toMatchObject({ failed: true, agentNotStarted: true })
    const inAgent = makeDeps({ loadRoutines: () => [routine({ actionType: 'sandbox' })], runModel: vi.fn(async () => { throw new Error('agent crashed') }) })
    const run = (await createRoutineService(inAgent.deps).tick()).runs[0]
    expect(run).toMatchObject({ failed: true })
    expect(run).not.toHaveProperty('agentNotStarted')
  })

  it('an error after writes were queued is an error report that lists those writes', async () => {
    const runModel = vi.fn(async () => { throw new QueuedApprovalsRunError('The agent stopped.', ['Delete an object (Harbor)']) })
    const { deps, saved } = makeDeps({ loadRoutines: () => [routine({ actionType: 'sandbox', writeApproval: 'queue' })], runModel })
    const result = await createRoutineService(deps).tick()
    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report.status).toBe('error')
    expect(report.approvalNote).toBe('Delete an object (Harbor)')
    expect(report.body).toContain('The agent stopped.')
    expect(report.body).toContain('Delete an object (Harbor)')
    expect(result.runs[0]).toMatchObject({ failed: true })
  })

  it('B7: a routine-trigger write that was queued is needs-approval and lists the writes', async () => {
    const runModel = vi.fn(async () => ({ content: 'Agent stopped', queuedApprovalLabels: ['Delete an object (Harbor)'] }))
    const { deps, saved } = makeDeps({
      loadRoutines: () => [routine({ actionType: 'sandbox', writeApproval: 'queue' })],
      runModel,
    })
    const result = await createRoutineService(deps).tick()
    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report.status).toBe('needs-approval')
    expect(report.approvalNote).toBe('Delete an object (Harbor)')
    expect(report.body).toContain('Agent stopped')
    expect(report.body).toContain('Delete an object (Harbor)')
    expect(report.body).toContain('8:00 AM')
    expect(result.runs[0]).toMatchObject({ needsApproval: true, failed: false })
    expect(result.failedRoutineIds).toEqual([])
    expect(runModel).toHaveBeenCalledWith(sandboxAgentModelConfig, expect.anything(), expect.objectContaining({ writeApproval: 'queue' }))
  })

  it('writes an error report when a sandbox run fails', async () => {
    const { deps, saved } = makeDeps({
      loadRoutines: () => [routine({ actionType: 'sandbox' })],
      runModel: vi.fn(async () => { throw new Error('sandbox runtime unavailable') }),
    })
    const service = createRoutineService(deps)

    const result = await service.tick()

    expect(result.failedRoutineIds).toEqual(['routine_briefing1'])
    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report.status).toBe('error')
    expect(report.body).toContain('sandbox runtime unavailable')
  })

  it('uses the routine model override when present', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps } = makeDeps({
      runModel,
      loadRoutines: () => [routine({ modelProvider: 'anthropic', model: 'claude-x', modelBaseUrl: 'http://relay.local' })],
    })
    await createRoutineService(deps).tick()

    const [modelArg] = runModel.mock.calls[0] as unknown as [{ provider: string; model: string; baseUrl?: string }]
    expect(modelArg).toEqual({ provider: 'anthropic', model: 'claude-x', baseUrl: 'http://relay.local' })
  })

  it('writes an error run record when the model call fails', async () => {
    const { deps, saved, jobs } = makeDeps({
      runModel: vi.fn(async () => { throw new Error('model offline') }),
    })
    const result = await createRoutineService(deps).tick()

    expect(result.failedRoutineIds).toEqual(['routine_briefing1'])
    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report.status).toBe('error')
    expect(report.body).toContain('model offline')
    expect(report.body).toContain('0 5 * * *')
    expect(jobs().find((item) => item.type === 'routine')?.phase).toBe('error')
  })

  it('F7/SJ9: every tick result reaches onTickResult, the launch tick too, with each finished and failed run', async () => {
    const onTickResult = vi.fn()
    const { deps } = makeDeps({
      onTickResult,
      loadRoutines: () => [routine(), routine({ id: 'routine_digest01', name: 'Digest' })],
      runModel: vi.fn(async (_model, _messages, run) => {
        if (run?.routineId === 'routine_digest01') throw new Error('model offline')
        return { content: 'ok' }
      }),
    })
    const service = createRoutineService(deps)
    service.start()
    await vi.waitFor(() => expect(onTickResult).toHaveBeenCalledTimes(1))
    service.stop()
    expect(at(onTickResult.mock.calls, 0)[0].runs).toEqual([
      { routineId: 'routine_briefing1', routineName: 'Daily briefing', actionType: 'prompt', reportId: expect.any(String), failed: false },
      { routineId: 'routine_digest01', routineName: 'Digest', actionType: 'prompt', reportId: expect.any(String), failed: true },
    ])
  })

  it('skips routines that are not due and disabled routines', async () => {
    const { deps, saved } = makeDeps({
      loadRoutines: () => [routine({ id: 'routine_ran00001' }), routine({ id: 'routine_disabled', enabled: false })],
      lastRunOccurrence: (id) => (id === 'routine_ran00001' ? new Date(2026, 6, 6, 5, 0).toISOString() : undefined),
    })
    const result = await createRoutineService(deps).tick()

    expect(result.ranRoutineIds).toEqual([])
    expect(saved).toHaveLength(0)
  })

  it.each([
    ['assigned to a different device', [routine({ runsOnDeviceId: 'device_other_phone' })]],
    ['unassigned (it is never claimed by running it, RD-15)', [routine({ runsOnDeviceId: undefined }), routine({ id: 'routine_blank001', runsOnDeviceId: '  ' })]],
  ])('never runs a routine %s', async (_case, routines) => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps, saved } = makeDeps({ runModel, localDeviceId: () => 'device_this_mac', loadRoutines: () => routines })
    const result = await createRoutineService(deps).tick()

    expect(runModel).not.toHaveBeenCalled()
    expect(result.ranRoutineIds).toEqual([])
    expect(saved).toEqual([])
  })

  it('LR3/FR29: after weeks of missed occurrences it runs once, the LATEST missed slot', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps, saved } = makeDeps({ runModel, lastRunOccurrence: () => new Date(2026, 5, 6, 5, 0).toISOString() })
    await createRoutineService(deps).tick()
    expect(runModel).toHaveBeenCalledTimes(1)
    expect(saved.find((item) => item.kind === 'report')?.object.id).toBe(briefingSlotReportId)
  })

  it('RD-2: an empty prompt is never dispatched: no model call, no report', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps, saved } = makeDeps({ runModel, loadRoutines: () => [routine({ prompt: '  \n ' })] })
    expect((await createRoutineService(deps).tick()).ranRoutineIds).toEqual([])
    await expect(createRoutineService(deps).runNow('routine_briefing1')).resolves.toEqual({ status: 'no-prompt' })
    expect(runModel).not.toHaveBeenCalled()
    expect(saved).toEqual([])
  })

  it('LR1: a wake at 4:59 records the missed slot as skipped (next run soon) and runs only 5:00', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    let clock = new Date(2026, 6, 8, 4, 59)
    const records: ReportRecord[] = []
    const { deps } = makeDeps({
      runModel,
      now: () => clock,
      lastRunOccurrence: () => records.map((report) => report.occurrence ?? '').sort().at(-1) ?? new Date(2026, 6, 6, 5, 0).toISOString(),
      hasRunReport: (_id, reportId) => records.some((report) => report.id === reportId),
      saveObject: async (_kind, object) => { records.push(object as ReportRecord) },
    })
    const service = createRoutineService(deps)
    await service.wake()
    expect(runModel).not.toHaveBeenCalled()
    expect(records.map((report) => [report.status, report.trigger, report.occurrence])).toEqual([['skipped', 'catch-up', new Date(2026, 6, 7, 5, 0).toISOString()]])
    for (const minute of [0, 1, 2, 3]) {
      clock = new Date(2026, 6, 8, 5, minute)
      await service.tick()
    }
    expect(runModel).toHaveBeenCalledTimes(1)
    expect(records.at(-1)).toMatchObject({ status: 'ok', trigger: 'scheduled', occurrence: new Date(2026, 6, 8, 5, 0).toISOString() })
  })

  it('F7/SJ9: a skipped slot is not a run the user is told about', async () => {
    const { deps } = makeDeps({ now: () => new Date(2026, 6, 8, 4, 59) })
    const result = await createRoutineService(deps).wake()
    expect(result.createdReportIds).toHaveLength(1)
    expect(result.runs).toEqual([])
  })

  it('K3: prunes the routine\'s runs past retention after each run it writes', async () => {
    const pruneRuns = vi.fn(async () => undefined)
    const { deps } = makeDeps({ pruneRuns })
    await createRoutineService(deps).tick()
    expect(pruneRuns).toHaveBeenCalledWith('routine_briefing1')
  })

  it('waits when the newest run record cannot be read (READ-2)', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps } = makeDeps({ runModel, lastRunOccurrence: () => null })
    expect((await createRoutineService(deps).tick()).ranRoutineIds).toEqual([])
    expect(runModel).not.toHaveBeenCalled()
  })

  it('runs nothing when another window holds the routine lease', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const loadRecurringChainHeads = vi.fn(() => [{ headId: 'task_root0001', rootId: 'task_root0001' }])
    const { deps, saved } = makeDeps({ runModel, acquireRunLease: async () => false, loadRecurringChainHeads })

    const result = await createRoutineService(deps).tick()

    expect(runModel).not.toHaveBeenCalled()
    expect(loadRecurringChainHeads).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    expect(result).toEqual({ ranRoutineIds: [], failedRoutineIds: [], createdReportIds: [], createdTaskIds: [], runs: [] })
  })

  it('does not overlap ticks', async () => {
    let resolveModel: (value: { content: string }) => void = () => undefined
    const runModel = vi.fn(() => new Promise<{ content: string }>((resolve) => { resolveModel = resolve }))
    const { deps } = makeDeps({ runModel })
    const service = createRoutineService(deps)

    const first = service.tick()
    await vi.waitFor(() => expect(runModel).toHaveBeenCalledTimes(1))
    const second = await service.tick()
    expect(second.ranRoutineIds).toEqual([])
    resolveModel({ content: 'ok' })
    const firstResult = await first
    expect(firstResult.ranRoutineIds).toEqual(['routine_briefing1'])
    expect(runModel).toHaveBeenCalledTimes(1)
  })

  it('starts and stops the interval timer', () => {
    vi.useFakeTimers()
    try {
      const { deps } = makeDeps({ loadRoutines: () => [] })
      const service = createRoutineService(deps)
      expect(service.isRunning()).toBe(false)
      service.start(60_000)
      expect(service.isRunning()).toBe(true)
      service.start(60_000)
      service.stop()
      expect(service.isRunning()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('routine — a tick that cannot read the vault', () => {
  it('start() reports the failed tick to onTickError and leaves no unhandled rejection (a folder that is a copy refuses its reads)', async () => {
    vi.useFakeTimers()
    try {
      const refusal = new Error('This folder is a copy of another vault.')
      const onTickError = vi.fn()
      const { deps } = makeDeps({ loadRoutines: () => Promise.reject(refusal) })
      const service = createRoutineService({ ...deps, onTickError })
      service.start(60_000)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(onTickError).toHaveBeenCalledWith(refusal)
      expect(onTickError).toHaveBeenCalledTimes(2)
      service.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('routine — runner device and one run per slot (U3)', () => {
  it('the runner catches up on launch: start() runs a missed occurrence right away, not a full interval later', async () => {
    vi.useFakeTimers()
    try {
      const runModel = vi.fn(async () => ({ content: 'ok' }))
      const { deps } = makeDeps({ runModel, loadRoutines: () => [routine({ runsOnDeviceId: 'device_test' })] })
      const service = createRoutineService(deps)
      service.start(60_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(runModel).toHaveBeenCalledTimes(1)
      service.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the runner catches up on wake: wake() ticks at once', async () => {
    let lastRun = new Date(2026, 6, 6, 5, 0).toISOString()
    let clock = new Date(2026, 6, 6, 9, 0)
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps } = makeDeps({
      runModel,
      now: () => clock,
      lastRunOccurrence: () => lastRun,
      saveObject: async (_kind, object) => { lastRun = (object as ReportRecord).occurrence ?? lastRun },
    })
    const service = createRoutineService(deps)
    expect((await service.wake()).ranRoutineIds).toEqual([])
    clock = new Date(2026, 6, 7, 7, 30) // slept through 05:00
    expect((await service.wake()).ranRoutineIds).toEqual(['routine_briefing1'])
    expect(runModel).toHaveBeenCalledTimes(1)
  })

  it('a non-runner device never runs the routine — not on launch, wake, or tick', async () => {
    vi.useFakeTimers()
    try {
      const runModel = vi.fn(async () => ({ content: 'ok' }))
      const { deps, saved } = makeDeps({ runModel, localDeviceId: () => 'device_phone', loadRoutines: () => [routine({ runsOnDeviceId: 'device_mac' })] })
      const service = createRoutineService(deps)
      service.start(60_000)
      await service.wake()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      service.stop()
      expect(runModel).not.toHaveBeenCalled()
      expect(saved).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('two windows on one device run a due routine once (device-local lease)', async () => {
    const leaseStore = new Map<string, string>()
    const storage = { getItem: (key: string) => leaseStore.get(key) ?? null, setItem: (key: string, value: string) => { leaseStore.set(key, value) } }
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const windows = ['window-1', 'window-2'].map((holderId) => {
      const lease = createRoutineRunLease('/vault', { api: testPlatformApi(), deviceId: 'device_test', holderId, storage })
      return createRoutineService(makeDeps({ runModel, acquireRunLease: () => lease.acquire(), loadRoutines: () => [routine({ runsOnDeviceId: 'device_test' })] }).deps)
    })

    const results = await Promise.all(windows.map((service) => service.tick()))

    expect(runModel).toHaveBeenCalledTimes(1)
    expect(results.flatMap((result) => result.ranRoutineIds)).toEqual(['routine_briefing1'])
  })

  it('same-slot outputs converge: two runs of one occurrence write the same report id', async () => {
    const first = makeDeps({ loadRoutines: () => [routine({ runsOnDeviceId: 'device_a' })], localDeviceId: () => 'device_a' })
    const second = makeDeps({ loadRoutines: () => [routine({ runsOnDeviceId: 'device_a' })], localDeviceId: () => 'device_a', now: () => new Date(2026, 6, 6, 9, 7) })

    const [a, b] = await Promise.all([createRoutineService(first.deps).tick(), createRoutineService(second.deps).tick()])

    expect(a.createdReportIds).toHaveLength(1)
    expect(b.createdReportIds).toEqual(a.createdReportIds)
  })
})

describe('routine — unattended agent runs (A2)', () => {
  it('passes the routine to the agent run (routine trigger, id and name)', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps } = makeDeps({ runModel, loadRoutines: () => [routine({ actionType: 'sandbox', runsOnDeviceId: 'device_test' })] })
    await createRoutineService(deps).tick()
    expect(runModel).toHaveBeenCalledWith(sandboxAgentModelConfig, expect.anything(), { routineId: 'routine_briefing1', routineName: 'Daily briefing', writeApproval: 'queue' })
  })
})

describe('routine — an earlier device id is not this device', () => {
  it('does not run a routine assigned to an earlier id', async () => {
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    const { deps } = makeDeps({
      runModel,
      localDeviceId: () => 'sync-mac',
      loadRoutines: () => [routine({ runsOnDeviceId: 'device_legacy' }), routine({ id: 'routine_new00001', runsOnDeviceId: '' })],
    })
    const result = await createRoutineService(deps).tick()
    expect(result.ranRoutineIds).toEqual([])
    expect(runModel).not.toHaveBeenCalled()
  })
})

describe('routine — Test run (U3, RD-1)', () => {
  it("a routine with a bad file isn't treated as gone: the run rejects, not-found is never answered, and nothing runs", async () => {
    const runModel = vi.fn(async () => ({ content: 'never' }))
    const { deps, saved } = makeDeps({ runModel, loadRoutines: () => [], readRoutine: async () => { throw new Error('Unable to read routine/routine_briefing1.toml: bad') } })
    const service = createRoutineService(deps)
    await expect(service.runNow('routine_briefing1')).rejects.toThrow(/Unable to read/u)
    await expect(service.previewInput('routine_briefing1')).rejects.toThrow(/Unable to read/u)
    expect(runModel).not.toHaveBeenCalled()
    expect(saved).toEqual([])
  })

  it('test-runs an Off routine from its file: a run record with trigger test and no slot', async () => {
    const runModel = vi.fn(async () => ({ content: 'manual run' }))
    const off = routine({ runsOnDeviceId: 'device_mac', enabled: false })
    const { deps, saved } = makeDeps({
      runModel,
      localDeviceId: () => 'device_mac',
      loadRoutines: () => [],
      readRoutine: async (id) => (id === off.id ? off : null),
    })
    const outcome = await createRoutineService(deps).runNow('routine_briefing1')
    expect(outcome).toEqual({ status: 'ran', reportId: briefingManualReportId })
    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report).toMatchObject({ trigger: 'test', body: 'manual run' })
    expect(report.occurrence).toBeUndefined()
  })

  it('runs a routine that is not due right now on the runner device and writes a report', async () => {
    const runModel = vi.fn(async () => ({ content: 'manual run' }))
    const { deps, saved } = makeDeps({
      runModel,
      localDeviceId: () => 'device_mac',
      loadRoutines: () => [routine({ runsOnDeviceId: 'device_mac' })],
      lastRunOccurrence: () => new Date(2026, 6, 6, 5, 0).toISOString(),
    })
    const service = createRoutineService(deps)
    expect((await service.tick()).ranRoutineIds).toEqual([])

    const outcome = await service.runNow('routine_briefing1')

    // A manual run's report id is never a slot's (the 09:00 slot keeps its own UTC id).
    expect(outcome).toEqual({ status: 'ran', reportId: briefingManualReportId })
    expect(runModel).toHaveBeenCalledTimes(1)
    expect((saved.find((item) => item.kind === 'report')?.object as ReportRecord).body).toBe('manual run')
  })

  it('refuses on a device that does not run the routine', async () => {
    const runModel = vi.fn(async () => ({ content: 'x' }))
    const { deps, saved } = makeDeps({ runModel, localDeviceId: () => 'device_phone', loadRoutines: () => [routine({ runsOnDeviceId: 'device_mac' })] })
    await expect(createRoutineService(deps).runNow('routine_briefing1')).resolves.toEqual({ status: 'not-runner' })
    expect(runModel).not.toHaveBeenCalled()
    expect(saved).toEqual([])
  })

  it('refuses when another window holds the lease, or the routine is missing', async () => {
    const held = makeDeps({ acquireRunLease: async () => false })
    await expect(createRoutineService(held.deps).runNow('routine_briefing1')).resolves.toEqual({ status: 'lease-held' })
    const missing = makeDeps()
    await expect(createRoutineService(missing.deps).runNow('routine_nope')).resolves.toEqual({ status: 'not-found' })
  })

  it('does not overlap a tick in progress', async () => {
    let resolveModel: (value: { content: string }) => void = () => undefined
    const runModel = vi.fn(() => new Promise<{ content: string }>((resolve) => { resolveModel = resolve }))
    const { deps } = makeDeps({ runModel })
    const service = createRoutineService(deps)
    const tick = service.tick()
    await vi.waitFor(() => expect(runModel).toHaveBeenCalledTimes(1))
    await expect(service.runNow('routine_briefing1')).resolves.toEqual({ status: 'busy' })
    resolveModel({ content: 'ok' })
    await tick
  })
})

describe('routine — Run on Mac now (K4), chat runs and Preview', () => {
  const requestedAt = new Date(2026, 6, 6, 8, 30)
  const requested = routine({ enabled: false, runRequestedAt: requestedAt.toISOString() })

  it('runs an Off routine\'s request once on its Mac, trigger phone-request, and never again once its report exists', async () => {
    const runModel = vi.fn(async () => ({ content: 'phone asked' }))
    const written = new Set<string>()
    const { deps, saved } = makeDeps({
      runModel,
      loadRoutines: () => [],
      loadRunRequests: async () => [requested],
      hasRunReport: (_id, reportId) => written.has(reportId),
      saveObject: async (kind, object) => { written.add(object.id); saved.push({ kind, object }) },
    })
    const service = createRoutineService(deps)
    const first = await service.tick()
    const report = saved.find((item) => item.kind === 'report')?.object as ReportRecord
    expect(report).toMatchObject({ id: routineRequestRunReportId(requested.id, requestedAt), trigger: 'phone-request', body: 'phone asked' })
    expect(report.title).toContain('Run on Mac now')
    expect(first.runs).toEqual([expect.objectContaining({ routineId: requested.id, reportId: report.id, failed: false })])
    await service.tick()
    expect(runModel).toHaveBeenCalledTimes(1)
  })

  it('leaves a request to its own Mac, and drops one older than a day', async () => {
    const runModel = vi.fn(async () => ({ content: 'x' }))
    const otherMac = makeDeps({ runModel, loadRoutines: () => [], localDeviceId: () => 'device_phone', loadRunRequests: async () => [requested] })
    await createRoutineService(otherMac.deps).tick()
    const stale = makeDeps({ runModel, loadRoutines: () => [], loadRunRequests: async () => [routine({ runRequestedAt: new Date(2026, 6, 5, 8, 0).toISOString() })] })
    await createRoutineService(stale.deps).tick()
    expect(runModel).not.toHaveBeenCalled()
    expect([...otherMac.saved, ...stale.saved]).toEqual([])
  })

  it('a chat run refuses an Off routine from its file, with no model call and no report; a Test run of the same file still runs (RD-1)', async () => {
    const runModel = vi.fn(async () => ({ content: 'ran' }))
    const off = routine({ runsOnDeviceId: 'device_mac', enabled: false })
    const { deps, saved } = makeDeps({ runModel, localDeviceId: () => 'device_mac', readRoutine: async () => off })
    const service = createRoutineService(deps)
    await expect(service.runNow(off.id, 'chat')).resolves.toEqual({ status: 'disabled' })
    expect(runModel).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    await expect(service.runNow(off.id, 'test')).resolves.toMatchObject({ status: 'ran' })
  })

  it.each([['chat', true], ['test', false]] as const)('only a chat run is approvedInChat (SEC-10): %s', async (trigger, approvedInChat) => {
    const runModel = vi.fn(async () => ({ content: 'ran' }))
    const { deps } = makeDeps({ runModel, readRoutine: async () => routine({ actionType: 'sandbox', writeApproval: 'queue', runsOnDeviceId: 'device_test' }) })
    await createRoutineService(deps).runNow('routine_briefing1', trigger)
    const given = runModel.mock.calls[0] as unknown as [unknown, unknown, Record<string, unknown>]
    expect(given[2]?.approvedInChat === true).toBe(approvedInChat)
  })

  it.each(['allow', 'deny', 'queue'] as const)('a chat run hands the model the Writes setting from the file: %s', async (writeApproval) => {
    const runModel = vi.fn(async () => ({ content: 'ran' }))
    const { deps } = makeDeps({ runModel, readRoutine: async () => routine({ actionType: 'sandbox', writeApproval, runsOnDeviceId: 'device_test' }) })
    await createRoutineService(deps).runNow('routine_briefing1', 'chat')
    expect(runModel).toHaveBeenCalledWith(sandboxAgentModelConfig, expect.anything(), expect.objectContaining({ writeApproval }))
  })

  it('a chat run is trigger chat, and Preview is exactly the input the run sends', async () => {
    const runModel = vi.fn(async (_model: ModelConfig, _messages: ChatMessage[]) => ({ content: 'from chat' }))
    const { deps, saved } = makeDeps({ runModel, now: () => new Date(2026, 6, 6, 9, 0) })
    const service = createRoutineService(deps)
    const preview = await service.previewInput('routine_briefing1')
    await service.runNow('routine_briefing1', 'chat')
    expect((saved.find((item) => item.kind === 'report')?.object as ReportRecord).trigger).toBe('chat')
    expect(preview?.text).toBe(runModel.mock.calls[0]?.[1][0]?.content)
    expect(preview?.tokens).toBe(Math.ceil((preview?.text.length ?? 0) / 4))
    await expect(service.previewInput('routine_nope')).resolves.toBeNull()
  })
})

describe('routineModelConfig', () => {
  it('requires both provider and model', () => {
    expect(routineModelConfig({ modelProvider: 'ollama', model: 'llama' })).toEqual({ provider: 'ollama', model: 'llama' })
    expect(routineModelConfig({ modelProvider: 'ollama', model: '' })).toBeNull()
    expect(routineModelConfig({ model: 'llama' })).toBeNull()
  })

  it('RD-3: the panel label is the model the runner resolves, for unset, pinned and sandbox routines', async () => {
    const defaultModel = { provider: 'ollama', model: 'default-model' } as const
    for (const [overrides, label] of [
      [{}, 'Default — Ollama · default-model'],
      [{ modelProvider: 'anthropic', model: 'claude-x' }, 'Anthropic · claude-x'],
      [{ actionType: 'sandbox' }, 'Sandbox agent'],
    ] as const) {
      const record = routine(overrides)
      const runModel = vi.fn(async () => ({ content: 'ok' }))
      await createRoutineService(makeDeps({ runModel, loadRoutines: () => [record] }).deps).tick()
      const [ran] = runModel.mock.calls[0] as unknown as [unknown]
      expect(ran).toEqual(resolveRoutineModel(record, defaultModel).model)
      expect(routineModelLabel(record, defaultModel)).toBe(label)
    }
  })
})

function recurringTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_root0001', name: 'Water plants', status: 'done', assignees: [], urgent: false, recurrence: 'daily',
    dueDate: '2026-07-06', createdAt: '2026-07-01T08:00:00.000Z', updatedAt: '2026-07-01T08:00:00.000Z', ...overrides,
  })
}

function readTaskFile(vault: ReturnType<typeof createTestVault>, id: string) {
  return parseWorkspaceObjectForKind(vault.readFile(`task/${id}.toml`), 'task') as TaskRecord
}

describe('routine — recurring tasks over a real vault and read model', () => {
  async function tickOn(vault: ReturnType<typeof createTestVault>, now: Date, overrides: Partial<RoutineServiceDeps> = {}) {
    const harness = routineVaultHarness(vault)
    await harness.reindex()
    const { deps } = makeDeps({ loadRoutines: () => [], ...harness.deps, now: () => now, ...overrides })
    return { result: await createRoutineService(deps).tick(), harness }
  }

  it('creates the successor through the vault write path and stamps the generating task', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask({ assigneeTeams: ['team_platform'] }) }] })
    vault.installElectronApi()

    const { result } = await tickOn(vault, new Date(2026, 6, 6, 16, 0))

    expect(result.createdTaskIds).toEqual(['task_root0001_20260707'])
    expect(readTaskFile(vault, 'task_root0001_20260707')).toMatchObject({ dueDate: '2026-07-07', recurrenceSourceId: 'task_root0001', assigneeTeams: ['team_platform'], status: 'new' })
    expect(readTaskFile(vault, 'task_root0001').recurrenceSuccessorDate).toBe('2026-07-07')
  })

  it('J10-1 / FR26: an ignored overdue recurring task never piles up open copies; each lapsed copy is archived as skipped', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask({ status: 'open', dueDate: '2026-07-04' }) }] })
    vault.installElectronApi()

    // The user ignores the task for several days; the routine ticks every day.
    for (const day of [6, 7, 8, 9]) await tickOn(vault, new Date(2026, 6, day, 9, 0))

    const tasks = routineVaultHarness(vault).taskIds().map((id) => readTaskFile(vault, id))
    expect(tasks.filter((task) => !task.archived).map((task) => [task.id, task.status])).toEqual([['task_root0001_20260709', 'new']])
    expect(tasks.filter((task) => task.archived).map((task) => [task.id, task.status])).toEqual([
      ['task_root0001', 'skipped'],
      ['task_root0001_20260706', 'skipped'],
      ['task_root0001_20260707', 'skipped'],
      ['task_root0001_20260708', 'skipped'],
    ])
    // A done occurrence stays done and in the list.
    const done = createTestVault({ objects: [{ kind: 'task', object: recurringTask({ status: 'done', dueDate: '2026-07-04' }) }] })
    done.installElectronApi()
    await tickOn(done, new Date(2026, 6, 6, 9, 0))
    expect(readTaskFile(done, 'task_root0001')).toMatchObject({ status: 'done', archived: false })
  })

  it('S27: a completion made after the routine read the lapsed task stands; the skip never overwrites it', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask({ status: 'open', dueDate: '2026-07-04' }) }] })
    vault.installElectronApi()
    const harness = routineVaultHarness(vault)
    // The user ticks the task done in another window right after the routine's read of it.
    const readTask: RoutineServiceDeps['readTask'] = async (id) => {
      const task = await harness.deps.readTask(id)
      if (id === 'task_root0001') await harness.ports.patchObject('task', id, { status: 'done' })
      return task
    }

    const { result } = await tickOn(vault, new Date(2026, 6, 6, 9, 0), { readTask })

    expect(result.createdTaskIds).toEqual(['task_root0001_20260706'])
    expect(readTaskFile(vault, 'task_root0001')).toMatchObject({ status: 'done', recurrenceSuccessorDate: '2026-07-06' })
    expect(readTaskFile(vault, 'task_root0001').archived).not.toBe(true)
  })

  it('two devices generating the same occurrence converge on one task file', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask() }] })
    vault.installElectronApi()
    // Both devices read the chain before either wrote (the other device's write arrives by sync).
    const first = routineVaultHarness(vault)
    const second = routineVaultHarness(vault)
    await first.reindex()
    await second.reindex()
    const run = (harness: typeof first, minute: number) => createRoutineService(makeDeps({ loadRoutines: () => [], ...harness.deps, now: () => new Date(2026, 6, 6, 16, minute) }).deps).tick()

    const [a, b] = [await run(first, 0), await run(second, 3)]

    expect([...a.createdTaskIds, ...b.createdTaskIds]).toEqual(['task_root0001_20260707'])
    expect(first.taskIds()).toEqual(['task_root0001', 'task_root0001_20260707'])
  })

  it('keeps a legacy chain whose successors have random ids going, without a duplicate', async () => {
    const vault = createTestVault({ objects: [
      { kind: 'task', object: recurringTask({ dueDate: '2026-07-04', recurrenceSuccessorDate: '2026-07-05' }) },
      { kind: 'task', object: recurringTask({ id: 'task_k3x9m2p7', dueDate: '2026-07-05', recurrenceSourceId: 'task_root0001', createdAt: '2026-07-04T08:00:00.000Z' }) },
    ] })
    vault.installElectronApi()

    const { result, harness } = await tickOn(vault, new Date(2026, 6, 6, 16, 0))

    expect(result.createdTaskIds).toEqual(['task_root0001_20260706'])
    expect(readTaskFile(vault, 'task_k3x9m2p7').recurrenceSuccessorDate).toBe('2026-07-06')
    await harness.reindex()
    expect((await createRoutineService(makeDeps({ loadRoutines: () => [], ...harness.deps, now: () => new Date(2026, 6, 6, 16, 1) }).deps).tick()).createdTaskIds).toEqual([])
    expect(harness.taskIds()).toEqual(['task_k3x9m2p7', 'task_root0001', 'task_root0001_20260706'])
  })

  const lateOccurrence = () => recurringTask({ id: 'task_root0001_20260705', dueDate: '2026-07-05', recurrenceSourceId: 'task_root0001', status: 'done' })

  it('no root, no successor', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: lateOccurrence() }] })
    vault.installElectronApi()
    const { result, harness } = await tickOn(vault, new Date(2026, 6, 6, 16, 0))
    expect(result.createdTaskIds).toEqual([])
    expect(harness.taskIds()).toEqual(['task_root0001_20260705'])
  })

  it('root unreadable, no successor', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask({ dueDate: '2026-07-04', recurrenceSuccessorDate: '2026-07-05' }) }, { kind: 'task', object: lateOccurrence() }] })
    vault.installElectronApi()
    const { result } = await tickOn(vault, new Date(2026, 6, 6, 16, 0), { taskFilePresent: async () => null })
    expect(result.createdTaskIds).toEqual([])
  })

  it('series being deleted, no successor', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask() }] })
    vault.installElectronApi()
    seriesBeingDeleted.add('task_root0001')
    try {
      const { result } = await tickOn(vault, new Date(2026, 6, 6, 16, 0))
      expect(result.createdTaskIds).toEqual([])
    } finally {
      seriesBeingDeleted.delete('task_root0001')
    }
  })

  it('after undo, one catch-up occurrence', async () => {
    const deleted = createTestVault({ objects: [{ kind: 'task', object: lateOccurrence() }] })
    deleted.installElectronApi()
    expect((await tickOn(deleted, new Date(2026, 6, 6, 16, 0))).result.createdTaskIds).toEqual([])
    const undone = createTestVault({ objects: [{ kind: 'task', object: recurringTask({ dueDate: '2026-07-04', recurrenceSuccessorDate: '2026-07-05' }) }, { kind: 'task', object: lateOccurrence() }] })
    undone.installElectronApi()
    expect((await tickOn(undone, new Date(2026, 6, 6, 16, 0))).result.createdTaskIds).toEqual(['task_root0001_20260706'])
  })

  it('stops the series when the rule is cleared on the newest occurrence (user guide "To stop a series")', async () => {
    const vault = createTestVault({ objects: [
      recurringTask({ dueDate: '2026-07-04', recurrenceSuccessorDate: '2026-07-05' }),
      recurringTask({ id: 'task_root0001_20260705', dueDate: '2026-07-05', recurrence: '', recurrenceSourceId: 'task_root0001' }),
    ].map((object) => ({ kind: 'task' as const, object })) })
    vault.installElectronApi()

    // The day after the stopped occurrence's date, and weeks later: nothing respawns.
    for (const now of [new Date(2026, 6, 6, 16, 0), new Date(2026, 7, 20, 9, 0)]) {
      expect((await tickOn(vault, now)).result.createdTaskIds).toEqual([])
    }
    expect(routineVaultHarness(vault).taskIds()).toEqual(['task_root0001', 'task_root0001_20260705'])
  })

  it('a deleted instance stays deleted, and the series continues after its date', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask() }] })
    vault.installElectronApi()
    await tickOn(vault, new Date(2026, 6, 6, 16, 0))
    vault.deleteFile('task/task_root0001_20260707.toml')

    expect((await tickOn(vault, new Date(2026, 6, 6, 16, 1))).result.createdTaskIds).toEqual([])
    expect((await tickOn(vault, new Date(2026, 6, 8, 9, 0))).result.createdTaskIds).toEqual(['task_root0001_20260708'])
  })

  it('reads the head from its file: a rule the index has not caught up with is not used (READ-3)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask() }] })
    vault.installElectronApi()
    const harness = routineVaultHarness(vault)
    await harness.reindex()
    // The user cleared the rule; the index still has the old row.
    vault.writeObject('task', recurringTask({ recurrence: '' }))

    const result = await createRoutineService(makeDeps({ loadRoutines: () => [], ...harness.deps, now: () => new Date(2026, 6, 6, 16, 0) }).deps).tick()

    expect(result.createdTaskIds).toEqual([])
  })

  it('retries a rejected recurrenceSuccessorDate stamp and does not create another successor', async () => {
    const head = recurringTask()
    const tasks = new Map<string, TaskRecord>([[head.id, { ...head }]])
    let stampAttempts = 0
    const { deps } = makeDeps({
      loadRoutines: () => [],
      loadRecurringChainHeads: () => [{ headId: head.id, rootId: head.id }],
      readTask: async (id) => tasks.get(id) ?? null,
      recurringOccurrenceTaken: async () => false,
      saveObject: async (_kind, object) => { tasks.set(object.id, object as TaskRecord) },
      patchObject: async (_kind, id, patch) => {
        const task = tasks.get(id)
        const fields = task ? vaultObjectPatchFields(task, patch) : {}
        if (!('recurrenceSuccessorDate' in fields)) return
        stampAttempts += 1
        if (stampAttempts < 3) throw new Error('stamp failed')
        if (task) tasks.set(id, { ...task, ...fields })
      },
    })
    const service = createRoutineService(deps)
    const first = await service.tick()
    expect(first.createdTaskIds).toEqual(['task_root0001_20260707'])
    expect(stampAttempts).toBe(2)
    const second = await service.tick()
    expect(second.createdTaskIds).toEqual([])
    expect([...tasks.keys()].filter((id) => id !== head.id)).toEqual(['task_root0001_20260707'])
    expect(tasks.get(head.id)?.recurrenceSuccessorDate).toBe('2026-07-07')
    expect(stampAttempts).toBe(3)
  })

  it('creates nothing when the read model cannot answer (READ-2)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask() }] })
    vault.installElectronApi()
    const harness = routineVaultHarness(vault)
    await harness.reindex()
    const result = await createRoutineService(makeDeps({ loadRoutines: () => [], ...harness.deps, recurringOccurrenceTaken: async () => null, now: () => new Date(2026, 6, 6, 16, 0) }).deps).tick()
    expect(result.createdTaskIds).toEqual([])
    expect(harness.taskIds()).toEqual(['task_root0001'])
  })

  it('handles more chains than one read-model page', async () => {
    const chains = Array.from({ length: 7 }, (_, n) => recurringTask({ id: `task_chain${String(n).padStart(4, '0')}` }))
    const vault = createTestVault({ objects: chains.map((object) => ({ kind: 'task' as const, object })) })
    vault.installElectronApi()
    const harness = routineVaultHarness(vault, { chainHeadPageLimit: 3 }) // three pages: 3 + 3 + 1
    await harness.reindex()
    const { deps } = makeDeps({ loadRoutines: () => [], ...harness.deps, now: () => new Date(2026, 6, 6, 16, 0) })

    const { createdTaskIds } = await createRoutineService(deps).tick()

    expect(createdTaskIds).toHaveLength(7)
    expect(new Set(createdTaskIds).size).toBe(7)
  })

  it('aborts and writes nothing once the vault is no longer mounted', async () => {
    const vault = createTestVault({ objects: [{ kind: 'task', object: recurringTask() }] })
    vault.installElectronApi()
    let mounted = true
    const harness = routineVaultHarness(vault, { mounted: () => mounted })
    await harness.reindex()
    const { deps } = makeDeps({ loadRoutines: () => [], ...harness.deps, now: () => new Date(2026, 6, 6, 16, 0), readTask: async (id) => {
      const task = await harness.deps.readTask(id)
      mounted = false // the window switched vaults while the tick ran
      return task
    } })

    expect((await createRoutineService(deps).tick()).createdTaskIds).toEqual([])
    expect(harness.taskIds()).toEqual(['task_root0001'])
    expect(readTaskFile(vault, 'task_root0001').recurrenceSuccessorDate).toBeUndefined()
  })
})

describe('routine — report writes (one run per slot)', () => {
  it('never runs or overwrites a slot whose report file exists, and never runs one it cannot tell (READ-2)', async () => {
    const runModel = vi.fn(async () => ({ content: 'second run' }))
    const vault = createTestVault()
    vault.installElectronApi()
    const harness = routineVaultHarness(vault)
    const slotReport: ReportRecord = { id: briefingSlotReportId, title: 'Daily briefing', body: 'first run', status: 'ok', routineId: 'routine_briefing1', createdAt: '2026-07-06T05:00:01.000Z', updatedAt: '2026-07-06T05:00:01.000Z', pinned: false, archived: false }
    vault.writeObject('report', slotReport)
    const { deps } = makeDeps({ runModel, ...harness.deps })
    await createRoutineService(deps).tick()
    expect(runModel).not.toHaveBeenCalled()
    expect(vault.readFile(`report/${briefingSlotReportId}.md`)).toContain('first run')

    const unknown = makeDeps({ runModel, hasRunReport: () => null })
    expect((await createRoutineService(unknown.deps).tick()).ranRoutineIds).toEqual([])
    expect(runModel).not.toHaveBeenCalled()
  })

  it('a report that already exists when it is written is the slot run elsewhere: kept, not overwritten', async () => {
    const vault = createTestVault()
    vault.installElectronApi()
    const harness = routineVaultHarness(vault)
    const runModel = vi.fn(async () => {
      // Another device's run of this slot lands while the model call runs.
      vault.writeFile(`report/${briefingSlotReportId}.md`, 'not a parseable report')
      return { content: 'late run' }
    })
    const { deps } = makeDeps({ runModel, ...harness.deps, patchObject: async () => undefined })
    const result = await createRoutineService(deps).tick()
    expect(result.createdReportIds).toEqual([])
    expect(vault.readFile(`report/${briefingSlotReportId}.md`)).toBe('not a parseable report')
  })

  it('a slot whose report cannot be written is retried with a backoff a bounded number of times, then given up', async () => {
    let clock = new Date(2026, 6, 6, 9, 0).getTime()
    const calledAt: number[] = []
    const runModel = vi.fn(async () => {
      calledAt.push(clock)
      return { content: 'ok' }
    })
    const { deps, jobs } = makeDeps({
      runModel,
      now: () => new Date(clock),
      saveObject: async () => { throw new Error('disk full') },
    })
    const service = createRoutineService(deps)
    const minute = 60_000
    const failedRuns: boolean[] = []
    for (let tick = 0; tick < 6 * 60; tick += 1) {
      for (const run of (await service.tick()).runs) failedRuns.push(run.retry === true)
      clock += minute
    }
    // The first attempt is the run; the later ones are retries of its report write (S29: told once).
    expect(failedRuns).toEqual([false, true, true])
    expect(runModel).toHaveBeenCalledTimes(routineReportWriteAttempts)
    // Never every minute: the retries back off (5, then 10 minutes).
    expect(calledAt.slice(1).map((at, position) => (at - itemAt(calledAt, position)) / minute)).toEqual([5, 10])
    expect(jobs().some((job) => job.phase === 'error' && job.log.some((line) => line.includes('disk full')))).toBe(true)
  })
})
