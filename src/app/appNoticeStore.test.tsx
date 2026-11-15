import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appNoticeReshowAfterMs, cardReviewLogUnreadableNotice, linkedCheckboxLineRemovedNotice, permissionDeniedNotice, restoreRecoveredNotice, tabRestoreNotice, vaultReadErrorNotice } from '../domain/appNotices'
import { appSettingsBlockedNotice, appSettingsRecoveryNotice } from '../domain/appSettingsRecovery'
import { runtimeErrorAppNotice } from './useRuntimeErrorNotices'
import type { VaultCommitHealth } from '../domain/vaultCommitHealth'
import { NoticeCard } from '../components/NoticeCard'
import { commitHealthNoticeEvent } from '../platform/noticeChannel'
import { useMainNotices } from './useMainNotices'
import { useReclipNotices, appNoticeButtons, commitHealthVaultPaths, dismissAppNotice, publishPermissionDenied, reportPermissionDenial, resetAppNoticesForTest, resolvePermissionDenied, runAppNoticeAction, showVaultReadErrors, useAppNotices, useAppSettingsRecoveryNotices, useCloudDeletionQuestionNotices, useVaultCommitHealthNotices, setVaultConfigFileErrors, useVaultConfigFileErrors, resolveAppErrors, resolveAppErrorOperation, showAppError, publishAppNotice, useAppNoticeWorkspaceOwners } from './appNoticeStore'
import { queueAppSettingsPatch, writeAppSettingsPatch } from '../services/appSettingsPatch'
import { appErrorCodeEntry, appErrorDetailEntry } from '../services/vaultFileErrorMessage'
import { at } from '../test/at';

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  resetAppNoticesForTest()
})

function install(initial: VaultCommitHealth, healthOf: (root: string) => VaultCommitHealth = () => initial) {
  let listener: ((event: unknown) => void) | null = null
  const retryVaultCommits = vi.fn(async (): Promise<VaultCommitHealth> => ({ state: 'ok' }))
  Object.defineProperty(window, 'poutine', {
    configurable: true,
    value: {
      vaultCommitHealth: vi.fn(async (root: string) => healthOf(root)),
      retryVaultCommits,
      onNotice: (callback: (event: unknown) => void) => {
        listener = callback
        return () => { listener = null }
      },
    },
  })
  return { send: (root: string, health: VaultCommitHealth) => act(() => listener?.(commitHealthNoticeEvent(root, health))), retryVaultCommits }
}

