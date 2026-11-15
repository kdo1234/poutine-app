import { vaultActionSpies } from '../test/vaultActions.testkit'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { historyBinaryVersionSummary, historyRestorePathUnsavedReason } from '../domain/objectHistoryRestore'
const flushVaultForExport = vi.hoisted(() => vi.fn(async (_root: string, _reason: string): Promise<{ ok: true } | { ok: false; reason: string }> => ({ ok: true })))
vi.mock('../services/rendererVaultFlush', () => ({ flushVaultForExport }))

import { historyTargetForPath, objectHistoryPanelId, objectVersionRestoreConfirmation, showChangesRevisions, useObjectHistory } from './useObjectHistory'

function installGitHistoryApi() {
  const api = {
    objectGitHistory: vi.fn(async (_root: string, path: string) => ({
      ok: true as const,
      entries: [
        { revision: `${path}-r2`, date: '2026-06-02', author: 'k', subject: 'second' },
        { revision: `${path}-r1`, date: '2026-06-01', author: 'k', subject: 'first' },
      ],
      hasMore: false,
    })),
    objectGitVersion: vi.fn(async (_root: string, path: string, revision: string) => ({ ok: true as const, content: `${path}@${revision}` })),
  }
  Object.defineProperty(window, 'poutine', { configurable: true, value: api })
  return api
}

describe('showChangesRevisions', () => {
  const entries = [
    { revision: 'new', shortRevision: 'new', committedAt: '2026-06-03', subject: 'new', relativePath: 'note/n.md' },
    { revision: 'gone', shortRevision: 'gone', committedAt: '2026-06-02', subject: 'gone', relativePath: 'note/n.md', deleted: true },
    { revision: 'old', shortRevision: 'old', committedAt: '2026-06-01', subject: 'old', relativePath: 'note/n.md' },
  ]

  it('keeps the selected non-deleted commit, otherwise the newest, against the worktree', () => {
    expect(showChangesRevisions(entries, 'old')).toEqual({ leftRevision: 'old', rightRevision: 'WORKTREE' })
    expect(showChangesRevisions(entries, 'gone')).toEqual({ leftRevision: 'new', rightRevision: 'WORKTREE' })
    expect(showChangesRevisions(entries, 'WORKTREE')).toEqual({ leftRevision: 'new', rightRevision: 'WORKTREE' })
    expect(showChangesRevisions([], 'WORKTREE')).toEqual({ leftRevision: 'WORKTREE', rightRevision: 'WORKTREE' })
  })
})

