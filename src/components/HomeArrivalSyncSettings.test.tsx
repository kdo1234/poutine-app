import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HomeArrivalState } from '../platform/lanBackgroundSyncTypes'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { HomeArrivalSyncSettings } from './HomeArrivalSyncSettings'
import { resetAppNoticesForTest, useAppNotices } from '../app/appNoticeStore'
import * as logger from '../services/logger'
import { testPlatformApi } from '../test/testPlatformApi'

const off: HomeArrivalState = { enabled: false, homeSet: false, authorization: 'notDetermined', locationRevoked: false }

function installPlatform(initial: HomeArrivalState, enableResult: HomeArrivalState) {
  const api: PlatformApi = testPlatformApi({
    homeArrivalState: vi.fn(async () => initial),
    setHomeArrivalEnabled: vi.fn(async (enabled: boolean) => (enabled ? enableResult : off)),
    setHomeToCurrentLocation: vi.fn(async () => ({ ...enableResult, homeSet: true })),
  })
  initPlatformApi(api)
  return api
}

afterEach(() => {
  initPlatformApi(null as never)
  resetAppNoticesForTest()
})

describe('HomeArrivalSyncSettings (L2)', () => {
  it('renders nothing where the platform has no home-arrival support', () => {
    initPlatformApi({} as PlatformApi)
    const { container } = render(<HomeArrivalSyncSettings />)
    expect(container).toBeEmptyDOMElement()
  })

  it('asks for location only when turned on, then offers to set home', async () => {
    const api = installPlatform(off, { enabled: true, homeSet: false, authorization: 'always', locationRevoked: false })
    render(<HomeArrivalSyncSettings />)
    const toggle = await screen.findByRole('checkbox', { name: /Sync when I get home/ })
    expect(api.setHomeArrivalEnabled).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Set home to my current location' })).toBeNull()
    fireEvent.click(toggle)
    await waitFor(() => expect(api.setHomeArrivalEnabled).toHaveBeenCalledWith(true))
    fireEvent.click(await screen.findByRole('button', { name: 'Set home to my current location' }))
    await waitFor(() => expect(api.setHomeToCurrentLocation).toHaveBeenCalled())
    expect(await screen.findByText('Home is set to where you are now.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set home to my current location' })).toHaveTextContent('Update home to here')
  })

  it('shows a denied permission as the Location notice with Open Settings and stays off (Z13)', async () => {
    installPlatform(off, { enabled: false, homeSet: false, authorization: 'denied', locationRevoked: false })
    const notices = renderHook(() => useAppNotices())
    render(<HomeArrivalSyncSettings />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Sync when I get home/ }))
    await waitFor(() => expect(notices.result.current.find((notice) => notice.key === 'permission:location')).toMatchObject({
      title: 'Location access is off',
      action: { kind: 'open-permission-settings', permission: 'location', label: 'Open Settings' },
    }))
    expect(screen.getByRole('checkbox', { name: /Sync when I get home/ })).not.toBeChecked()
  })

  it('turning it off forgets home', async () => {
    const api = installPlatform({ enabled: true, homeSet: true, authorization: 'always', locationRevoked: false }, { enabled: true, homeSet: true, authorization: 'always', locationRevoked: false })
    render(<HomeArrivalSyncSettings />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Sync when I get home/ }))
    await waitFor(() => expect(api.setHomeArrivalEnabled).toHaveBeenCalledWith(false))
    expect(await screen.findByRole('checkbox', { name: /Sync when I get home/ })).not.toBeChecked()
  })

  it('shows Location revoked in Settings as off, with the reason (Z13)', async () => {
    installPlatform({ enabled: false, homeSet: false, authorization: 'denied', locationRevoked: true }, off)
    render(<HomeArrivalSyncSettings />)
    expect(await screen.findByText(/Location was turned off for Poutine in Settings, so this is off/)).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Sync when I get home/ })).not.toBeChecked()
  })

  it('shows Location revoked while the page is open once the app returns to the foreground', async () => {
    const on: HomeArrivalState = { enabled: true, homeSet: true, authorization: 'always', locationRevoked: false }
    const api = installPlatform(on, on)
    render(<HomeArrivalSyncSettings />)
    expect(await screen.findByRole('checkbox', { name: /Sync when I get home/ })).toBeChecked()
    vi.mocked(api.homeArrivalState!).mockResolvedValue({ enabled: false, homeSet: false, authorization: 'denied', locationRevoked: true })
    window.dispatchEvent(new Event('poutineAppForeground'))
    expect(await screen.findByText(/Location was turned off for Poutine in Settings, so this is off/)).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Sync when I get home/ })).not.toBeChecked()
  })

  it('logs a failed home-arrival read and stays empty', async () => {
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    initPlatformApi(testPlatformApi({ homeArrivalState: vi.fn(async () => { throw new Error('no location') }) }))
    const { container } = render(<HomeArrivalSyncSettings />)
    await waitFor(() => expect(logged).toHaveBeenCalledWith('settings.home_arrival_state_failed', expect.any(Error)))
    expect(container).toBeEmptyDOMElement()
  })

  it('turning it on with Location below Always stays off and the notice says Always is needed (S29b)', async () => {
    installPlatform(off, { enabled: false, homeSet: false, authorization: 'whenInUse', locationRevoked: true })
    const notices = renderHook(() => useAppNotices())
    render(<HomeArrivalSyncSettings />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Sync when I get home/ }))
    await waitFor(() => expect(notices.result.current.find((notice) => notice.key === 'permission:location')).toMatchObject({
      title: 'Location must be set to Always',
      action: { kind: 'open-permission-settings', permission: 'location', label: 'Open Settings' },
    }))
    expect(screen.getByRole('checkbox', { name: /Sync when I get home/ })).not.toBeChecked()
    expect(await screen.findByText(/Location must be set to “Always” in Settings, so this is off/)).toBeInTheDocument()
  })
})