describe("the \"History isn't being saved\" notice (SD3)", () => {
  it('shows the current failure, follows health events, and Retry clears it', async () => {
    const vault = install({ state: 'failed', reason: 'disk full' })
    const { result } = renderHook(() => {
      useMainNotices()
      useVaultCommitHealthNotices(['/vault'])
      return useAppNotices()
    })
    await waitFor(() => expect(result.current.map((notice) => notice.message)).toEqual(["History isn't being saved: disk full. Poutine stopped trying; your edits are saved in the files."]))
    vault.send('/vault', { state: 'ok' })
    expect(result.current).toEqual([])
    vault.send('/vault', { state: 'failed', reason: 'index.lock' })
    const action = result.current[0]?.action
    if (!action) throw new Error('expected a Retry action')
    act(() => runAppNoticeAction(action))
    await waitFor(() => expect(result.current).toEqual([]))
    expect(vault.retryVaultCommits).toHaveBeenCalledWith('/vault')
  })

  it('asks no commit health of a vault that is still booting, and asks once its mount is ready', async () => {
    install({ state: 'ok' })
    const healthOf = window.poutine?.vaultCommitHealth as unknown as ReturnType<typeof vi.fn>
    const booting = [{ path: '/vault', status: 'booting' as const }]
    expect(commitHealthVaultPaths(null, booting)).toEqual([])
    const { rerender } = renderHook(({ paths }: { paths: string[] }) => { useVaultCommitHealthNotices(paths) }, { initialProps: { paths: commitHealthVaultPaths(null, booting) } })
    await act(async () => { await Promise.resolve() })
    expect(healthOf).not.toHaveBeenCalled()
    rerender({ paths: commitHealthVaultPaths(null, [{ path: '/vault', status: 'ready' }]) })
    await waitFor(() => expect(healthOf).toHaveBeenCalledWith('/vault'))
  })

  it("learns a mounted vault's current failure when it joins, not only at its next event", async () => {
    install({ state: 'ok' }, (root) => (root === '/second' ? { state: 'failed', reason: 'disk full' } : { state: 'ok' }))
    expect(commitHealthVaultPaths('/vault', [{ path: '/vault', status: 'ready' }, { path: '/second', status: 'ready' }])).toEqual(['/vault', '/second'])
    const { result, rerender } = renderHook(({ paths }: { paths: string[] }) => {
      useMainNotices()
      useVaultCommitHealthNotices(paths)
      return useAppNotices()
    }, { initialProps: { paths: ['/vault'] } })
    await act(async () => { await Promise.resolve() })
    expect(result.current).toEqual([])
    rerender({ paths: ['/vault', '/second'] })
    await waitFor(() => expect(result.current.map((notice) => notice.key)).toEqual(['vault-commits:/second']))
    // Unmounted: its notice goes with it.
    rerender({ paths: ['/vault'] })
    expect(result.current).toEqual([])
  })

  it('keeps a dismissed notice hidden while its problem stays the same, and shows it again once the problem changes or the reshow time ends', async () => {
    vi.useFakeTimers()
    try {
      const vault = install({ state: 'ok' })
      const { result } = renderHook(() => {
        useMainNotices()
      useVaultCommitHealthNotices(['/vault'])
        return useAppNotices()
      })
      const failedMessage = "History isn't being saved: index.lock. Poutine stopped trying; your edits are saved in the files."
      vault.send('/vault', { state: 'retrying', attempt: 1, nextAt: 2_000, reason: 'index.lock' })
      act(() => dismissAppNotice('vault-commits:/vault'))
      expect(result.current).toEqual([])
      // The next attempt only moves the countdown: the same problem stays hidden.
      vault.send('/vault', { state: 'retrying', attempt: 2, nextAt: 6_000, reason: 'index.lock' })
      expect(result.current).toEqual([])
      // Poutine stopped trying: the problem changed, so the user hears it now, not in 5 minutes.
      vault.send('/vault', { state: 'failed', reason: 'index.lock' })
      expect(result.current.map((notice) => notice.message)).toEqual([failedMessage])
      act(() => dismissAppNotice('vault-commits:/vault'))
      vault.send('/vault', { state: 'failed', reason: 'index.lock' })
      expect(result.current).toEqual([])
      act(() => { vi.advanceTimersByTime(appNoticeReshowAfterMs) })
      expect(result.current.map((notice) => notice.message)).toEqual([failedMessage])
      // A changed reason shows again at once too, and its old reshow timer is gone.
      act(() => dismissAppNotice('vault-commits:/vault'))
      vault.send('/vault', { state: 'failed', reason: 'disk full' })
      expect(result.current.map((notice) => notice.message)).toEqual(["History isn't being saved: disk full. Poutine stopped trying; your edits are saved in the files."])
      act(() => dismissAppNotice('vault-commits:/vault'))
      vault.send('/vault', { state: 'ok' })
      act(() => { vi.advanceTimersByTime(appNoticeReshowAfterMs) })
      expect(result.current).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the "Tabs restored" notice (D-SJ3)', () => {
  it('goes for good when dismissed, since nothing is standing', () => {
    vi.useFakeTimers()
    try {
      const { result } = renderHook(() => useAppNotices())
      act(() => { publishAppNotice(tabRestoreNotice(['utility:settings'])) })
      expect(result.current.map((notice) => notice.message)).toEqual(['Reopened 1 tab from your last session.'])
      act(() => dismissAppNotice('tab-restore'))
      act(() => { vi.advanceTimersByTime(appNoticeReshowAfterMs) })
      expect(result.current).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('Undo closes the restored tabs through the registered close owner and resolves the notice', () => {
    const close = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(close, vi.fn(), vi.fn())
      return useAppNotices()
    })
    act(() => { publishAppNotice(tabRestoreNotice(['list:tasks', 'utility:settings'])) })
    const action = result.current[0]?.action
    expect(action).toBeDefined()

    act(() => { if (action) runAppNoticeAction(action) })

    expect(close).toHaveBeenCalledWith(['list:tasks', 'utility:settings'])
    expect(result.current).toEqual([])
  })
})

describe('"Delete task too" on a removed linked line', () => {
  it('delete-linked-tasks passes one set, so a parent isn\'t blocked by its own subtasks', () => {
    const undoTaskCreate = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), vi.fn(), vi.fn(), undoTaskCreate)
      return useAppNotices()
    })
    act(() => { publishAppNotice(linkedCheckboxLineRemovedNotice(['task_parent', 'task_child'])) })
    const action = result.current[0]?.action
    expect(action).toMatchObject({ kind: 'delete-linked-tasks' })
    act(() => { if (action) runAppNoticeAction(action) })
    expect(undoTaskCreate).toHaveBeenCalledTimes(1)
    expect(undoTaskCreate).toHaveBeenCalledWith(['task_parent', 'task_child'])
  })
})

