import { recordWithDefaults } from '../domain/newRecord'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createObjectRepository, objectRepositoryPath } from './objectRepository'
import type { TaskRecord } from '../domain/types'

vi.mock('./vault', () => ({
  loadVaultFiles: vi.fn(),
}))

import { loadVaultFiles } from './vault'

describe('ObjectRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('getObject calls loadVaultFiles with the correct path', async () => {
    const mockTask: TaskRecord = recordWithDefaults('task', {
      id: 'task_rep00002',
      name: 'Hydrated task',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: [],
      dueDate: '',
      urgent: false,
    })
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [mockTask],
      errors: [],
      invalidWorkspacePaths: [],
    })

    const repo = createObjectRepository('/vault')
    const result = await repo.getObject('task', 'task_rep00002')

    expect(loadVaultFiles).toHaveBeenCalledWith('/vault', ['/vault/task/task_rep00002.toml'])
    expect(result).toMatchObject({ id: 'task_rep00002', name: 'Hydrated task' })
  })

  it('getObjects reads the missing files in one load and does not re-read a cached one', async () => {
    const cached: TaskRecord = recordWithDefaults('task', {
      id: 'task_a', name: 'Cached', createdAt: '2026-05-09T00:00:00.000Z', updatedAt: '2026-05-09T00:00:00.000Z', status: 'open', assignees: [], dueDate: '', urgent: false,
    })
    const loaded: TaskRecord = recordWithDefaults('task', {
      id: 'task_b', name: 'Loaded', createdAt: '2026-05-09T00:00:00.000Z', updatedAt: '2026-05-09T00:00:00.000Z', status: 'open', assignees: [], dueDate: '', urgent: false,
    })
    vi.mocked(loadVaultFiles).mockResolvedValueOnce({ root: '/vault', sessions: [], objects: [cached], errors: [], invalidWorkspacePaths: [] })
    const repo = createObjectRepository('/vault')
    await repo.getObject('task', 'task_a')
    vi.mocked(loadVaultFiles).mockResolvedValueOnce({
      root: '/vault',
      sessions: [],
      objects: [loaded],
      errors: [{ path: '/vault/task/task_c.toml', message: 'unreadable', cause: 'read' }],
      invalidWorkspacePaths: ['/vault/task/task_c.toml'],
    })
    const result = await repo.getObjects([
      { kind: 'task', id: 'task_a' },
      { kind: 'task', id: 'task_b' },
      { kind: 'task', id: 'task_c' },
    ])
    expect(loadVaultFiles).toHaveBeenCalledTimes(2)
    expect(loadVaultFiles).toHaveBeenLastCalledWith('/vault', ['/vault/task/task_b.toml', '/vault/task/task_c.toml'])
    expect(result.map((object) => object?.id ?? null)).toEqual(['task_a', 'task_b', null])
  })

  it('getObjectResult reports selected-path lazy load metadata', async () => {
    const mockTask: TaskRecord = recordWithDefaults('task', {
      id: 'task_rep00020',
      name: 'Hydrated task metadata',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: [],
      dueDate: '',
      urgent: false,
    })
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [mockTask],
      errors: [],
      invalidWorkspacePaths: [],
    })

    const repo = createObjectRepository('/vault')
    const result = await repo.getObjectResult('task', 'task_rep00020')

    expect(loadVaultFiles).toHaveBeenCalledWith('/vault', ['/vault/task/task_rep00020.toml'])
    expect(result).toEqual({
      status: 'loaded',
      kind: 'task',
      id: 'task_rep00020',
      path: '/vault/task/task_rep00020.toml',
      object: mockTask,
      fromCache: false,
    })
  })

  it('invalidate clears the cache so the second getObject call re-reads the file', async () => {
    const mockTask: TaskRecord = recordWithDefaults('task', {
      id: 'task_rep00003',
      name: 'Cache task',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: [],
      dueDate: '',
      urgent: false,
    })
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [mockTask],
      errors: [],
      invalidWorkspacePaths: [],
    })

    const repo = createObjectRepository('/vault')

    // First call — hits loadVaultFiles and populates cache
    await repo.getObject('task', 'task_rep00003')
    expect(loadVaultFiles).toHaveBeenCalledTimes(1)

    // Second call — served from cache, no additional file read
    const cached = await repo.getObjectResult('task', 'task_rep00003')
    expect(loadVaultFiles).toHaveBeenCalledTimes(1)
    expect(cached.status).toBe('loaded')
    if (cached.status === 'loaded') expect(cached.fromCache).toBe(true)

    // Invalidate and call again — must re-read
    repo.invalidate('task', 'task_rep00003')
    await repo.getObject('task', 'task_rep00003')
    expect(loadVaultFiles).toHaveBeenCalledTimes(2)
  })

  it('cacheObject replaces a hydrated object with the app canonical object', async () => {
    const staleTask: TaskRecord = recordWithDefaults('task', {
      id: 'task_rep00003',
      name: 'Cache task',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: ['person_old'],
      dueDate: '',
      urgent: false,
    })
    const savedTask: TaskRecord = { ...staleTask, assignees: [] }
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [staleTask],
      errors: [],
      invalidWorkspacePaths: [],
    })

    const repo = createObjectRepository('/vault')
    await repo.getObject('task', 'task_rep00003')
    repo.cacheObject('task', savedTask)

    const cached = await repo.getObjectResult('task', 'task_rep00003')

    expect(loadVaultFiles).toHaveBeenCalledTimes(1)
    expect(cached).toMatchObject({ status: 'loaded', object: savedTask, fromCache: true })
  })

  it('getObjectResult returns an error when the selected object file cannot be loaded', async () => {
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [],
      errors: [{ path: '/vault/task/task_missing.toml', message: 'ENOENT' }],
      invalidWorkspacePaths: ['/vault/task/task_missing.toml'],
    })

    const repo = createObjectRepository('/vault')

    await expect(repo.getObject('task', 'task_missing')).resolves.toBeNull()
    await expect(repo.getObjectResult('task', 'task_missing')).resolves.toEqual({
      status: 'error',
      kind: 'task',
      id: 'task_missing',
      path: '/vault/task/task_missing.toml',
      error: 'ENOENT',
    })
  })

  it('getObjectResult keeps the absent mark a read the platform coded as no file carries (READ-2)', async () => {
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [],
      errors: [{ path: '/vault/task/task_gone.toml', message: 'ENOENT: no such file or directory', cause: 'read', absent: true }],
      invalidWorkspacePaths: ['/vault/task/task_gone.toml'],
    })

    await expect(createObjectRepository('/vault').getObjectResult('task', 'task_gone')).resolves.toMatchObject({ status: 'error', cause: 'read', absent: true })
  })

  it('getObjectResult says why a file that holds another object\'s id is read-only, never missing (FR10)', async () => {
    const otherTask: TaskRecord = recordWithDefaults('task', {
      id: 'task_other',
      name: 'Other task',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: [],
      dueDate: '',
      urgent: false,
    })
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [otherTask],
      errors: [],
      invalidWorkspacePaths: [],
    })

    const repo = createObjectRepository('/vault')

    await expect(repo.getObjectResult('task', 'task_requested')).resolves.toEqual({
      status: 'error',
      kind: 'task',
      id: 'task_requested',
      path: '/vault/task/task_requested.toml',
      error: 'task/task_requested.toml holds the id task_other, not task_requested, so it opens read-only (a save would write under the wrong id). Rename the file to task_other.toml, or set its id to task_requested, to edit it.',
      cause: 'parse',
    })
  })

  it('objectRepositoryPath trims a trailing vault slash', () => {
    expect(objectRepositoryPath('/vault/', 'task', 'task_rep00004')).toBe('/vault/task/task_rep00004.toml')
  })

  it('notifies subscribers when a newer copy of an object is cached', () => {
    const repository = createObjectRepository('/vault')
    const listener = vi.fn()
    const unsubscribe = repository.subscribe?.(listener)
    const task: TaskRecord = recordWithDefaults('task', {
      id: 'task_rep00009',
      name: 'Changed on disk',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: [],
      urgent: false,
    })
    repository.cacheObject('task', task)
    repository.invalidate('task', task.id)
    expect(listener).toHaveBeenNthCalledWith(1, 'task', task.id)
    expect(listener).toHaveBeenNthCalledWith(2, 'task', task.id)
    unsubscribe?.()
    repository.cacheObject('task', task)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('ObjectRepository without a vault API (READ-2)', () => {
  it('reports an error, not missing, when loadVaultFiles keys its error to the vault root', async () => {
    vi.mocked(loadVaultFiles).mockResolvedValue({
      root: '/vault',
      sessions: [],
      objects: [],
      errors: [{ path: '/vault', message: 'Vault API is unavailable.' }],
      invalidWorkspacePaths: [],
    })
    const result = await createObjectRepository('/vault').getObjectResult('study', 'study_x')
    expect(result).toMatchObject({ status: 'error', error: 'Vault API is unavailable.', path: '/vault/study/study_x.md' })
  })
})
