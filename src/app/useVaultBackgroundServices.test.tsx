import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createVaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import { testReadModelReader } from '../test/readModelTestClient'
import { getDeviceClass, setDeviceClass } from './deviceClass'
import type { MountedVaultRuntime, MountedVaultRuntimesApi } from './mountedVaultRuntime'
import type { VaultBackgroundPorts } from './vaultBackgroundPorts'
import { useVaultBackgroundServices, type UseVaultBackgroundServicesDeps } from './useVaultBackgroundServices'
import { at } from '../test/at';

type Started = { service: 'scheduler' | 'mirror'; ports: VaultBackgroundPorts; isPrimary?: () => boolean; stopped: boolean }
const started = vi.hoisted(() => [] as Started[])

const routineStartFails = vi.hoisted(() => ({ on: false }))
const published = vi.hoisted(() => [] as Array<{ key: string; title: string }>)
vi.mock(import('./appNoticeStore'), async (importOriginal) => ({
  ...(await importOriginal()),
  publishAppNotice: (input) => { published.push(input); return { ...input, id: input.key } as never },
}))

vi.mock('./routineRuntime', () => ({
  startRoutineRuntime: (ports: VaultBackgroundPorts, vault: { isPrimary: () => boolean }) => {
    if (routineStartFails.on) throw new Error('boom')
    const entry: Started = { service: 'scheduler', ports, isPrimary: vault.isPrimary, stopped: false }
    started.push(entry)
    return () => { entry.stopped = true }
  },
}))
vi.mock('./trackerMirrorRuntime', () => ({
  startTrackerMirrorRuntime: (ports: VaultBackgroundPorts) => {
    const entry: Started = { service: 'mirror', ports, stopped: false }
    started.push(entry)
    return () => { entry.stopped = true }
  },
}))

const runtime = (vaultId: string, path: string, status?: 'booting' | 'ready'): MountedVaultRuntime => ({
  vaultId, path, writeCoordinator: createVaultWriteCoordinator(), status,
  records: { workspaceObjects: [], persistedObjectIds: new Set(), isWorkspaceObjectPersisted: () => false },
})

const api = (primaryVaultId: string, ...runtimes: MountedVaultRuntime[]): MountedVaultRuntimesApi => ({ primaryVaultId, runtimes: new Map(runtimes.map((item) => [item.vaultId, item])) })

function deps(runtimes: MountedVaultRuntimesApi, enabled = true): UseVaultBackgroundServicesDeps {
  return {
    enabled, runtimes, readModel: testReadModelReader(null), primarySettings: {},
    selectedModel: { provider: 'ollama', model: 'm' },
    officialTaskExtractorConfig: { datePolicy: '', peopleToolContextTemplate: '' } as never,
    setBackgroundJobs: () => undefined,
    showCompletionNotification: () => undefined,
  }
}

const running = (service: Started['service']) => started.filter((entry) => entry.service === service && !entry.stopped).map((entry) => entry.ports.root).sort()

describe('useVaultBackgroundServices (schedules, recurring tasks and the tracker mirror for every mounted vault)', () => {
  it('runs every mounted vault\'s services with its own ports, and stops them when the vault leaves', async () => {
    started.length = 0
    const personal = runtime('vault_personal', '/vaults/personal')
    const work = runtime('vault_work', '/vaults/work', 'ready')
    const booting = runtime('vault_booting', '/vaults/booting', 'booting')
    const { rerender, unmount } = renderHook((props: UseVaultBackgroundServicesDeps) => useVaultBackgroundServices(props), { initialProps: deps(api('vault_personal', personal, work, booting)) })

    await waitFor(() => expect(running('scheduler')).toEqual(['/vaults/personal', '/vaults/work']))
    await waitFor(() => expect(running('mirror')).toEqual(['/vaults/personal', '/vaults/work']))
    const workPorts = started.find((entry) => entry.service === 'scheduler' && entry.ports.root === '/vaults/work')
    expect(workPorts?.ports.reader.scope).toBe('vault_work')
    expect(workPorts?.isPrimary?.()).toBe(false)

    // The work vault is unmounted: its services stop and its ports refuse writes.
    rerender(deps(api('vault_personal', personal, booting)))
    expect(running('scheduler')).toEqual(['/vaults/personal'])
    expect(workPorts?.ports.isMounted()).toBe(false)

    unmount()
    expect(running('scheduler')).toEqual([])
    expect(running('mirror')).toEqual([])
  })

  it('tells the user when the routine runtime fails to start', async () => {
    started.length = 0
    published.length = 0
    routineStartFails.on = true
    try {
      renderHook(() => useVaultBackgroundServices(deps(api('vault_personal', runtime('vault_personal', '/vaults/personal')))))
      await waitFor(() => expect(published.map((notice) => notice.title)).toEqual(['Routines are not running']))
    } finally {
      routineStartFails.on = false
    }
  })

  it('a vault switch replaces the main vault\'s services: the old ones stop and their writes are refused', async () => {
    started.length = 0
    const vaultA = runtime('vault_a', '/vaults/a')
    const { rerender } = renderHook((props: UseVaultBackgroundServicesDeps) => useVaultBackgroundServices(props), { initialProps: deps(api('vault_a', vaultA)) })
    await waitFor(() => expect(running('scheduler')).toEqual(['/vaults/a']))
    const oldPorts = at(started, 0).ports

    const vaultB = runtime('vault_b', '/vaults/b')
    rerender(deps(api('vault_b', vaultB)))
    await waitFor(() => expect(running('scheduler')).toEqual(['/vaults/b']))
    expect(oldPorts.isMounted()).toBe(false)
    await expect(oldPorts.saveObject('task', { id: 'task_x0000001' } as never)).rejects.toThrow(/no longer open/u)

    // The same vault reopened with a new write coordinator is a new instance too.
    const reopened = runtime('vault_b', '/vaults/b')
    const bPorts = started.find((entry) => entry.service === 'scheduler' && entry.ports.root === '/vaults/b' && !entry.stopped)?.ports
    rerender(deps(api('vault_b', reopened)))
    await waitFor(() => expect(started.filter((entry) => entry.service === 'scheduler' && !entry.stopped).map((entry) => entry.ports)).not.toContain(bPorts))
    expect(bPorts?.isMounted()).toBe(false)
  })

  it('runs nothing until the main vault is ready', async () => {
    started.length = 0
    const { rerender } = renderHook((props: UseVaultBackgroundServicesDeps) => useVaultBackgroundServices(props), { initialProps: deps(api('vault_a', runtime('vault_a', '/vaults/a')), false) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toEqual([])
    rerender(deps(api('vault_a', runtime('vault_a', '/vaults/a'))))
    await waitFor(() => expect(running('scheduler')).toEqual(['/vaults/a']))
  })

  it('an iPhone or iPad with an unassigned routine writes nothing and runs nothing', async () => {
    const previous = getDeviceClass()
    try {
      for (const device of ['iphone', 'ipad'] as const) {
        started.length = 0
        setDeviceClass(device)
        const root = `/vaults/${device}`
        const { unmount } = renderHook((props: UseVaultBackgroundServicesDeps) => useVaultBackgroundServices(props), {
          initialProps: deps(api(`vault_${device}`, runtime(`vault_${device}`, root, 'ready'))),
        })
        await waitFor(() => expect(running('mirror')).toEqual([root]))
        expect(started.filter((entry) => entry.service === 'scheduler')).toEqual([])
        unmount()
      }
    } finally {
      setDeviceClass(previous)
    }
  })
})