describe('Show Raw File (LR7)', () => {
  it('opens the file through the registered raw file owner and keeps the notice until its producer resolves it', () => {
    const openRawFile = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), openRawFile, vi.fn())
      return useAppNotices()
    })
    act(() => { publishAppNotice(cardReviewLogUnreadableNotice('/vault/cards/card_r1.toml')) })
    const action = result.current[0]?.action
    expect(action).toMatchObject({ kind: 'show-raw-file', label: 'Show Raw File' })

    act(() => { if (action) runAppNoticeAction(action) })

    expect(openRawFile).toHaveBeenCalledWith('Raw card_r1.toml', '/vault/cards/card_r1.toml')
    expect(result.current).toHaveLength(1)
  })
})

describe('app errors on the notify owner (UI-4, X6)', () => {
  it('shows each app error as its own notice: a later one does not replace it, and its path resolving takes a closed one too', () => {
    const { result } = renderHook(() => useAppNotices())
    act(() => {
      showAppError(appErrorDetailEntry('note/a.md', 'disk full'))
      showAppError(appErrorDetailEntry('note/ab.md', 'missing'))
      showAppError(appErrorDetailEntry('note/a.md', 'read-only'))
    })
    expect(result.current.map((notice) => notice.message)).toEqual(['note/a.md\ndisk full', 'note/ab.md\nmissing', 'note/a.md\nread-only'])

    act(() => dismissAppNotice(at(result.current, 0).key))
    act(() => resolveAppErrors('note/a.md'))
    expect(result.current.map((notice) => notice.message)).toEqual(['note/ab.md\nmissing'])
    act(() => showAppError(appErrorDetailEntry('note/a.md', 'disk full')))
    expect(result.current.map((notice) => notice.message)).toEqual(['note/ab.md\nmissing', 'note/a.md\ndisk full'])
  })

  it('resolves the notice a superseding operation last showed at a path when that operation succeeds', () => {
    const { result } = renderHook(() => useAppNotices())
    act(() => {
      showAppError(appErrorDetailEntry('note/a.md', 'disk full'), { supersedes: 'save' })
      showAppError(appErrorDetailEntry('note/a.md', 'merge failed'))
    })
    act(() => resolveAppErrorOperation('note/a.md', 'save'))
    expect(result.current.map((notice) => notice.message)).toEqual(['note/a.md\nmerge failed'])
    act(() => resolveAppErrorOperation('note/a.md', 'save'))
    expect(result.current).toHaveLength(1)
  })

  it('lets an error that supersedes its operation replace that operation\'s earlier notice at the path, a closed one included, while independent ones stack', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useAppNotices())
    act(() => {
      showAppError(appErrorDetailEntry('Speech recognition', 'Microphone busy.'), { supersedes: 'transcription' })
      showAppError(appErrorDetailEntry('note/a.md', 'disk full'), { supersedes: 'save' })
      showAppError(appErrorDetailEntry('note/a.md', 'merge failed'))
      showAppError(appErrorCodeEntry('low-confidence-transcript', 'Speech recognition'), { supersedes: 'transcription' })
    })
    expect(result.current.map((notice) => notice.message)).toEqual(['note/a.md\ndisk full', 'note/a.md\nmerge failed', 'Speech recognition\nIgnored low-confidence transcript.'])

    // The same text keeps its notice and its dismissal; a changed one ends the closed earlier one.
    act(() => dismissAppNotice(at(result.current, 2).key))
    act(() => showAppError(appErrorCodeEntry('low-confidence-transcript', 'Speech recognition'), { supersedes: 'transcription' }))
    expect(result.current.map((notice) => notice.message)).toEqual(['note/a.md\ndisk full', 'note/a.md\nmerge failed'])
    act(() => {
      showAppError(appErrorDetailEntry('Speech recognition', 'Speech recognition stopped.'), { supersedes: 'transcription' })
      showAppError(appErrorDetailEntry('note/a.md', 'delete denied'), { supersedes: 'delete' })
      showAppError(appErrorDetailEntry('note/a.md', 'read-only'), { supersedes: 'save' })
      showAppError(appErrorDetailEntry('note/b.md', 'read-only'), { supersedes: 'save' })
    })
    expect(result.current.map((notice) => notice.message)).toEqual(['note/a.md\nmerge failed', 'Speech recognition\nSpeech recognition stopped.', 'note/a.md\ndelete denied', 'note/a.md\nread-only', 'note/b.md\nread-only'])
    act(() => { vi.advanceTimersByTime(appNoticeReshowAfterMs) })
    expect(result.current.map((notice) => notice.message)).not.toContain('Speech recognition\nIgnored low-confidence transcript.')
    vi.useRealTimers()
  })

  it('shows a config-file load error as a notice and as Settings\' list, keeps a dismissal while the error stays, and resolves one that leaves the list', () => {
    const errors = [appErrorDetailEntry('note/a.md', 'disk full'), appErrorDetailEntry('note/b.md', 'missing')]
    const { result } = renderHook(() => ({ notices: useAppNotices(), listed: useVaultConfigFileErrors() }))
    act(() => setVaultConfigFileErrors(errors))

    expect(result.current.notices.map((notice) => notice.message)).toEqual(['note/a.md\ndisk full', 'note/b.md\nmissing'])
    expect(result.current.listed).toEqual([{ path: 'note/a.md', message: 'disk full' }, { path: 'note/b.md', message: 'missing' }])
    expect(result.current.notices.every((notice) => notice.ref && notice.title === 'Error')).toBe(true)
    const keptRef = result.current.notices[1]?.ref

    act(() => dismissAppNotice(at(result.current.notices, 0).key))
    expect(result.current.notices.map((notice) => notice.message)).toEqual(['note/b.md\nmissing'])

    act(() => setVaultConfigFileErrors([...errors]))
    expect(result.current.notices.map((notice) => notice.message)).toEqual(['note/b.md\nmissing'])
    expect(result.current.notices[0]?.ref).toBe(keptRef)

    act(() => setVaultConfigFileErrors([appErrorDetailEntry('note/b.md', 'missing')]))
    expect(result.current.notices.map((notice) => notice.message)).toEqual(['note/b.md\nmissing'])
    act(() => setVaultConfigFileErrors([]))
    expect(result.current.notices).toEqual([])
    expect(result.current.listed).toEqual([])
  })

  it('an error from a code entry shows the code\'s words, and resolveAppErrors at its path clears it (the key is the path and the text)', () => {
    const { result } = renderHook(() => useAppNotices())
    act(() => showAppError(appErrorCodeEntry('card-review-save-failed', 'card/c.md'), { supersedes: 'save' }))
    expect(result.current.map((notice) => notice.message)).toEqual(['card/c.md\nUnable to save review.'])
    act(() => resolveAppErrors('card/c.md'))
    expect(result.current).toEqual([])
  })
})

