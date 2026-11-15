import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MutableRefObject } from 'react'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { chatToolApprovalGate, registerChatToolApprovalPrompt, resetRunWritePoliciesForTests } from '../services/chatToolWrite'
import { resetQueuedWriteGrantsForTests } from '../services/queuedWriteGrantStore'
import type { VaultBackgroundPorts } from './vaultBackgroundPorts'
import { resetMorningApprovalDialogsForTests } from './morningApprovalDialog'
import { QueuedApprovalsRunError } from '../services/routineService'
import { RoutineOfflineSkipError } from '../services/routineService'
import { reportOsReachability, resetReachabilityForTests } from '../domain/networkReachability'
import { sandboxRoutineModelResult, startRoutineRuntime, waitForRoutineNetwork, type RoutineAppDeps } from './routineRuntime'

const harness = vi.hoisted(() => ({
  runSandboxAgent: vi.fn(),
  lastRun: new Date(2026, 6, 5, 5, 0).toISOString(),
  routines: [] as Array<Record<string, unknown>>,
  runNow: null as null | ((id: string, trigger: 'test' | 'chat') => Promise<unknown>),
}))

vi.mock('../services/aiAgent', () => ({
  runSandboxAgent: (...args: unknown[]) => harness.runSandboxAgent(...args),
}))

vi.mock('../services/routineRunLease', () => ({
  createRoutineRunLease: () => ({
    acquire: async () => true,
    release: async () => undefined,
  }),
}))

vi.mock('./routineDevices', () => ({
  primeRoutineDeviceDirectory: async () => ({ devices: [] }),
  routineLocalDeviceId: () => 'device_test',
}))

vi.mock('./routineReadModel', () => ({
  loadRoutineRoutines: async () => harness.routines,
  loadRoutineRunRequests: async () => [],
  loadRoutineLastRunOccurrence: async () => harness.lastRun,
  loadRoutineRunsToPrune: async () => [],
  loadRoutineRecurringChainHeads: async () => [],
  routineRecurringOccurrenceTaken: async () => false,
}))

vi.mock('./routinePromptContext', () => ({
  routineRunContext: async () => ({}),
}))

vi.mock('./routineWake', () => ({
  subscribeRoutineWake: () => () => undefined,
}))

vi.mock('./routineRunNow', () => ({
  registerRoutineRunNow: (_root: string, runner: { runNow: (id: string, trigger: 'test' | 'chat') => Promise<unknown> }) => {
    harness.runNow = runner.runNow
    return () => undefined
  },
}))

vi.mock('../services/vaultFileRead', () => ({
  readVaultTextIfPresent: async () => null,
}))

afterEach(() => {
  resetReachabilityForTests()
  vi.useRealTimers()
  harness.runSandboxAgent.mockReset()
  harness.routines.length = 0
  chatToolApprovalGate.releaseAll()
  registerChatToolApprovalPrompt(null)
  resetRunWritePoliciesForTests()
  resetMorningApprovalDialogsForTests()
  resetQueuedWriteGrantsForTests()
})