describe('useObjectHistory (APP-2: each history panel owns its state)', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('keeps two open history panels apart, and closing one leaves the other', async () => {
    installGitHistoryApi()
    const openObjectPanel = vi.fn()
    const { result } = renderHook(() => useObjectHistory({ sessionVaultId: 'vault_test', vaultPath: '/vault', actionsRef: { current: undefined }, openObjectPanel }))

    await act(async () => {
      await result.current.openObjectHistoryPanel('task', 'task_a', 'Task A', '/vault/task/task_a.toml')
      await result.current.openObjectHistoryPanel('note', 'note_b', 'Note B', '/vault/note/note_b.md')
    })

    const taskPanelId = 'object-history:task:task_a'
    const notePanelId = 'object-history:note:note_b'
    expect(openObjectPanel.mock.calls.map(([panel]) => panel.id)).toEqual([taskPanelId, notePanelId])
    await waitFor(() => expect(result.current.objectHistoryPanelState(taskPanelId)?.loading).toBe(false))
    expect(result.current.objectHistoryPanelState(taskPanelId)?.title).toBe('Task A')
    expect(result.current.objectHistoryPanelState(notePanelId)?.title).toBe('Note B')

    act(() => result.current.selectObjectHistoryVersion(taskPanelId, 'right', '/vault/task/task_a.toml-r1'))
    expect(result.current.objectHistoryPanelState(taskPanelId)?.rightRevision).toBe('/vault/task/task_a.toml-r1')
    expect(result.current.objectHistoryPanelState(notePanelId)?.rightRevision).toBe('WORKTREE')

    act(() => result.current.closeObjectHistoryPanel(taskPanelId))
    expect(result.current.objectHistoryPanelState(taskPanelId)).toBeUndefined()
    expect(result.current.objectHistoryPanelState(notePanelId)?.title).toBe('Note B')
  })

  it('shows the file on disk as the current worktree, and an empty one for a file not written yet, never a re-serialized object (FR93, SD5)', async () => {
    const api = installGitHistoryApi()
    const missing = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    Object.assign(api, { readFile: vi.fn(async (path: string) => { if (path.endsWith('task_a.toml')) return 'flushed draft on disk'; throw missing }) })
    const { result } = renderHook(() => useObjectHistory({ sessionVaultId: 'vault_test', vaultPath: '/vault', actionsRef: { current: undefined }, openObjectPanel: vi.fn() }))
    await act(async () => {
      await result.current.openObjectHistoryPanel('task', 'task_a', 'Task A', '/vault/task/task_a.toml')
      await result.current.openObjectHistoryPanel('note', 'note_b', 'Note B', '/vault/note/note_b.md')
    })
    expect(result.current.objectHistoryPanelState('object-history:task:task_a')?.versions.WORKTREE).toBe('flushed draft on disk')
    expect(result.current.objectHistoryPanelState('object-history:note:note_b')?.versions.WORKTREE).toBe('')
  })

  // FR83 (batch 3 delete and rename probes): the commit that deleted the file is labelled and
  // never offered as content; an empty version is never restored.
  it('opens on a real version, never the deletion entry, and refuses to restore a deletion or an empty version', async () => {
    const entries = [
      { revision: 'r4', shortRevision: 'r4', committedAt: '2026-06-04T00:00:00.000Z', subject: 'recreated', relativePath: 'note/note_hr.md' },
      { revision: 'r3', shortRevision: 'r3', committedAt: '2026-06-03T00:00:00.000Z', subject: 'delete', relativePath: 'note/note_hr.md', deleted: true },
      { revision: 'r2', shortRevision: 'r2', committedAt: '2026-06-02T00:00:00.000Z', subject: 'emptied', relativePath: 'note/note_hr.md' },
      { revision: 'r1', shortRevision: 'r1', committedAt: '2026-06-01T00:00:00.000Z', subject: 'first', relativePath: 'note/old.md' },
    ]
    const contents: Record<string, string> = { r4: 'Version four', r2: '', r1: 'Version one' }
    const api = {
      objectGitHistory: vi.fn(async () => ({ ok: true as const, entries, hasMore: false })),
      objectGitVersion: vi.fn(async (_root: string, _path: string, revision: string) => ({ ok: true as const, content: contents[revision] })),
      objectGitRestoreStatus: vi.fn(async () => ({ ok: true as const, clean: true, dirtyPaths: [] })),
      restoreObjectGitVersion: vi.fn(async () => ({ ok: true as const, content: 'restored' })),
      confirmDestructive: vi.fn(async () => ({ confirmed: true })),
    }
    Object.defineProperty(window, 'poutine', { configurable: true, value: api })
    const { result } = renderHook(() => useObjectHistory({ sessionVaultId: 'vault_test', vaultPath: '/vault', actionsRef: { current: undefined }, openObjectPanel: vi.fn() }))
    const panelId = 'object-history:note:note_hr'
    const panel = () => result.current.objectHistoryPanelState(panelId)!

    await act(async () => {
      await result.current.openObjectHistoryPanel('note', 'note_hr', 'Plan', '/vault/note/note_hr.md')
    })
    // From skips the deletion: the version before the latest is r2.
    await waitFor(() => expect(panel().versions.r2).toBe(''))
    expect(panel().leftRevision).toBe('r2')
    await waitFor(() => expect(panel().restoreStatus).toBe('clean'))
    expect(result.current.objectHistoryRestoreDisabledReason(panel())).toBe('That version is empty; restoring it would erase the current object.')

    act(() => result.current.selectObjectHistoryVersion(panelId, 'left', 'r3'))
    expect(api.objectGitVersion).not.toHaveBeenCalledWith('/vault', '/vault/note/note_hr.md', 'r3')
    await waitFor(() => expect(panel().restoreStatus).toBe('clean'))
    expect(result.current.objectHistoryRestoreDisabledReason(panel())).toBe('This commit deleted the file; it has no version to show or restore.')
    await act(async () => {
      await result.current.restoreObjectHistoryVersion(panelId, 'r3')
      await result.current.restoreObjectHistoryVersion(panelId, 'r2')
    })
    expect(api.restoreObjectGitVersion).not.toHaveBeenCalled()
    expect(api.confirmDestructive).not.toHaveBeenCalled()

    act(() => result.current.selectObjectHistoryVersion(panelId, 'left', 'r1'))
    await waitFor(() => expect(panel().versions.r1).toBe('Version one'))
    act(() => result.current.selectObjectHistoryVersion(panelId, 'left', 'r1'))
    // Cancel in the platform's dialog restores nothing (CW1).
    api.confirmDestructive.mockResolvedValueOnce({ confirmed: false })
    await act(async () => {
      await result.current.restoreObjectHistoryVersion(panelId, 'r1')
    })
    expect(api.restoreObjectGitVersion).not.toHaveBeenCalled()
    await act(async () => {
      await result.current.restoreObjectHistoryVersion(panelId, 'r1')
    })
    expect(api.confirmDestructive).toHaveBeenCalledWith(objectVersionRestoreConfirmation('Plan'))
    expect(api.restoreObjectGitVersion).toHaveBeenCalledWith('/vault', '/vault/note/note_hr.md', 'r1')
  })

  it('FR84/FR92: a file with unsaved changes says so and Restore after save saves first, then restores', async () => {
    const api = {
      objectGitHistory: vi.fn(async () => ({ ok: true as const, entries: [
        { revision: 'r2', shortRevision: 'r2', committedAt: '2026-06-02', subject: 'second' },
        { revision: 'r1', shortRevision: 'r1', committedAt: '2026-06-01', subject: 'first' },
      ], hasMore: false })),
      objectGitVersion: vi.fn(async () => ({ ok: true as const, content: 'Version one' })),
      objectGitRestoreStatus: vi.fn()
        .mockResolvedValueOnce({ ok: true as const, clean: false, dirtyPaths: ['note/note_d.md'] })
        .mockResolvedValue({ ok: true as const, clean: true, dirtyPaths: [] }),
      restoreObjectGitVersion: vi.fn(async () => ({ ok: true as const, content: 'restored' })),
      confirmDestructive: vi.fn(async () => ({ confirmed: true })),
    }
    Object.defineProperty(window, 'poutine', { configurable: true, value: api })
    const { result } = renderHook(() => useObjectHistory({ sessionVaultId: 'vault_test', vaultPath: '/vault', actionsRef: { current: undefined }, openObjectPanel: vi.fn() }))
    const panelId = 'object-history:note:note_d'
    const panel = () => result.current.objectHistoryPanelState(panelId)!
    await act(async () => {
      await result.current.openObjectHistoryPanel('note', 'note_d', 'Draft', '/vault/note/note_d.md')
    })
    await waitFor(() => expect(panel().restoreStatus).toBe('dirty'))
    expect(result.current.objectHistoryRestoreDisabledReason(panel())).toBe(historyRestorePathUnsavedReason)

    await act(async () => {
      await result.current.restoreObjectHistoryVersionAfterSave(panelId, panel().leftRevision)
    })
    expect(flushVaultForExport).toHaveBeenCalledWith('/vault', 'history-restore')
    expect(api.restoreObjectGitVersion).toHaveBeenCalledWith('/vault', '/vault/note/note_d.md', panel().leftRevision)
  })

  // A binary file's version shows its size and restores as its exact bytes (S4 follow-up).
  it('shows a binary version by its size and lets it be restored', async () => {
    const entries = [
      { revision: 'r2', shortRevision: 'r2', committedAt: '2026-06-02T00:00:00.000Z', subject: 'second', relativePath: 'attachment/photo.png' },
      { revision: 'r1', shortRevision: 'r1', committedAt: '2026-06-01T00:00:00.000Z', subject: 'first', relativePath: 'attachment/photo.png' },
    ]
    const api = {
      objectGitHistory: vi.fn(async () => ({ ok: true as const, entries, hasMore: false })),
      objectGitVersion: vi.fn(async () => ({ ok: true as const, binary: { byteCount: 2048 } })),
      objectGitRestoreStatus: vi.fn(async () => ({ ok: true as const, clean: true, dirtyPaths: [] })),
      restoreObjectGitVersion: vi.fn(async () => ({ ok: true as const, binary: { byteCount: 2048 } })),
      confirmDestructive: vi.fn(async () => ({ confirmed: true })),
      readFile: vi.fn(async () => 'current bytes'),
      readBinaryFile: vi.fn(async () => new Uint8Array([0x89, 0x50, 0x00])),
    }
    Object.defineProperty(window, 'poutine', { configurable: true, value: api })
    const { navActions, reload: reloadVaultFromDisk } = vaultActionSpies()
    const { result } = renderHook(() => useObjectHistory({ sessionVaultId: 'vault_test', vaultPath: '/vault', actionsRef: { current: navActions }, openObjectPanel: vi.fn() }))
    await act(async () => {
      await result.current.openFileHistoryPanel('attachment/photo.png')
    })
    const target = historyTargetForPath('attachment/photo.png')
    const panel = () => result.current.objectHistoryPanelState(objectHistoryPanelId(target.kind, target.id))!
    await waitFor(() => expect(panel().binaryVersions.r1).toBe(2048))
    // The current worktree side of a binary file is its size too, never its bytes as text.
    expect(panel().binaryVersions.WORKTREE).toBe(3)
    expect(panel().versions.WORKTREE).toBe(historyBinaryVersionSummary(3))
    expect(api.readFile).not.toHaveBeenCalled()
    expect(panel().leftRevision).toBe('r1')
    expect(panel().versions.r1).toBe(historyBinaryVersionSummary(2048))
    await waitFor(() => expect(panel().restoreStatus).toBe('clean'))
    expect(result.current.objectHistoryRestoreDisabledReason(panel())).toBe('')
    await act(async () => {
      await result.current.restoreObjectHistoryVersion(objectHistoryPanelId(target.kind, target.id), 'r1')
    })
    expect(api.restoreObjectGitVersion).toHaveBeenCalledWith('/vault', '/vault/attachment/photo.png', 'r1')
    expect(panel().binaryVersions.WORKTREE).toBe(2048)
    expect(reloadVaultFromDisk).toHaveBeenCalled()
  })
})