describe('live vault read errors (SE4, D-SE3)', () => {
  it('shows each unreadable file as its own notice, keeps it while it stays broken, and resolves it once a read succeeds', () => {
    const revealVaultFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { revealVaultFile } })
    const openRawFile = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), openRawFile, vi.fn())
      return useAppNotices()
    })

    act(() => showVaultReadErrors('/vault/', null, [{ path: 'task/task_a.toml', message: "Error invoking remote method 'vault:readFile': Error: EACCES: permission denied" }]))
    act(() => showVaultReadErrors('/vault', ['task/task_b.toml'], [{ path: 'task/task_b.toml', message: 'Invalid TOML document' }]))
    expect(result.current.map((notice) => notice.title)).toEqual(["Couldn't read task_a.toml", "Couldn't read task_b.toml"])
    expect(result.current[0]?.message).toBe("Poutine couldn't read task/task_a.toml, so it shows what it read last. Poutine doesn't have permission to use the file or folder. This goes away once the file is fixed.")
    expect(result.current[1]?.noticeClass).toBe('vault-file')

    // Open Raw File shows the text in the in-app raw panel (every platform); Show File reveals it in the Finder.
    expect(result.current[1]?.action).toMatchObject({ label: 'Open Raw File' })
    expect(result.current[1]?.secondaryAction).toMatchObject({ label: 'Show File' })
    act(() => { if (result.current[1]?.action) runAppNoticeAction(result.current[1].action) })
    expect(openRawFile).toHaveBeenCalledWith('Raw task_b.toml', '/vault/task/task_b.toml')
    act(() => { if (result.current[1]?.secondaryAction) runAppNoticeAction(result.current[1].secondaryAction) })
    expect(revealVaultFile).toHaveBeenCalledWith('/vault', 'task/task_b.toml')

    // A read of b that succeeds resolves b only; a full read (boot) without a's error resolves a.
    act(() => showVaultReadErrors('/vault', ['task/task_b.toml'], []))
    expect(result.current.map((notice) => notice.title)).toEqual(["Couldn't read task_a.toml"])
    act(() => showVaultReadErrors('/other', null, []))
    expect(result.current).toHaveLength(1)
    act(() => showVaultReadErrors('/vault', null, []))
    expect(result.current).toEqual([])
  })
})

