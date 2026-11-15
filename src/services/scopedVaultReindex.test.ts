import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./vault', () => ({ loadVaultFiles: vi.fn() }))
vi.mock('../platform/platformApi', () => ({ platformApi: vi.fn(() => null) }))

import type { ScopedVaultReindexDeps } from './scopedVaultReindex'
import type { WorkspaceObject } from '../domain/types'

// Module reuse (vitest.config.ts, node project `isolate: false`): an earlier file in this worker
// may have loaded the module under test with its real dependencies, so load fresh copies that
// see the mocks above. Afterwards the copies loaded against the mocks are dropped too, so a later
// file in this worker never gets one (a vaultFileRead bound to the mocked platformApi).
vi.resetModules()
afterAll(() => { vi.resetModules() })
const { loadVaultFiles } = await import('./vault')
const { platformApi } = await import('../platform/platformApi')
const { applyScopedVaultReindex } = await import('./scopedVaultReindex')
const { createLocalObjectMergeHints } = await import('./localObjectMergeHints')

const loadVaultFilesMock = vi.mocked(loadVaultFiles)

function task(id: string, name: string): WorkspaceObject {
  return { id, name, status: 'open', assignees: [], urgent: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as unknown as WorkspaceObject
}

function makeDeps(initial: WorkspaceObject[]) {
  const state = { objects: initial, persisted: new Set(initial.map((o) => o.id)) }
  const deps: ScopedVaultReindexDeps = {
    root: '/vault',
    setWorkspaceObjects: vi.fn((a: WorkspaceObject[] | ((c: WorkspaceObject[]) => WorkspaceObject[])) => { state.objects = typeof a === 'function' ? a(state.objects) : a }),
    setPersistedObjectIds: vi.fn((a: Set<string> | ((c: Set<string>) => Set<string>)) => { state.persisted = typeof a === 'function' ? a(state.persisted) : a }),
    hints: createLocalObjectMergeHints(),
    nowMs: () => Date.now(),
    reportReadErrors: vi.fn(),
  }
  return { deps, state }
}

beforeEach(() => {
  loadVaultFilesMock.mockReset()
  vi.mocked(platformApi).mockReturnValue(null)
})

// The window's side of a scoped change (READ-6): the device index owner indexes the paths
// itself; the window reads just those files into its loaded records, never a vault rescan.
describe('applyScopedVaultReindex', () => {
  it('reads only the changed files (absolute paths) into the loaded records', async () => {
    loadVaultFilesMock.mockResolvedValue({ root: '/vault', sessions: [], objects: [task('task_1', 'updated')], errors: [], invalidWorkspacePaths: [] })
    const { deps, state } = makeDeps([task('task_1', 'old')])
    const onIncomingWorkspaceObjects = vi.fn()
    deps.onIncomingWorkspaceObjects = onIncomingWorkspaceObjects
    const applied = await applyScopedVaultReindex(deps, [{ path: 'task/task_1.toml', status: 'M' }])
    expect(applied).toBe(true)
    expect(loadVaultFilesMock).toHaveBeenCalledWith('/vault', ['/vault/task/task_1.toml'])
    expect(onIncomingWorkspaceObjects).toHaveBeenCalledWith([expect.objectContaining({ id: 'task_1', name: 'updated' })])
    expect(state.objects).toEqual([expect.objectContaining({ id: 'task_1', name: 'updated' })])
  })

  it('removes a deleted object from the records and the persisted ids, reading no file', async () => {
    const { deps, state } = makeDeps([task('task_1', 'keep'), task('task_2', 'gone')])
    const applied = await applyScopedVaultReindex(deps, [{ path: 'task/task_2.toml', status: 'D' }])
    expect(applied).toBe(true)
    expect(loadVaultFilesMock).not.toHaveBeenCalled()
    expect(state.objects.map((o) => o.id)).toEqual(['task_1'])
    expect(state.persisted.has('task_2')).toBe(false)
  })

  it('keeps the records of a changed file that could not be read, and reports the file until a read of it succeeds (SE4)', async () => {
    loadVaultFilesMock.mockResolvedValue({ root: '/vault', sessions: [], objects: [], errors: [{ path: '/vault/task/task_1.toml', message: 'bad' }], invalidWorkspacePaths: ['/vault/task/task_1.toml'] })
    const { deps, state } = makeDeps([task('task_1', 'old')])
    await applyScopedVaultReindex(deps, [{ path: 'task/task_1.toml', status: 'M' }])
    expect(state.objects).toEqual([expect.objectContaining({ name: 'old' })])
    expect(state.persisted.has('task_1')).toBe(true)
    expect(deps.reportReadErrors).toHaveBeenLastCalledWith('/vault', ['task/task_1.toml'], [{ path: 'task/task_1.toml', message: 'bad' }])
    // Fixed on disk: the next read clears it (the notice resolves itself, D-SE3).
    loadVaultFilesMock.mockResolvedValue({ root: '/vault', sessions: [], objects: [task('task_1', 'fixed')], errors: [], invalidWorkspacePaths: [] })
    await applyScopedVaultReindex(deps, [{ path: 'task/task_1.toml', status: 'M' }])
    expect(deps.reportReadErrors).toHaveBeenLastCalledWith('/vault', ['task/task_1.toml'], [])
  })

  it('runs one vault\'s refreshes one at a time, in order', async () => {
    const order: string[] = []
    let releaseFirst: () => void = () => undefined
    loadVaultFilesMock
      .mockImplementationOnce(async () => { order.push('first:start'); await new Promise<void>((resolve) => { releaseFirst = resolve }); order.push('first:end'); return { root: '/vault', sessions: [], objects: [task('task_1', 'first')], errors: [], invalidWorkspacePaths: [] } })
      .mockImplementationOnce(async () => { order.push('second'); return { root: '/vault', sessions: [], objects: [task('task_1', 'second')], errors: [], invalidWorkspacePaths: [] } })
    const { deps, state } = makeDeps([task('task_1', 'old')])
    const first = applyScopedVaultReindex(deps, [{ path: 'task/task_1.toml', status: 'M' }])
    const second = applyScopedVaultReindex(deps, [{ path: 'task/task_1.toml', status: 'M' }])
    await vi.waitFor(() => expect(order).toEqual(['first:start']))
    releaseFirst()
    await Promise.all([first, second])
    expect(order).toEqual(['first:start', 'first:end', 'second'])
    expect(state.objects).toEqual([expect.objectContaining({ name: 'second' })])
  })

  it('waits until the device index holds the change before it resolves (read-your-writes)', async () => {
    let answerIndexed: (value: { vaultId: string; indexVersion: number; changed: number }) => void = () => undefined
    const indexServiceIndexed = vi.fn(() => new Promise<{ vaultId: string; indexVersion: number; changed: number }>((resolve) => { answerIndexed = resolve }))
    vi.mocked(platformApi).mockReturnValue({ openIndexServicePort: vi.fn(), indexServiceVaultReady: vi.fn(), indexServiceIndexed } as never)
    loadVaultFilesMock.mockResolvedValue({ root: '/vault', sessions: [], objects: [task('task_1', 'from the file')], errors: [], invalidWorkspacePaths: [] })
    const { deps, state } = makeDeps([task('task_1', 'old'), task('task_gone', 'gone')])
    let done = false
    const applied = applyScopedVaultReindex(deps, [{ path: 'task/task_1.toml', status: 'M' }, { path: 'task/task_gone.toml', status: 'D' }]).then((value) => { done = true; return value })
    await vi.waitFor(() => expect(indexServiceIndexed).toHaveBeenCalledWith('/vault'))
    expect((state.objects as unknown as Array<{ id: string; name: string }>).map((object) => `${object.id}:${object.name}`)).toEqual(['task_1:from the file'])
    expect([...state.persisted]).toEqual(['task_1'])
    expect(done).toBe(false)
    answerIndexed({ vaultId: 'vault_a', indexVersion: 3, changed: 0 })
    await expect(applied).resolves.toBe(true)
  })

  it('resolves false when the device index could not confirm it holds the change', async () => {
    const indexServiceIndexed = vi.fn(async () => { throw new Error('index service exited') })
    vi.mocked(platformApi).mockReturnValue({ openIndexServicePort: vi.fn(), indexServiceVaultReady: vi.fn(), indexServiceIndexed } as never)
    loadVaultFilesMock.mockResolvedValue({ root: '/vault', sessions: [], objects: [task('task_1', 'from the file')], errors: [], invalidWorkspacePaths: [] })
    const { deps } = makeDeps([task('task_1', 'old')])
    await expect(applyScopedVaultReindex(deps, [{ path: 'task/task_1.toml', status: 'M' }])).resolves.toBe(false)
  })
})
