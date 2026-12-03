import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LanBackgroundSyncStatus } from '../platform/lanBackgroundSyncTypes'
import { initPlatformApi, setPlatformDeviceClassReader } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { BackgroundSyncSettings } from './BackgroundSyncSettings'
import { testPlatformApi } from '../test/testPlatformApi'

const base: LanBackgroundSyncStatus = {
  stayAwakeOnPower: false,
  openAtLogin: false,
  openAtLoginAvailable: true,
  power: { holding: false, reasons: [], onBattery: false, stayAwakeOnPower: false, pendingPeerIds: [] },
  push: { configured: false, devices: [] },
}

function installPlatform(initial: LanBackgroundSyncStatus) {
  const api: PlatformApi = testPlatformApi({
    lanBackgroundSyncSettingsStatus: vi.fn(async () => initial),
    setLanStayAwakeOnPower: vi.fn(async (enabled: boolean) => ({ ...initial, stayAwakeOnPower: enabled })),
    setLanOpenAtLogin: vi.fn(async (enabled: boolean) => ({ ...initial, openAtLogin: enabled })),
    importApnsKey: vi.fn(async (ids: { keyId: string; teamId: string }) => ({ ...initial, push: { configured: true, keyId: ids.keyId, teamId: ids.teamId, devices: [] } })),
    removeApnsKey: vi.fn(async () => ({ ...initial, push: { configured: false, devices: [] } })),
    testApnsPush: vi.fn(async () => ({ status: 'sent' as const, at: new Date().toISOString() })),
    checkSleepProxy: vi.fn(async () => ({ ...initial, sleepProxy: { wakeForNetworkAccess: true, proxies: ['Living Room'], wakeable: true, checkedAt: '' } })),
    onLanBackgroundSyncStatus: () => () => {},
  })
  initPlatformApi(api)
  return api
}

afterEach(() => { initPlatformApi(null as never) })

describe('BackgroundSyncSettings (L2)', () => {
  it('hides open at login for a throwaway profile', async () => {
    installPlatform({ ...base, openAtLoginAvailable: false })
    render(<BackgroundSyncSettings />)
    expect(await screen.findByRole('checkbox', { name: /Stay awake on power/ })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Open Poutine at login/ })).toBeNull()
  })

  it('renders nothing without the desktop bridge', () => {
    initPlatformApi({} as PlatformApi)
    const { container } = render(<BackgroundSyncSettings />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing on Windows, where LAN sync is off, even though the bridge method exists', () => {
    setPlatformDeviceClassReader(() => 'windows')
    try {
      installPlatform(base)
      const { container } = render(<BackgroundSyncSettings />)
      expect(container).toBeEmptyDOMElement()
    } finally {
      setPlatformDeviceClassReader(() => 'mac')
    }
  })

  it('offers stay awake on power with its energy trade-off, and open at login', async () => {
    const api = installPlatform(base)
    render(<BackgroundSyncSettings />)
    const stayAwake = await screen.findByRole('checkbox', { name: /Stay awake on power/ })
    expect(screen.getByText(/uses more energy/i)).toBeInTheDocument()
    expect(screen.getByText('Everything is synced. This Mac sleeps normally.')).toBeInTheDocument()
    fireEvent.click(stayAwake)
    await waitFor(() => expect(api.setLanStayAwakeOnPower).toHaveBeenCalledWith(true))
    fireEvent.click(screen.getByRole('checkbox', { name: /Open Poutine at login/ }))
    await waitFor(() => expect(api.setLanOpenAtLogin).toHaveBeenCalledWith(true))
  })

  it('imports the push key with its ids, then offers a test push per device', async () => {
    const api = installPlatform(base)
    render(<BackgroundSyncSettings />)
    fireEvent.change(await screen.findByRole('textbox', { name: 'APNs Key ID' }), { target: { value: 'ABC123DEFG' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Apple Team ID' }), { target: { value: 'TEAM123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Import .p8 key…' }))
    await waitFor(() => expect(api.importApnsKey).toHaveBeenCalledWith({ keyId: 'ABC123DEFG', teamId: 'TEAM123456' }))
    expect(await screen.findByText(/Key ABC123DEFG · Team TEAM123456/)).toBeInTheDocument()
  })

  it('lists push-capable devices with their last result and sends a test push', async () => {
    const api = installPlatform({
      ...base,
      push: { configured: true, keyId: 'ABC123DEFG', teamId: 'TEAM123456', devices: [{ deviceId: 'iphone', deviceName: 'Alex’s iPhone', environment: 'development' }] },
    })
    render(<BackgroundSyncSettings />)
    expect(await screen.findByText('Alex’s iPhone')).toBeInTheDocument()
    expect(screen.getByText('No push sent yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send test push to Alex’s iPhone' }))
    await waitFor(() => expect(api.testApnsPush).toHaveBeenCalledWith('iphone'))
  })

  it('checks for a sleep proxy only when asked', async () => {
    const api = installPlatform(base)
    render(<BackgroundSyncSettings />)
    expect(await screen.findByText('Not checked yet.')).toBeInTheDocument()
    expect(api.checkSleepProxy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Check for a sleep proxy' }))
    expect(await screen.findByText(/Wakeable via sleep proxy: Living Room/)).toBeInTheDocument()
  })
})

describe('BackgroundSyncSettings opt-in feedback', () => {
  it('flips the checkbox at once and restores it when main refuses', async () => {
    const api = installPlatform(base)
    let reject: (error: Error) => void = () => {}
    api.setLanStayAwakeOnPower = vi.fn(() => new Promise<LanBackgroundSyncStatus>((_resolve, rejectPromise) => { reject = rejectPromise }))
    render(<BackgroundSyncSettings />)
    const box = await screen.findByRole('checkbox', { name: /Stay awake on power/ })
    fireEvent.click(box)
    expect(box).toBeChecked()
    reject(new Error('Unable to save.'))
    await waitFor(() => expect(box).not.toBeChecked())
    expect(await screen.findByText('Unable to save.')).toBeInTheDocument()
  })
})