describe('live vault read errors without a Finder (iOS)', () => {
  it('offers Open Raw File alone: Show File has no platform call to run there', () => {
    Object.defineProperty(window, 'poutine', { configurable: true, value: {} })
    const { result } = renderHook(() => useAppNotices())
    act(() => showVaultReadErrors('/vault', null, [{ path: 'task/task_a.toml', message: 'Invalid TOML document' }]))
    expect(result.current[0]?.action).toMatchObject({ kind: 'show-raw-file', label: 'Open Raw File' })
    expect(result.current[0]?.secondaryAction).toBeUndefined()
  })
})

describe('settings recovery notices (ST3)', () => {
  it('shows a damaged settings file once, and a refused write as "can\'t be saved"', async () => {
    const writeAppSettings = vi.fn(async (): Promise<{ ok: true }> => { throw new Error('The app settings file is unreadable and could not be kept aside; it is not written this session.') })
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        appSettingsRecovery: vi.fn(async () => ({ state: 'started_empty', file: 'settings.json', keptAs: 'settings.json.unreadable-x' })),
        writeAppSettings,
      },
    })
    const { result } = renderHook(() => {
      useAppSettingsRecoveryNotices()
      return useAppNotices()
    })
    await waitFor(() => expect(result.current.map((notice) => notice.title)).toEqual(['Settings were reset']))
    expect(result.current[0]?.message).toBe("Settings were reset to their defaults because settings.json was damaged. The damaged copy is kept as settings.json.unreadable-x in Poutine's settings folder.")
    expect(result.current[0]?.ref).toMatch(/-/u)
    act(() => queueAppSettingsPatch({ theme: 'dark' }))
    await waitFor(() => expect(result.current.map((notice) => notice.title)).toEqual(["Settings can't be saved this session"]))
    await expect(writeAppSettingsPatch({ theme: 'light' })).rejects.toThrow(/not written this session/u)
  })
})

