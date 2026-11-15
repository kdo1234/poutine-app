import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { isLazyWorkspaceObjectMutationReady, useLazyWorkspaceObject } from './useLazyWorkspaceObject'
import type { ObjectRepository, ObjectRepositoryListener } from '../services/objectRepository'
import type { TaskRecord } from '../domain/types'
import { taskRecord } from '../test/recordFixtures'

describe('useLazyWorkspaceObject', () => {
  it('stays idle when disabled', () => {
    const repository = fakeRepository()
    const { result } = renderHook(() => useLazyWorkspaceObject<TaskRecord>(repository, 'task', 'task_00000001', { enabled: false }))

    expect(result.current).toEqual({ status: 'idle' })
    expect(repository.getObjectResult).not.toHaveBeenCalled()
  })

  it('loads the selected object through the repository', async () => {
    const task = taskRecord({ status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_00000001', name: 'Lazy task' })
    const repository = fakeRepository(async () => ({
      status: 'loaded',
      kind: 'task',
      id: task.id,
      path: '/vault/task/task_00000001.toml',
      object: task,
      fromCache: false,
    }))

    const { result } = renderHook(() => useLazyWorkspaceObject<TaskRecord>(repository, 'task', task.id))

    await waitFor(() => expect(result.current.status).toBe('loaded'))
    expect(repository.getObjectResult).toHaveBeenCalledWith('task', task.id)
    expect(result.current).toMatchObject({ status: 'loaded', object: task, fromCache: false })
  })

  it('ignores stale async results after the selected id changes', async () => {
    let resolveFirst: ((value: Awaited<ReturnType<ObjectRepository['getObjectResult']>>) => void) | undefined
    const second = taskRecord({ status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_00000002', name: 'Second task' })
    const repository = fakeRepository((kind, id) => {
      if (id === 'task_00000001') {
        return new Promise((resolve) => { resolveFirst = resolve })
      }
      return Promise.resolve({
        status: 'loaded',
        kind,
        id,
        path: '/vault/task/task_00000002.toml',
        object: second,
        fromCache: false,
      })
    })

    const { result, rerender } = renderHook(({ id }) => useLazyWorkspaceObject<TaskRecord>(repository, 'task', id), {
      initialProps: { id: 'task_00000001' },
    })
    rerender({ id: 'task_00000002' })
    resolveFirst?.({
      status: 'loaded',
      kind: 'task',
      id: 'task_00000001',
      path: '/vault/task/task_00000001.toml',
      object: taskRecord({ status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_00000001', name: 'First task' }),
      fromCache: false,
    })

    await waitFor(() => expect(result.current).toMatchObject({ status: 'loaded', object: second }))
  })

  it('reloads an open panel when the repository caches a newer copy from disk (watcher / Rebuild Index)', async () => {
    const original = taskRecord({ id: 'task_00000001', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', name: 'Before external edit' })
    const external = taskRecord({ id: 'task_00000001', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', name: 'After external edit', updatedAt: '2026-06-06T12:00:00.000Z' })
    const repository = subscribableRepository(original)
    const { result } = renderHook(() => useLazyWorkspaceObject<TaskRecord>(repository, 'task', original.id))
    await waitFor(() => expect(result.current).toMatchObject({ status: 'loaded', object: original }))

    act(() => {
      repository.cacheObject('task', external)
    })

    await waitFor(() => expect(result.current).toMatchObject({ status: 'loaded', object: external }))
  })

  it('does not flash "loading" (which disables and blurs the editor) when a just-saved new object becomes persisted', () => {
    const saved = taskRecord({ id: 'task_00000001', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', name: 'Just created' })
    const repository = { ...subscribableRepository(saved), peekObject: vi.fn(() => saved) }
    const { result, rerender } = renderHook(({ enabled }) => useLazyWorkspaceObject<TaskRecord>(repository, 'task', saved.id, { enabled }), {
      initialProps: { enabled: false },
    })
    expect(result.current).toEqual({ status: 'idle' })

    rerender({ enabled: true })

    expect(result.current).toMatchObject({ status: 'loaded', object: saved })
    expect(isLazyWorkspaceObjectMutationReady(true, result.current)).toBe(true)
  })

  it('allows mutation for new objects before hydration is available', () => {
    expect(isLazyWorkspaceObjectMutationReady(false, { status: 'idle' })).toBe(true)
    expect(isLazyWorkspaceObjectMutationReady(false, { status: 'loading' })).toBe(true)
    expect(isLazyWorkspaceObjectMutationReady(false, { status: 'missing', path: '', error: 'Missing' })).toBe(true)
  })

  it('blocks persisted object mutation until canonical hydration succeeds', () => {
    const task = taskRecord({ id: 'task_00000001', name: 'Task', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z' })

    expect(isLazyWorkspaceObjectMutationReady(true, { status: 'idle' })).toBe(false)
    expect(isLazyWorkspaceObjectMutationReady(true, { status: 'loading' })).toBe(false)
    expect(isLazyWorkspaceObjectMutationReady(true, { status: 'missing', path: '/vault/task/task_00000001.toml', error: 'Missing' })).toBe(false)
    expect(isLazyWorkspaceObjectMutationReady(true, { status: 'error', path: '/vault/task/task_00000001.toml', error: 'Failed' })).toBe(false)
    expect(isLazyWorkspaceObjectMutationReady(true, {
      status: 'loaded',
      object: task,
      path: '/vault/task/task_00000001.toml',
      fromCache: false,
    })).toBe(true)
  })
})

function fakeRepository(
  getObjectResult: ObjectRepository['getObjectResult'] = vi.fn(),
): ObjectRepository {
  return {
    getObject: vi.fn(async () => null),
    getObjects: vi.fn(async () => []),
    getObjectResult: vi.fn(getObjectResult),
    cacheObject: vi.fn(),
    invalidate: vi.fn(),
    clearCache: vi.fn(),
  }
}



function subscribableRepository(initial: TaskRecord): ObjectRepository {
  let current = initial
  const listeners = new Set<ObjectRepositoryListener>()
  return {
    getObject: vi.fn(async () => current),
    getObjects: vi.fn(async (requests: readonly { id: string }[]) => requests.map((request) => request.id === current.id ? current : null)),
    getObjectResult: vi.fn(async (kind, id) => ({ status: 'loaded' as const, kind, id, path: `/vault/task/${id}.toml`, object: current, fromCache: true })),
    cacheObject: vi.fn((kind, object) => {
      current = object as TaskRecord
      listeners.forEach((listener) => listener(kind, object.id))
    }),
    invalidate: vi.fn(),
    clearCache: vi.fn(),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
