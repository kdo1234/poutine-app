import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaultWriteCoordinator, vaultWriteTarget } from './vaultWriteCoordinator'
import { VaultObjectExistsError, VaultSaveConflictError } from './vaultSaveErrors'
import type { WorkspaceObject } from '../domain/types'

const mocks = vi.hoisted(() => ({
  saveWorkspaceObject: vi.fn(),
  deleteWorkspaceObject: vi.fn(),
  moveVaultPath: vi.fn(),
}))

vi.mock('./vault', () => ({
  saveWorkspaceObject: mocks.saveWorkspaceObject,
  deleteWorkspaceObject: mocks.deleteWorkspaceObject,
  moveVaultPath: mocks.moveVaultPath,
}))

function object(id: string): WorkspaceObject {
  return {
    id,
    name: id,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false,
  } as WorkspaceObject
}

describe('vault write coordinator', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    mocks.saveWorkspaceObject.mockReset()
    mocks.deleteWorkspaceObject.mockReset()
    mocks.moveVaultPath.mockReset()
  })

  // STORE-9: a write the queue runs late (behind an iOS sync's writes) lands; the save must
  // report that, never a failure, so it is reported slow and waited for.
  it('never fails a slow write: it reports it slow and resolves with the write\'s real outcome', async () => {
    vi.useFakeTimers()
    const onSlowWrite = vi.fn()
    const coordinator = createVaultWriteCoordinator({ timeoutMs: 50, hooks: { onSlowWrite } })
    let land: (value: { path: string; content: string }) => void = () => undefined
    mocks.saveWorkspaceObject.mockReturnValueOnce(new Promise((resolve) => { land = resolve }))

    const save = coordinator.saveObject('/vault', 'project', object('project_one'))
    let settled: 'resolved' | 'rejected' | null = null
    save.then(() => { settled = 'resolved' }, () => { settled = 'rejected' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onSlowWrite).toHaveBeenCalledWith(50)
    expect(settled).toBeNull()

    land({ path: '/vault/project/project_one.toml', content: 'landed late' })
    await expect(save).resolves.toEqual({ path: '/vault/project/project_one.toml', content: 'landed late' })
    expect(onSlowWrite).toHaveBeenCalledTimes(1)
  })

  it('a write that fails after being slow reports its real failure', async () => {
    vi.useFakeTimers()
    const coordinator = createVaultWriteCoordinator({ timeoutMs: 50 })
    let fail: (error: Error) => void = () => undefined
    mocks.saveWorkspaceObject.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))

    const save = coordinator.saveObject('/vault', 'project', object('project_one'))
    const rejection = expect(save).rejects.toThrow('EACCES')
    await vi.advanceTimersByTimeAsync(100)
    fail(new Error('EACCES'))
    await rejection
  })

  it('a later write waits behind a slow one and then runs (no rejected writes)', async () => {
    vi.useFakeTimers()
    const coordinator = createVaultWriteCoordinator({ timeoutMs: 50 })
    let land: (value: { path: string; content: string }) => void = () => undefined
    mocks.saveWorkspaceObject
      .mockReturnValueOnce(new Promise((resolve) => { land = resolve }))
      .mockResolvedValueOnce({ path: '/vault/project/project_two.toml', content: 'ok' })

    const first = coordinator.saveObject('/vault', 'project', object('project_one'))
    const second = coordinator.saveObject('/vault', 'project', object('project_two'))
    await vi.advanceTimersByTimeAsync(100)
    expect(mocks.saveWorkspaceObject).toHaveBeenCalledTimes(1)

    land({ path: '/vault/project/project_one.toml', content: 'late' })
    await expect(first).resolves.toEqual({ path: '/vault/project/project_one.toml', content: 'late' })
    await expect(second).resolves.toEqual({ path: '/vault/project/project_two.toml', content: 'ok' })
  })

  it('a save conflict or create-on-existing rejection does not block later writes', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.saveWorkspaceObject
      .mockRejectedValueOnce(new VaultSaveConflictError({ kind: 'note', objectId: 'note_1', path: '/vault/note/note_1.md' }))
      .mockRejectedValueOnce(new VaultObjectExistsError({ kind: 'person', objectId: 'person_1', path: '/vault/person/person_1.toml' }))
      .mockResolvedValueOnce({ path: '/vault/task/task_1.toml', content: 'ok' })

    await expect(coordinator.saveObject('/vault', 'note', object('note_1'))).rejects.toBeInstanceOf(VaultSaveConflictError)
    await expect(coordinator.saveObject('/vault', 'person', object('person_1'))).rejects.toBeInstanceOf(VaultObjectExistsError)
    await expect(coordinator.saveObject('/vault', 'task', object('task_1'))).resolves.toEqual({ path: '/vault/task/task_1.toml', content: 'ok' })
    await expect(coordinator.flush()).resolves.toBeUndefined()
  })

  it('a failed write affects only that write: later writes to the same and to a different path proceed', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.saveWorkspaceObject
      .mockRejectedValueOnce(new Error('EACCES: permission denied'))
      .mockResolvedValueOnce({ path: '/vault/project/project_one.toml', content: 'retry' })
      .mockResolvedValueOnce({ path: '/vault/task/task_1.toml', content: 'other' })

    await expect(coordinator.saveObject('/vault', 'project', object('project_one'))).rejects.toThrow('EACCES: permission denied')
    await expect(coordinator.saveObject('/vault', 'project', object('project_one'))).resolves.toEqual({ path: '/vault/project/project_one.toml', content: 'retry' })
    await expect(coordinator.saveObject('/vault', 'task', object('task_1'))).resolves.toEqual({ path: '/vault/task/task_1.toml', content: 'other' })
    await expect(coordinator.flush()).resolves.toBeUndefined()
    expect(mocks.saveWorkspaceObject).toHaveBeenCalledTimes(3)
  })

  it('counts the jobs that failed, so a vault switch can refuse to discard an edit whose save failed (STORE-4)', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.saveWorkspaceObject
      .mockRejectedValueOnce(new Error('EACCES: permission denied'))
      .mockResolvedValueOnce({ path: '/vault/task/task_1.toml', content: 'ok' })
    expect(coordinator.failedWriteCount?.()).toBe(0)
    await expect(coordinator.saveObject('/vault', 'task', object('task_0'))).rejects.toThrow('EACCES')
    await coordinator.saveObject('/vault', 'task', object('task_1'))
    await coordinator.flush()
    expect(coordinator.failedWriteCount?.()).toBe(1)
  })

  it('reports a failure by write target, so another path\'s failure is not this one\'s, until a later write to the target lands', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.saveWorkspaceObject
      .mockRejectedValueOnce(new Error('EACCES: permission denied'))
      .mockResolvedValueOnce({ path: '/vault/task/task_1.toml', content: 'ok' })
      .mockResolvedValueOnce({ path: '/vault/task/task_0.toml', content: 'retry' })
    await expect(coordinator.saveObject('/vault', 'task', object('task_0'))).rejects.toThrow('EACCES')
    await coordinator.saveObject('/vault', 'task', object('task_1'))
    await coordinator.flush()
    expect(coordinator.failureSince?.(vaultWriteTarget('task', 'task_0'), 0)).toContain('EACCES')
    expect(coordinator.failureSince?.(vaultWriteTarget('task', 'task_1'), 0)).toBeUndefined()
    expect(coordinator.failureSince?.(vaultWriteTarget('task', 'task_0'), 1)).toBeUndefined()
    await coordinator.saveObject('/vault', 'task', object('task_0'))
    expect(coordinator.failureSince?.(vaultWriteTarget('task', 'task_0'), 0)).toBeUndefined()
  })

  it('a failed delete or move does not block later writes', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.deleteWorkspaceObject.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    mocks.moveVaultPath.mockRejectedValueOnce(new Error('EBUSY'))
    mocks.saveWorkspaceObject.mockResolvedValueOnce({ path: '/vault/task/task_1.toml', content: 'ok' })

    await expect(coordinator.deleteObject('/vault', 'task', 'task_0')).rejects.toThrow('ENOENT')
    await expect(coordinator.movePathMutation('/vault', 'a.md', 'b.md', 1)).rejects.toThrow('EBUSY')
    await expect(coordinator.saveObject('/vault', 'task', object('task_1'))).resolves.toEqual({ path: '/vault/task/task_1.toml', content: 'ok' })
  })

  it('runs each write\'s read-model update before the next write starts, and flush waits for main\'s queue to commit them (STORE-9)', async () => {
    const events: string[] = []
    let releaseIndex: () => void = () => undefined
    const indexGate = new Promise<void>((resolve) => { releaseIndex = resolve })
    const coordinator = createVaultWriteCoordinator({
      hooks: {
        applyReadModelMutation: async (result) => {
          events.push(`index start ${result.objectId}`)
          if (result.objectId === 'task_1') await indexGate
          events.push(`index end ${result.objectId}`)
        },
        drainVaultQueue: async () => { events.push('main queue drained') },
      },
    })
    mocks.saveWorkspaceObject.mockImplementation(async (_root: string, _kind: string, saved: WorkspaceObject) => {
      events.push(`write ${saved.id}`)
      return { path: `/vault/task/${saved.id}.toml`, content: 'ok' }
    })

    const first = coordinator.saveObjectMutation('/vault', 'task', object('task_1'), 1)
    const second = coordinator.saveObjectMutation('/vault', 'task', object('task_2'), 1)
    let flushed = false
    const flush = coordinator.flush().then(() => { flushed = true })
    await vi.waitFor(() => expect(events).toContain('index start task_1'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(events).not.toContain('write task_2')
    expect(flushed).toBe(false)

    releaseIndex()
    await Promise.all([first, second, flush])
    // No commit per write: main's vault write queue commits each write exactly once, and a
    // flush waits for it once, after the window's last job.
    expect(events).toEqual([
      'write task_1', 'index start task_1', 'index end task_1',
      'write task_2', 'index start task_2', 'index end task_2',
      'main queue drained',
    ])
    await expect(first).resolves.toMatchObject({ gitStatus: 'not-run' })
  })

  it('runs binary and raw file writes as jobs, serialized with object saves', async () => {
    const events: string[] = []
    const files = new Map<string, string>([['/vault/settings/members.yaml', 'opened text']])
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async (path: string) => { if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(path) }),
        writeFile: vi.fn(async (path: string, content: string) => { events.push(`write ${path}`); files.set(path, content); return { ok: true } }),
        writeBinaryFile: vi.fn(async (path: string) => { events.push(`write ${path}`); return { ok: true } }),
      },
    })
    let releaseSave: () => void = () => undefined
    mocks.saveWorkspaceObject.mockImplementation(() => new Promise((resolve) => {
      releaseSave = () => { events.push('write task'); resolve({ path: '/vault/task/task_1.toml', content: 'ok' }) }
    }))
    const coordinator = createVaultWriteCoordinator()

    const save = coordinator.saveObject('/vault', 'task', object('task_1'))
    const asset = coordinator.writeVaultFile('/vault', '/vault/note/assets/note_1/a.webp', new Uint8Array([1]))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(events).toEqual([])
    releaseSave()
    await expect(asset).resolves.toEqual({ path: '/vault/note/assets/note_1/a.webp', gitStatus: 'not-run', errors: [] })
    await save
    expect(events).toEqual(['write task', 'write /vault/note/assets/note_1/a.webp'])

    // A raw text edit is compare-before-write against the text it was opened from.
    files.set('/vault/settings/members.yaml', 'changed elsewhere')
    await expect(coordinator.writeVaultFile('/vault', '/vault/settings/members.yaml', 'my edit', { expectedText: 'opened text' })).rejects.toThrow(/changed on disk/)
    expect(files.get('/vault/settings/members.yaml')).toBe('changed elsewhere')
    await coordinator.writeVaultFile('/vault', '/vault/settings/members.yaml', 'my edit', { expectedText: 'changed elsewhere' })
    expect(files.get('/vault/settings/members.yaml')).toBe('my edit')
    Reflect.deleteProperty(window, 'poutine')
  })

  it('passes create-only saves through to the vault save boundary', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.saveWorkspaceObject.mockResolvedValueOnce({ path: '/vault/person/person_1.toml', content: 'ok' })
    await coordinator.saveObjectMutation('/vault', 'person', object('person_1'), 1, { createOnly: true })
    expect(mocks.saveWorkspaceObject).toHaveBeenCalledWith('/vault', 'person', object('person_1'), { createOnly: true })
  })

  it('dispatches the vault-object-committed event after a successful save', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.saveWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml', content: 'ok' })
    const listener = vi.fn()
    window.addEventListener('poutine:vault-object-committed', listener)

    await coordinator.saveObject('/vault', 'project', object('project_one'))

    expect(listener).toHaveBeenCalledTimes(1)
    window.removeEventListener('poutine:vault-object-committed', listener)
  })

  it('routes legacy saveObject compatibility calls through mutation hooks', async () => {
    const applyReadModelMutation = vi.fn(async () => undefined)
    const coordinator = createVaultWriteCoordinator({ hooks: { applyReadModelMutation } })
    mocks.saveWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml', content: 'ok' })

    await expect(coordinator.saveObject('/vault', 'project', object('project_one'))).resolves.toEqual({
      path: '/vault/project/project_one.toml',
      content: 'ok',
    })

    expect(applyReadModelMutation).toHaveBeenCalledWith(expect.objectContaining({
      objectId: 'project_one',
      relativePath: 'project/project_one.toml',
      operation: 'update',
      generation: 0,
    }))
  })

  it('routes legacy deleteObject compatibility calls through mutation hooks', async () => {
    const applyReadModelMutation = vi.fn(async () => undefined)
    const coordinator = createVaultWriteCoordinator({ hooks: { applyReadModelMutation } })
    mocks.deleteWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml' })

    await expect(coordinator.deleteObject('/vault', 'project', 'project_one')).resolves.toEqual({
      path: '/vault/project/project_one.toml',
    })

    expect(applyReadModelMutation).toHaveBeenCalledWith(expect.objectContaining({
      objectId: 'project_one',
      relativePath: 'project/project_one.toml',
      operation: 'delete',
      generation: 0,
    }))
  })

  it('returns a normalized save mutation result', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.saveWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml', content: 'ok' })

    await expect(coordinator.saveObjectMutation('/vault', 'project', object('project_one'), 7)).resolves.toMatchObject({
      vaultRoot: '/vault',
      objectKind: 'project',
      objectId: 'project_one',
      relativePath: 'project/project_one.toml',
      operation: 'update',
      generation: 7,
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
  })

  it('returns a normalized delete mutation result', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.deleteWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml' })

    await expect(coordinator.deleteObjectMutation('/vault', 'project', 'project_one', 8)).resolves.toMatchObject({
      vaultRoot: '/vault',
      objectKind: 'project',
      objectId: 'project_one',
      relativePath: 'project/project_one.toml',
      operation: 'delete',
      generation: 8,
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
  })

  it('returns a normalized path-move mutation result', async () => {
    const coordinator = createVaultWriteCoordinator()
    mocks.moveVaultPath.mockResolvedValue({ oldPath: '/vault/paper/paper_one.md', newPath: '/vault/paper/paper_one.md' })

    await expect(coordinator.movePathMutation('/vault', 'paper/paper_one.md', 'paper/paper_one.md', 14)).resolves.toMatchObject({
      vaultRoot: '/vault',
      relativePath: 'paper/paper_one.md',
      oldRelativePath: 'paper/paper_one.md',
      newRelativePath: 'paper/paper_one.md',
      operation: 'path-move',
      generation: 14,
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
    expect(mocks.moveVaultPath).toHaveBeenCalledWith('/vault', 'paper/paper_one.md', 'paper/paper_one.md')
  })

  it('routes path-move mutations through the read-model hook', async () => {
    const applyReadModelMutation = vi.fn(async () => undefined)
    const coordinator = createVaultWriteCoordinator({ hooks: { applyReadModelMutation } })
    mocks.moveVaultPath.mockResolvedValue({ oldPath: '/vault/paper/paper_one.md', newPath: '/vault/paper/paper_one.md' })

    await expect(coordinator.movePathMutation('/vault', 'paper/paper_one.md', 'paper/paper_one.md', 15)).resolves.toMatchObject({
      operation: 'path-move',
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
    expect(applyReadModelMutation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'path-move',
      oldRelativePath: 'paper/paper_one.md',
      newRelativePath: 'paper/paper_one.md',
    }))
  })

  it('reports a successful read-model hook in the mutation result', async () => {
    const applyReadModelMutation = vi.fn(async () => undefined)
    const coordinator = createVaultWriteCoordinator({ hooks: { applyReadModelMutation } })
    mocks.saveWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml', content: 'ok' })

    await expect(coordinator.saveObjectMutation('/vault', 'project', object('project_one'), 9)).resolves.toMatchObject({
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
    expect(applyReadModelMutation).toHaveBeenCalledWith(expect.objectContaining({
      objectId: 'project_one',
      relativePath: 'project/project_one.toml',
      operation: 'update',
    }))
  })

  it('reports read-model failure separately from a successful file save', async () => {
    const coordinator = createVaultWriteCoordinator({
      hooks: {
        applyReadModelMutation: vi.fn(async () => {
          throw new Error('SQLite update failed')
        }),
      },
    })
    mocks.saveWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml', content: 'ok' })

    await expect(coordinator.saveObjectMutation('/vault', 'project', object('project_one'), 10)).resolves.toMatchObject({
      readModelStatus: 'failed-index-update-object-save-applied',
      gitStatus: 'not-run',
      errors: [{
        scope: 'read-model',
        path: 'project/project_one.toml',
        message: 'SQLite update failed',
      }],
    })
  })

  it('drains main\'s queue only on flush, never per write', async () => {
    const drainVaultQueue = vi.fn(async () => undefined)
    const coordinator = createVaultWriteCoordinator({ hooks: { drainVaultQueue } })
    mocks.deleteWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_one.toml' })
    mocks.saveWorkspaceObject.mockResolvedValue({ path: '/vault/project/project_two.toml', content: 'ok' })

    await coordinator.deleteObjectMutation('/vault', 'project', 'project_one', 11)
    await coordinator.saveObjectMutation('/vault', 'project', object('project_two'), 12)
    expect(drainVaultQueue).not.toHaveBeenCalled()
    await coordinator.flush()
    expect(drainVaultQueue).toHaveBeenCalledTimes(1)
  })

  it('does not poison later writes when a post-save hook fails', async () => {
    const coordinator = createVaultWriteCoordinator({
      hooks: {
        applyReadModelMutation: vi.fn(async () => {
          throw new Error('SQLite update failed')
        }),
      },
    })
    mocks.saveWorkspaceObject
      .mockResolvedValueOnce({ path: '/vault/project/project_one.toml', content: 'one' })
      .mockResolvedValueOnce({ path: '/vault/project/project_two.toml', content: 'two' })

    await expect(coordinator.saveObjectMutation('/vault', 'project', object('project_one'), 12)).resolves.toMatchObject({
      readModelStatus: 'failed-index-update-object-save-applied',
    })
    await expect(coordinator.saveObjectMutation('/vault', 'project', object('project_two'), 13)).resolves.toMatchObject({
      objectId: 'project_two',
      readModelStatus: 'failed-index-update-object-save-applied',
    })
    expect(mocks.saveWorkspaceObject).toHaveBeenCalledTimes(2)
  })

  it('flush waits for a slow write to land instead of failing', async () => {
    vi.useFakeTimers()
    const coordinator = createVaultWriteCoordinator({ timeoutMs: 50 })
    let land: (value: { path: string; content: string }) => void = () => undefined
    mocks.saveWorkspaceObject.mockReturnValueOnce(new Promise((resolve) => { land = resolve }))

    const save = coordinator.saveObject('/vault', 'project', object('project_one'))
    const flushed = coordinator.flush()
    await vi.advanceTimersByTimeAsync(100)
    land({ path: '/vault/project/project_one.toml', content: 'late' })
    await expect(save).resolves.toEqual({ path: '/vault/project/project_one.toml', content: 'late' })
    await expect(flushed).resolves.toBeUndefined()
  })
})