describe('one-time notices stay closed; standing problems come back', () => {
  // A notice about something that happened once (a settings repair at launch, a restore finished
  // when a vault opened, an error) came back 5 minutes after it was closed, as if still a problem.
  it('marks each one-time notice oneOff and leaves each standing problem without it', () => {
    const oneTime = [
      appSettingsRecoveryNotice({ state: 'replaced_unformatted', file: 'settings.json', keptAs: 'settings.json.no-format-x' }),
      appSettingsRecoveryNotice({ state: 'started_empty', file: 'settings.json', keptAs: 'settings.json.unreadable-x' }),
      appSettingsRecoveryNotice({ state: 'recovered_from_previous', file: 'settings.json', keptAs: 'settings.json.unreadable-x' }),
      restoreRecoveredNotice('/vault', { folder: '.poutine/restore-leftovers/x', count: 2 }),
      runtimeErrorAppNotice({ event: 'window_error', message: 'boom', ref: 'ab12-1' }),
    ]
    for (const notice of oneTime) expect({ title: notice?.title, oneOff: notice?.oneOff }).toEqual({ title: notice?.title, oneOff: true })
    const standing = [
      appSettingsBlockedNotice('The file could not be kept aside.'),
      vaultReadErrorNotice('/vault', 'task/a.toml', 'Invalid TOML'),
      permissionDeniedNotice('camera', 'mac'),
      cardReviewLogUnreadableNotice('/vault/card/c.toml'),
    ]
    for (const notice of standing) expect({ title: notice.title, oneOff: notice.oneOff }).toEqual({ title: notice.title, oneOff: undefined })
  })

  it('never shows a closed "Settings were reset" again', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { appSettingsRecovery: vi.fn(async () => ({ state: 'replaced_unformatted', file: 'settings.json', keptAs: 'settings.json.no-format-x' })) },
    })
    const { result } = renderHook(() => {
      useAppSettingsRecoveryNotices()
      return useAppNotices()
    })
    await waitFor(() => expect(result.current.map((notice) => notice.title)).toEqual(['Settings were reset']))
    vi.useFakeTimers()
    try {
      act(() => dismissAppNotice(at(result.current, 0).key))
      act(() => { vi.advanceTimersByTime(appNoticeReshowAfterMs * 3) })
      expect(result.current).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('permission denied notices (Z13)', () => {
  it('shows one notice per denied kind with Open Settings, and a grant clears it', () => {
    const openPermissionSettings = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { openPermissionSettings } })
    const { result } = renderHook(() => useAppNotices())
    act(() => { expect(reportPermissionDenial(Object.assign(new Error('denied'), { code: 'permission-camera' }))).toBe(true) })
    act(() => { expect(reportPermissionDenial(new Error('The camera stopped.'))).toBe(false) })
    act(() => publishPermissionDenied('camera'))
    expect(result.current.map((notice) => notice.key)).toEqual(['permission:camera'])
    expect(result.current[0]).toMatchObject({ noticeClass: 'permission', title: 'Camera access is off', message: expect.stringMatching(/System Settings › Privacy & Security › Camera\.$/) })
    const action = result.current[0]?.action
    if (!action) throw new Error('expected Open Settings')
    act(() => runAppNoticeAction(action))
    expect(openPermissionSettings).toHaveBeenCalledWith('camera')
    act(() => resolvePermissionDenied('microphone', 'camera'))
    expect(result.current).toEqual([])
  })
})

