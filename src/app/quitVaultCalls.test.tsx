import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PoutineIndex } from '../services/sqliteIndex'
import type { LocalObjectMergeHints } from '../services/localObjectMergeHints'
import { createAppVaultWriteCoordinator } from './appVaultWriteCoordinator'
import { resetAppNoticesForTest, useVaultCommitHealthNotices } from './appNoticeStore'
import { lockInputForQuit } from './quitInputLock'
import { windowIsQuitting } from './windowQuitState'

// This file locks the window for quit once and never releases it (like the app), so it holds only quit tests.
afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  resetAppNoticesForTest()
})

describe('a quitting window makes no window-scoped vault call (L1996, STORE-4)', () => {
  it('asks for a vault flush and a commit health before the quit, and neither after the window unmounted its vault', async () => {
    const flushVaultGitCommits = vi.fn(async () => ({ ok: true as const }))
    const vaultCommitHealth = vi.fn(async () => ({ state: 'ok' as const }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { flushVaultGitCommits, vaultCommitHealth } })
    const index = { exportBytes: () => new Uint8Array() } as unknown as PoutineIndex
    const hints: LocalObjectMergeHints = { writes: new Map(), deletes: new Map() }
    const deps = {
      vaultPath: '/vault',
      workspaceIndexRef: { current: index },
      setWorkspaceIndex: vi.fn(),
      setWorkspaceObjects: vi.fn(),
      setPersistedObjectIds: vi.fn(),
      localObjectMergeHintsRef: { current: hints },
    }
    const coordinator = createAppVaultWriteCoordinator(deps)

    // Not quitting: the same calls are made, so the silence below is the quit state and not a broken path.
    expect(windowIsQuitting()).toBe(false)
    await coordinator.flush()
    const { rerender } = renderHook(({ paths }: { paths: string[] }) => useVaultCommitHealthNotices(paths), { initialProps: { paths: ['/vault'] } })
    await act(async () => { await Promise.resolve() })
    expect(flushVaultGitCommits).toHaveBeenCalledTimes(1)
    expect(vaultCommitHealth).toHaveBeenCalledTimes(1)

    lockInputForQuit()
    expect(windowIsQuitting()).toBe(true)
    await coordinator.flush()
    rerender({ paths: ['/vault', '/second'] })
    rerender({ paths: [] })
    await act(async () => { await Promise.resolve() })
    // Main's quit commits every vault once through the vault owner (workspace-git-flush).
    expect(flushVaultGitCommits).toHaveBeenCalledTimes(1)
    expect(vaultCommitHealth).toHaveBeenCalledTimes(1)
  })

  it('a write queued just before the quit is still persisted by the quit flush, which then asks for no git flush', async () => {
    const flushVaultGitCommits = vi.fn(async () => ({ ok: true as const }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { flushVaultGitCommits } })
    const index = { exportBytes: () => new Uint8Array() } as unknown as PoutineIndex
    const hints: LocalObjectMergeHints = { writes: new Map(), deletes: new Map() }
    const deps = {
      vaultPath: '/vault',
      workspaceIndexRef: { current: index },
      setWorkspaceIndex: vi.fn(),
      setWorkspaceObjects: vi.fn(),
      setPersistedObjectIds: vi.fn(),
      localObjectMergeHintsRef: { current: hints },
    }
    const coordinator = createAppVaultWriteCoordinator(deps)
    lockInputForQuit()
    expect(windowIsQuitting()).toBe(true)
    let persisted = false
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    void coordinator.runJob('/vault', async () => {
      await gate
      persisted = true
    })
    let flushDone = false
    const flushing = coordinator.flush().then(() => { flushDone = true })
    for (let step = 0; step < 20; step++) await Promise.resolve()
    // The write is still pending, so the flush must still be waiting for it.
    expect(persisted).toBe(false)
    expect(flushDone).toBe(false)
    release()
    await flushing
    // The coordinator's own chain still settles every queued write (vaultWriteCoordinator.ts flush); only the git IPC is skipped.
    expect(persisted).toBe(true)
    expect(flushVaultGitCommits).not.toHaveBeenCalled()
  })
})