describe('sandboxRoutineModelResult', () => {
  it('throws an error that keeps the queued labels when the run throws after queueing them', async () => {
    const labels: string[] = []
    const failure = await sandboxRoutineModelResult(labels, async () => {
      labels.push('Delete an object (Harbor)')
      throw new Error('The agent stopped.')
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(QueuedApprovalsRunError)
    expect(failure).toMatchObject({ message: 'The agent stopped.', queuedApprovalLabels: ['Delete an object (Harbor)'] })
  })

  it('rethrows a failure that queued nothing', async () => {
    await expect(sandboxRoutineModelResult([], async () => {
      throw new Error('sandbox runtime unavailable')
    })).rejects.toThrow('sandbox runtime unavailable')
  })
})

describe('waitForRoutineNetwork', () => {
  const cloud = { provider: 'anthropic', model: 'claude' } as const

  it('returns at once online', async () => {
    await expect(waitForRoutineNetwork(cloud, new AbortController().signal)).resolves.toBeUndefined()
  })

  it('waits while offline and returns when the network comes back', async () => {
    reportOsReachability('offline')
    let done = false
    const waiting = waitForRoutineNetwork(cloud, new AbortController().signal).then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    reportOsReachability('online')
    await waiting
    expect(done).toBe(true)
  })

  it('throws the offline skip when the network stays away past the limit', async () => {
    reportOsReachability('offline')
    await expect(waitForRoutineNetwork(cloud, new AbortController().signal, 1)).rejects.toBeInstanceOf(RoutineOfflineSkipError)
  })

  it('ends the wait with the abort, which is not a skip', async () => {
    reportOsReachability('offline')
    const controller = new AbortController()
    const waiting = waitForRoutineNetwork(cloud, controller.signal)
    controller.abort()
    await expect(waiting).rejects.not.toBeInstanceOf(RoutineOfflineSkipError)
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  })

  it.each([
    ['ollama', { provider: 'ollama', model: 'qwen' }],
    ['mlx', { provider: 'mlx', model: 'qwen' }],
    ['an OpenAI-compatible endpoint on this machine', { provider: 'openaiCompatible', model: 'qwen', baseUrl: 'http://localhost:4000/v1' }],
  ] as const)('never waits for %s', async (_name, model) => {
    reportOsReachability('offline')
    await expect(waitForRoutineNetwork(model, new AbortController().signal, 1)).resolves.toBeUndefined()
  })
})

describe('startRoutineRuntime', () => {
  it.each([
    ['allow', 'allow'],
    ['deny', 'deny'],
    ['queue', 'queue'],
    [undefined, 'queue'],
  ] as const)('a chat-triggered run obeys the Writes setting %s as an unattended run', async (writeApproval, writeChoice) => {
    harness.runSandboxAgent.mockResolvedValue({ content: 'done' })
    const routine = { id: 'routine_chat1', name: 'Tidy', cron: '0 5 * * *', enabled: true, actionType: 'sandbox', prompt: 'Tidy.', runsOnDeviceId: 'device_test', createdAt: '2026-07-01T08:00:00.000Z', updatedAt: '2026-07-01T08:00:00.000Z', ...(writeApproval ? { writeApproval } : {}) }
    const ports = {
      root: '/vaults/chat',
      vaultId: 'vault_chat',
      reader: {},
      isMounted: () => true,
      saveObject: vi.fn(async () => undefined),
      patchObject: vi.fn(async () => undefined),
      readObject: vi.fn(async () => routine),
      objectFilePresence: vi.fn(async () => false),
      deleteObject: vi.fn(async () => undefined),
      writeVaultText: vi.fn(async () => undefined),
    } as unknown as VaultBackgroundPorts
    const appRef = {
      current: {
        selectedModel: { provider: 'agent', model: 'poutine-agent-python' },
        officialTaskExtractorConfig: { datePolicy: 'Use the current date only.', peopleToolContextTemplate: '' },
        setBackgroundJobs: () => undefined,
        showCompletionNotification: () => undefined,
      },
    } as unknown as MutableRefObject<RoutineAppDeps>
    const stop = startRoutineRuntime(ports, { currentUserId: () => '', isPrimary: () => true }, appRef)
    await harness.runNow?.('routine_chat1', 'chat')
    stop()
    expect(harness.runSandboxAgent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ trigger: 'schedule', routineId: 'routine_chat1', writeChoice, approvedInChat: true }))
  })

  it('still opens the 08:00 dialog after the routine is disposed', async () => {
    const morning = new Date(2026, 6, 6, 7, 0, 0).getTime()
    vi.useFakeTimers()
    vi.setSystemTime(morning)
    harness.routines.push({
      id: 'routine_briefing1',
      name: 'Morning briefing',
      cron: '0 5 * * *',
      enabled: true,
      actionType: 'sandbox',
      prompt: 'Tidy Harbor.',
      writeApproval: 'queue',
      runsOnDeviceId: 'device_test',
      createdAt: new Date(2026, 6, 1, 8, 0).toISOString(),
      updatedAt: new Date(2026, 6, 1, 8, 0).toISOString(),
      pinned: false,
      archived: false,
    })
    harness.runSandboxAgent.mockImplementation(async (_messages: unknown, options: { onApprovalsQueued?: (labels: string[], runId: string) => void }) => {
      options.onApprovalsQueued?.(['Delete an object (Harbor)'], 'agentrun_morning')
      return { content: 'done' }
    })
    const ports = {
      root: '/vaults/morning',
      vaultId: 'vault_morning',
      reader: {},
      isMounted: () => true,
      saveObject: vi.fn(async () => undefined),
      patchObject: vi.fn(async () => undefined),
      readObject: vi.fn(async () => null),
      objectFilePresence: vi.fn(async () => false),
      deleteObject: vi.fn(async () => undefined),
      writeVaultText: vi.fn(async () => undefined),
    } as unknown as VaultBackgroundPorts
    const appRef = {
      current: {
        selectedModel: { provider: 'agent', model: 'poutine-agent-python' },
        officialTaskExtractorConfig: { datePolicy: 'Use the current date only.', peopleToolContextTemplate: '' },
        setBackgroundJobs: () => undefined,
        showCompletionNotification: () => undefined,
      },
    } as unknown as MutableRefObject<RoutineAppDeps>
    const stop = startRoutineRuntime(ports, { currentUserId: () => '', isPrimary: () => true }, appRef)
    for (let turn = 0; turn < 30 && harness.runSandboxAgent.mock.calls.length === 0; turn += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(harness.runSandboxAgent).toHaveBeenCalled()
    stop()
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    const remove = chatToolByName('delete_object')!
    chatToolApprovalGate.submit(remove, { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_morning', { delivery: 'queued' })
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(prompt.mock.calls[0]?.[0].owner).toBe('agentrun_morning')
  })
})
