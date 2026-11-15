import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { appNoticeTimesOut, deletedObjectUndoNotice, noticeTimeoutSecondsFrom, permissionDeniedNotice, tabRestoreNotice, taskCreatedNotice } from '../domain/appNotices'
import { TableSettingsSection } from '../components/TableSettingsSection'
import { resetNoticeTimeoutStoreForTests } from '../services/noticeTimeoutStore'
import { installSettingsPlatform } from '../test/settingsPlatform'
import { useNoticeTimeoutSeconds } from './useNoticeTimeout'

afterEach(() => {
  resetNoticeTimeoutStoreForTests()
})

describe('appNoticeTimesOut', () => {
  it('times out the one-off info notices (Undo, Created, Tabs restored), never an error', () => {
    expect(appNoticeTimesOut(deletedObjectUndoNotice('x'))).toBe(true)
    expect(appNoticeTimesOut(tabRestoreNotice(['a']))).toBe(true)
    expect(appNoticeTimesOut(taskCreatedNotice({ id: 't', name: 'T' }))).toBe(true)
    expect(appNoticeTimesOut(permissionDeniedNotice('microphone', 'mac'))).toBe(false)
    expect(appNoticeTimesOut({ noticeClass: 'info' })).toBe(false)
  })

  it('reads the timeout setting as one of the Gmail choices, 5 seconds otherwise', () => {
    expect(noticeTimeoutSecondsFrom({ noticeTimeoutSeconds: 20 })).toBe(20)
    expect(noticeTimeoutSecondsFrom({ noticeTimeoutSeconds: 7 })).toBe(5)
    expect(noticeTimeoutSecondsFrom({})).toBe(5)
    expect(noticeTimeoutSecondsFrom(null)).toBe(5)
  })
})

describe('useNoticeTimeoutSeconds (notice timeout store)', () => {
  it('reads the setting, and follows another window changing it', async () => {
    const { broadcast } = installSettingsPlatform({ noticeTimeoutSeconds: 10 })
    const { result } = renderHook(() => useNoticeTimeoutSeconds())
    await waitFor(() => expect(result.current).toBe(10))
    act(() => broadcast({ keys: ['noticeTimeoutSeconds'], values: { noticeTimeoutSeconds: 30 } }))
    expect(result.current).toBe(30)
  })

  it('the Settings choice takes effect at once and is saved', async () => {
    const user = userEvent.setup()
    const { api } = installSettingsPlatform()
    render(<TableSettingsSection id="undoNotices" />)
    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    expect(screen.getByRole('radio', { name: '5 seconds' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: '20 seconds' }))
    expect(screen.getByRole('radio', { name: '20 seconds' })).toBeChecked()
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith({ noticeTimeoutSeconds: 20 }))
  })
})
