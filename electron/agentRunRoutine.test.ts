import { recordWithDefaults } from '../src/domain/newRecord'
import { describe, expect, it } from 'vitest'
import { parseAgentRunCommitSubject } from '../src/domain/agentRunCommit'
import { createRoutineRunLease } from '../src/services/routineRunLease'
import { createRoutineService, type RoutineServiceDeps } from '../src/services/routineService'
import type { RoutineRecord } from '../src/domain/types'
import { createAgentRunRecorder } from './agentRunRecorder'
import { testPlatformApi } from '../src/test/testPlatformApi'
import { at } from '../src/test/at';

const noRecurringChains: Pick<RoutineServiceDeps, 'loadRecurringChainHeads' | 'readTask' | 'taskFilePresent' | 'recurringOccurrenceTaken'> = { loadRecurringChainHeads: () => [], readTask: async () => null, taskFilePresent: async () => false, recurringOccurrenceTaken: async () => false }

/**
 * A2: an unattended (scheduled) agent run executes on the routine's runner
 * device only, once across that device's windows (device-local lease, U3),
 * with the same powers as a chat run — and its writes become ONE commit.
 */
const sandboxRoutine: RoutineRecord = recordWithDefaults('routine', {
  id: 'routine_cleanup',
  name: 'Nightly cleanup',
  cron: '0 5 * * *',
  enabled: true,
  actionType: 'sandbox',
  prompt: 'Archive done tasks.',
  runsOnDeviceId: 'device_mac',
  createdAt: new Date(2026, 6, 1, 8, 0).toISOString(),
  updatedAt: new Date(2026, 6, 1, 8, 0).toISOString(),
  pinned: false,
  archived: false,
})

function vaultOnOneMac() {
  const commits: Array<{ paths: string[]; message: string }> = []
  const vaultWrites: string[] = []
  const recorder = createAgentRunRecorder({
    commitRun: async (_root, claims, message) => {
      const paths = claims.map((claim) => claim.path)
      commits.push({ paths, message })
      return { ok: true, revision: `rev${commits.length}000000`, files: paths.map((path) => ({ status: 'M', path })) }
    },
    appendLog: async () => undefined,
  })
  const leaseStore = new Map<string, string>()
  const storage = { getItem: (key: string) => leaseStore.get(key) ?? null, setItem: (key: string, value: string) => { leaseStore.set(key, value) } }
  let runs = 0
  // What a sandbox run does through the host + bridge: begin, claim, write, exit, finish.
  const agentRun: RoutineServiceDeps['runModel'] = async (_model, _messages, routine) => {
    runs += 1
    const runId = `agentrun_${String(runs).padStart(4, '0')}`
    recorder.begin({ runId, vaultRoot: '/vault', trigger: 'schedule', agentName: routine?.routineName ?? 'Poutine Agent', ...(routine ? { routineId: routine.routineId } : {}), prompt: 'Archive done tasks.' })
    await recorder.claim(runId, ['task/task_done1.toml', 'task/task_done2.toml'])
    vaultWrites.push('task/task_done1.toml', 'task/task_done2.toml')
    recorder.exited(runId, { code: 0 })
    await recorder.finish(runId)
    return { content: 'Archived 2 tasks.' }
  }
  function window(holderId: string, deviceId: string) {
    const lease = createRoutineRunLease('/vault', { api: testPlatformApi(), deviceId, holderId, storage })
    return createRoutineService({
      acquireRunLease: () => lease.acquire(),
      localDeviceId: () => deviceId,
      loadRoutines: () => [sandboxRoutine],
      readRoutine: async () => sandboxRoutine,
      lastRunOccurrence: () => new Date(2026, 6, 5, 5, 0).toISOString(),
      ...noRecurringChains,
      saveObject: async () => undefined,
      patchObject: async () => undefined,
      runModel: agentRun,
      defaultModel: () => ({ provider: 'ollama', model: 'x' }),
      publishJobs: () => undefined,
      now: () => new Date(2026, 6, 6, 9, 0),
    })
  }
  return { commits, vaultWrites, window }
}

describe('unattended agent runs through the routine lease (A2)', () => {
  it('two windows on the runner device run the agent once: one set of writes, one commit', async () => {
    const vault = vaultOnOneMac()
    const results = await Promise.all([vault.window('window-1', 'device_mac'), vault.window('window-2', 'device_mac')].map((service) => service.tick()))
    expect(results.flatMap((result) => result.ranRoutineIds)).toEqual(['routine_cleanup'])
    expect(vault.vaultWrites).toEqual(['task/task_done1.toml', 'task/task_done2.toml'])
    expect(vault.commits).toHaveLength(1)
    expect(parseAgentRunCommitSubject(at(at(vault.commits, 0).message.split('\n'), 0))).toMatchObject({ agentName: 'Nightly cleanup', trigger: 'schedule' })
    expect(at(vault.commits, 0).message).toContain('Poutine-Agent-Schedule: routine_cleanup')
  })

  it('a device that is not the routine\'s runner never runs it', async () => {
    const vault = vaultOnOneMac()
    await vault.window('window-1', 'device_other').tick()
    expect(vault.vaultWrites).toEqual([])
    expect(vault.commits).toEqual([])
  })
})