describe('the cloud-deletion question on iOS (SD2)', () => {
  const question = {
    id: 'q-1',
    root: '/vault',
    message: '2 files are missing from this vault in iCloud Drive.',
    detail: "iCloud Drive or another device may have removed them. Save the deletion only if you removed them yourself; until then the vault's history keeps them.\n\ntask/task_a.toml\ntask/task_b.toml",
    keepLabel: 'Keep in History',
    saveLabel: 'Save as Deleted',
  }

  function QuestionTray() {
    useCloudDeletionQuestionNotices()
    return (
      <>
        {useAppNotices().map((notice) => (
          <NoticeCard key={notice.key} title={notice.title} heading={notice.title} message={notice.message} onDismiss={() => dismissAppNotice(notice.key)} {...appNoticeButtons(notice)} />
        ))}
      </>
    )
  }

  it.each([['Keep in History', false], ['Save as Deleted', true]] as const)('asks with both answers as named buttons; %s answers %s and resolves the notice', async (label, save) => {
    let ask: ((asked: typeof question) => void) | null = null
    const answerCloudDeletionQuestion = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        answerCloudDeletionQuestion,
        onCloudDeletionQuestion: (callback: (asked: typeof question) => void) => {
          ask = callback
          return () => { ask = null }
        },
      },
    })
    render(<QuestionTray />)
    act(() => ask?.(question))

    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('Missing files')).toBeInTheDocument()
    expect(alert.textContent).toContain("2 files are missing from this vault in iCloud Drive. iCloud Drive or another device may have removed them.")
    expect(within(alert).getAllByRole('button').map((button) => button.textContent || button.getAttribute('aria-label'))).toEqual(['Keep in History', 'Save as Deleted', 'Dismiss error'])
    fireEvent.click(within(alert).getByRole('button', { name: label }))

    expect(answerCloudDeletionQuestion).toHaveBeenCalledWith('q-1', save)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('closing the notice answers nothing, and the question asked again on the next commit shows again (L876)', async () => {
    let ask: ((asked: typeof question) => void) | null = null
    const answerCloudDeletionQuestion = vi.fn(async () => ({ ok: true }))
    const dismissCloudDeletionQuestion = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        answerCloudDeletionQuestion,
        dismissCloudDeletionQuestion,
        onCloudDeletionQuestion: (callback: (asked: typeof question) => void) => {
          ask = callback
          return () => { ask = null }
        },
      },
    })
    render(<QuestionTray />)
    act(() => ask?.(question))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss error' }))

    expect(dismissCloudDeletionQuestion).toHaveBeenCalledWith('q-1')
    expect(answerCloudDeletionQuestion).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    // The native side is no longer asking: the next commit's question is a new one under a new id.
    act(() => ask?.({ ...question, id: 'q-2' }))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Keep in History' }))
    expect(answerCloudDeletionQuestion).toHaveBeenCalledWith('q-2', false)
  })
})

describe('useReclipNotices', () => {
  it('an extension re-clip event publishes "Already clipped" with Open on the note', () => {
    let tell: ((event: { noteId: string }) => void) | null = null
    Object.defineProperty(window, 'poutine', { configurable: true, value: { onBrowserReclipped: (callback: typeof tell) => { tell = callback; return () => { tell = null } } } })
    const { result } = renderHook(() => { useReclipNotices(); return useAppNotices() })
    act(() => tell?.({ noteId: 'note_9' }))
    expect(result.current.map((notice) => [notice.title, notice.action])).toEqual([['Already clipped', { kind: 'open-object', objectId: 'note_9', label: 'Open' }]])
  })
})
