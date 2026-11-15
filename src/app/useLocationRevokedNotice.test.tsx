import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HomeArrivalState } from '../platform/lanBackgroundSyncTypes'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { useLocationRevokedNotice } from './useLocationRevokedNotice'

const revoked: HomeArrivalState = { enabled: false, homeSet: false, authorization: 'denied', locationRevoked: true }
const on: HomeArrivalState = { enabled: true, homeSet: true, authorization: 'always', locationRevoked: false }

afterEach(() => {
  initPlatformApi(null as never)
  resetAppNoticesForTest()
})

describe('useLocationRevokedNotice (Z13)', () => {
  it('says so when Location was revoked while "Sync when I get home" was on, noticed at start and on every foreground', async () => {
    let state = on
    const homeArrivalState = vi.fn(async () => state)
    initPlatformApi(testPlatformApi({ homeArrivalState }))
    const notices = renderHook(() => { useLocationRevokedNotice(); return useAppNotices() })
    await waitFor(() => expect(homeArrivalState).toHaveBeenCalledTimes(1))
    expect(notices.result.current).toEqual([])

    state = revoked // turned off in Settings while Poutine was in the background
    act(() => { window.dispatchEvent(new Event('poutineAppForeground')) })
    await waitFor(() => expect(notices.result.current.map((notice) => notice.key)).toEqual(['permission:location']))
    expect(notices.result.current[0]).toMatchObject({ title: 'Location access is off', action: { kind: 'open-permission-settings', permission: 'location' } })

    state = on // turned on again and switched back on
    act(() => { window.dispatchEvent(new Event('poutineAppForeground')) })
    await waitFor(() => expect(notices.result.current).toEqual([]))
  })

  it('does nothing where the platform has no home-arrival support', () => {
    initPlatformApi(testPlatformApi({}))
    const notices = renderHook(() => { useLocationRevokedNotice(); return useAppNotices() })
    act(() => { window.dispatchEvent(new Event('poutineAppForeground')) })
    expect(notices.result.current).toEqual([])
  })

  it('says Always is needed when Location dropped below Always, and the denied words when it is off (S29b)', async () => {
    let state: HomeArrivalState = { enabled: false, homeSet: false, authorization: 'whenInUse', locationRevoked: true }
    initPlatformApi(testPlatformApi({ homeArrivalState: vi.fn(async () => state) }))
    const notices = renderHook(() => { useLocationRevokedNotice(); return useAppNotices() })
    await waitFor(() => expect(notices.result.current.map((notice) => notice.title)).toEqual(['Location must be set to Always']))
    expect(notices.result.current[0]?.message).toContain('“Always”')

    state = revoked
    act(() => { window.dispatchEvent(new Event('poutineAppForeground')) })
    await waitFor(() => expect(notices.result.current.map((notice) => notice.title)).toEqual(['Location access is off']))
  })
})
