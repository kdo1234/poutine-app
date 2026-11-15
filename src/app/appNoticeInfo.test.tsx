import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletedObjectUndoNotice, routineRunFailedNotice, tabRestoreNotice, taskCreatedNotice, trayErrorCount } from '../domain/appNotices'
import { copyObjectLink } from './appShellMiscHelpers'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { logUiPromiseFailure, publishAppNotice, reportUiPromiseFailure, resetAppNoticesForTest, runAppNoticeAction, useAppNoticeWorkspaceOwners, useAppNotices } from './appNoticeStore'

vi.mock(import('../services/runtimeDiagnostics'), async (importOriginal) => ({ ...(await importOriginal()), recordRuntimeDiagnostic: vi.fn() }))

beforeEach(() => vi.mocked(recordRuntimeDiagnostic).mockClear())
afterEach(() => resetAppNoticesForTest())

describe('an informational notice is not an error (S29)', () => {
  it('gets no Ref and logs no user_error, where an error notice gets both', () => {
    const info = publishAppNotice(tabRestoreNotice(['list:tasks']))
    expect(info.ref).toBe('')
    expect(recordRuntimeDiagnostic).not.toHaveBeenCalled()

    const error = publishAppNotice(routineRunFailedNotice('/vault', { routineId: 's', routineName: 'Briefing' }))
    expect(error.ref).toBeTruthy()
    expect(recordRuntimeDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ event: 'user_error' }))
  })

  it('is left out of the count "Close all errors" shows', () => {
    const info = { ...tabRestoreNotice(['a']), ref: '' }
    const error = { ...routineRunFailedNotice('/vault', { routineId: 's', routineName: 'B' }), ref: 'ref-1' }
    expect(trayErrorCount([info, error], 1)).toBe(2)
    expect(trayErrorCount([info], 0)).toBe(0)
  })
})

describe('a UI promise the user was waiting on (SE1)', () => {
  it('shows the generic notice and keeps the cause for Copy details', () => {
    const notice = reportUiPromiseFailure(new Error('disk full at /vault/secret'))
    expect(notice.title).toBe('Something went wrong')
    expect(notice.message).not.toContain('disk full')
    expect(notice.message).not.toContain('/vault')
    expect(notice.details).toContain('disk full')
    expect(notice.ref).toBeTruthy()
    expect(recordRuntimeDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ event: 'ui.promise_failed' }))
  })

  it('logs a best-effort failure and does not publish a notice', () => {
    logUiPromiseFailure(new Error('nav bar'))
    const { result } = renderHook(() => useAppNotices())
    expect(result.current).toEqual([])
    expect(recordRuntimeDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ event: 'ui.promise_best_effort' }))
  })
})

describe('copy link tells the user (L3)', () => {
  it('copies the poutine link and publishes Link copied', async () => {
    const writeText = vi.fn(async () => undefined)
    const clipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      await act(async () => { await copyObjectLink('task_abc', 'vault_abc') })
      expect(writeText).toHaveBeenCalledWith('poutine://object/task_abc?vault=vault_abc')
      const { result } = renderHook(() => useAppNotices())
      expect(result.current.map((notice) => notice.title)).toContain('Link copied')
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
    }
  })

  it('does not say the link was copied when the clipboard cannot be written', async () => {
    const clipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {} })
    try {
      await act(async () => { await copyObjectLink('task_abc', 'vault_abc') })
      const { result } = renderHook(() => useAppNotices())
      expect(result.current).toEqual([])
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
    }
  })
})

describe('the Open Report action (S29)', () => {
  it('opens the object through the registered owner, and a failed routine offers it only where reports open', () => {
    const openObject = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), vi.fn(), openObject)
      return useAppNotices()
    })
    const run = { routineId: 's', routineName: 'Briefing', reportId: 'report_a' }
    expect(routineRunFailedNotice('/vault', run, false).action).toBeUndefined()
    expect(routineRunFailedNotice('/vault', { ...run, reportId: undefined }, true).action).toBeUndefined()

    act(() => { publishAppNotice(routineRunFailedNotice('/vault', run, true)) })
    const action = result.current[0]?.action
    expect(action).toEqual({ kind: 'open-object', objectId: 'report_a', label: 'Open Report' })
    act(() => { if (action) runAppNoticeAction(action) })
    expect(openObject).toHaveBeenCalledWith('report_a')
  })
})

describe('Created · Open · Undo', () => {
  it('opens the task and undoes it through the optional owner, without a confirm', () => {
    const openObject = vi.fn()
    const undoTaskCreate = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), vi.fn(), openObject, undoTaskCreate)
      return useAppNotices()
    })
    act(() => { publishAppNotice(taskCreatedNotice({ id: 'task_new', name: 'Call Maya' })) })
    const notice = result.current[0]
    expect(notice).toMatchObject({ title: 'Created', message: 'Call Maya', noticeClass: 'info', ref: '' })
    expect(notice?.action).toEqual({ kind: 'open-object', objectId: 'task_new', label: 'Open' })
    expect(notice?.secondaryAction).toEqual({ kind: 'undo-task-create', taskId: 'task_new', label: 'Undo' })

    act(() => { if (notice?.action) runAppNoticeAction(notice.action) })
    expect(openObject).toHaveBeenCalledWith('task_new')

    act(() => { if (notice?.secondaryAction) runAppNoticeAction(notice.secondaryAction) })
    expect(undoTaskCreate).toHaveBeenCalledWith(['task_new'])
    expect(result.current.some((item) => item.key === 'task-created:task_new')).toBe(false)
  })
})

describe('Deleted · Undo (FR13)', () => {
  it('names the object by title and undoes the delete through the owner', () => {
    const undoObjectDelete = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), vi.fn(), vi.fn(), undefined, undoObjectDelete)
      return useAppNotices()
    })
    const notice = deletedObjectUndoNotice('Project One')
    expect(notice.message).toBe('"Project One" was deleted.')
    expect(notice.message).not.toMatch(/project_/u)
    act(() => { publishAppNotice(notice) })
    expect(result.current[0]).toMatchObject({ title: 'Deleted', noticeClass: 'info', ref: '' })
    act(() => {
      const action = result.current[0]?.action
      if (action) runAppNoticeAction(action)
    })
    expect(undoObjectDelete).toHaveBeenCalledTimes(1)
  })
})
