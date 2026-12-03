// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceObject } from '../domain/types'
import type { PoutineIndex } from '../services/sqliteIndex'
import { createAppVaultWriteCoordinator } from './appVaultWriteCoordinator'
import type { LocalObjectMergeHints } from '../services/localObjectMergeHints'
import { forgetNoteAssetCleanup, hasPendingNoteAssetCleanup, requestNoteAssetCleanup } from './noteAssetCleanup'
import { noVaultSelectedLabel } from '../domain/vaultSelection'

const mocks = vi.hoisted(() => ({
  applyScopedVaultReindex: vi.fn(),
  flushVaultGitCommits: vi.fn(),
  saveWorkspaceObject: vi.fn(),
  deleteWorkspaceObject: vi.fn(),
  moveVaultPath: vi.fn(),
}))

vi.mock('../services/scopedVaultReindex', () => ({
  applyScopedVaultReindex: mocks.applyScopedVaultReindex,
}))

vi.mock('../platform/platformApi', () => ({
  platformApi: () => ({ flushVaultGitCommits: mocks.flushVaultGitCommits }),
}))

vi.mock('../services/vault', () => ({
  saveWorkspaceObject: mocks.saveWorkspaceObject,
  deleteWorkspaceObject: mocks.deleteWorkspaceObject,
  moveVaultPath: mocks.moveVaultPath,
}))

describe('createAppVaultWriteCoordinator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  function deps() {
    const index = { exportBytes: () => new Uint8Array() } as unknown as PoutineIndex
    const hints: LocalObjectMergeHints = { writes: new Map(), deletes: new Map() }
    return {
      vaultPath: '/vault',
      workspaceIndexRef: { current: index },
      setWorkspaceIndex: vi.fn(),
      setWorkspaceObjects: vi.fn(),
      setPersistedObjectIds: vi.fn(),
      localObjectMergeHintsRef: { current: hints },
    }
  }

  const project = {
    id: 'project_one',
    name: 'One',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as WorkspaceObject

  it('routes production saves through the scoped read-model update and never commits per write (STORE-9)', async () => {
    mocks.saveWorkspaceObject.mockResolvedValueOnce({ path: '/vault/project/project_one.toml', content: 'project' })
    mocks.applyScopedVaultReindex.mockResolvedValueOnce(true)

    const coordinator = createAppVaultWriteCoordinator(deps())
    const result = await coordinator.saveObjectMutation('/vault', 'project', project, 7)

    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledWith(expect.objectContaining({
      root: '/vault',
      hints: expect.any(Object),
    }), [{ path: 'project/project_one.toml', status: 'M' }])
    // Main's vault write queue commits the write exactly once; the renderer never asks for a commit.
    expect(mocks.flushVaultGitCommits).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
  })

  it('makes a flush wait for main\'s queue to commit the vault\'s writes', async () => {
    mocks.saveWorkspaceObject.mockResolvedValueOnce({ path: '/vault/project/project_one.toml', content: 'project' })
    mocks.applyScopedVaultReindex.mockResolvedValueOnce(true)
    mocks.flushVaultGitCommits.mockResolvedValueOnce({ ok: true })

    const coordinator = createAppVaultWriteCoordinator(deps())
    await coordinator.saveObjectMutation('/vault', 'project', project, 7)
    await coordinator.flush()

    expect(mocks.flushVaultGitCommits).toHaveBeenCalledTimes(1)
    expect(mocks.flushVaultGitCommits).toHaveBeenCalledWith('/vault')
  })

  it('does not flush the placeholder path before a vault is open', async () => {
    const coordinator = createAppVaultWriteCoordinator({ ...deps(), vaultPath: noVaultSelectedLabel })
    await coordinator.flush()
    expect(mocks.flushVaultGitCommits.mock.calls).toEqual([])
  })

  it('a flush whose commit failed in main still resolves: the write stays pending there for the next commit', async () => {
    mocks.flushVaultGitCommits.mockResolvedValueOnce({ ok: false, reason: 'commit failed' })
    const coordinator = createAppVaultWriteCoordinator(deps())
    await expect(coordinator.flush()).resolves.toBeUndefined()
  })

  it('reports read-model hook failure without turning the object save into a file failure', async () => {
    mocks.saveWorkspaceObject.mockResolvedValueOnce({ path: '/vault/project/project_one.toml', content: 'project' })
    mocks.applyScopedVaultReindex.mockResolvedValueOnce(false)

    const coordinator = createAppVaultWriteCoordinator(deps())
    const result = await coordinator.saveObjectMutation('/vault', 'project', project, 8)

    expect(result.readModelStatus).toBe('failed-index-update-object-save-applied')
    expect(result.errors).toContainEqual(expect.objectContaining({
      scope: 'read-model',
      path: 'project/project_one.toml',
    }))
  })

  it('skips a note\'s image cleanup when the device index could not confirm it holds the save (READ-2)', async () => {
    mocks.saveWorkspaceObject.mockResolvedValueOnce({ path: '/vault/note/note_one.md', content: 'no image any more' })
    mocks.applyScopedVaultReindex.mockResolvedValueOnce(false)
    const query = vi.fn(async () => [] as string[])
    requestNoteAssetCleanup('/vault', 'note_one', ['/vault/note/assets/note_one/abc-shot.webp'])

    const coordinator = createAppVaultWriteCoordinator({ ...deps(), readModel: { query } as never })
    const result = await coordinator.saveObjectMutation('/vault', 'note', { id: 'note_one', body: 'no image any more', people: [], createdAt: '', updatedAt: '' } as unknown as WorkspaceObject, 9)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(result.readModelStatus).toBe('failed-index-update-object-save-applied')
    expect(query).not.toHaveBeenCalled()
    expect(hasPendingNoteAssetCleanup('/vault', 'note_one')).toBe(true)
    forgetNoteAssetCleanup('/vault', 'note_one')
  })

  it('routes path moves through scoped old-path delete and new-path update', async () => {
    mocks.moveVaultPath.mockResolvedValueOnce({ oldPath: '/vault/paper/paper_one.md', newPath: '/vault/paper/paper_one.md' })
    mocks.applyScopedVaultReindex.mockResolvedValueOnce(true)

    const coordinator = createAppVaultWriteCoordinator(deps())
    const result = await coordinator.movePathMutation('/vault', 'paper/paper_one.md', 'paper/paper_one.md', 10)

    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledWith(expect.objectContaining({
      root: '/vault',
    }), [
      { path: 'paper/paper_one.md', status: 'D' },
      { path: 'paper/paper_one.md', status: 'M' },
    ])
    expect(result).toMatchObject({
      operation: 'path-move',
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
  })
})
