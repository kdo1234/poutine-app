import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLanSync } from './useLanSync'
import { isPairingAdvertiseFailureStatus } from '../app/syncPanelModels'
import { PAIRING_AUDIT_RELATIVE_PATH } from '../app/lanPairingAudit'
import * as logger from '../services/logger'
import { resolveAppNotice, useAppNotices } from '../app/appNoticeStore'

// sync-git #14: remote-relay events ride the same helper event stream as LAN
// events. They must not mutate LAN UI state (status, retry/block, last-run).
function installApi() {
  let emit: ((event: Record<string, unknown>) => void) | null = null
  const writeAppSettings = vi.fn(async () => undefined)
  const onLanSyncEvent = vi.fn((callback: (event: Record<string, unknown>) => void) => { emit = callback; return () => undefined })
  Object.assign(window, { poutine: { readAppSettings: vi.fn(async () => ({})), writeAppSettings, onLanSyncEvent } })
  return { writeAppSettings, onLanSyncEvent, emit: (event: Record<string, unknown>) => emit?.(event) }
}

afterEach(() => { Reflect.deleteProperty(window, 'poutine') })

describe('useLanSync ignores Remote Sync events', () => {
  it('a relay sync_complete / progress / error leaves LAN status and last-run untouched', async () => {
    const api = installApi()
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => {
      api.emit({ kind: 'progress', status: 'sending', message: 'Pushing device branch to the remote.', direction: 'remote' })
      api.emit({ kind: 'sync_complete', status: 'error', message: 'Connection refused', device: { id: 'relay-peer', name: 'relay-peer' }, passive: true, direction: 'remote' })
      api.emit({ kind: 'sync_complete', status: 'complete', device: { id: 'relay-peer', name: 'relay-peer' }, passive: true, direction: 'remote' })
    })
    expect(result.current.lanSyncStatus).toEqual({ kind: 'idle', message: '' })
    expect(result.current.lanSyncError).toBe('')
    expect(result.current.autoLanSyncLastRunByDevice['relay-peer']).toBeUndefined()
    expect(api.writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({ autoLanSyncLastRunByDevice: expect.anything() }))
  })

  it('a LAN sync_complete still updates LAN state (control)', async () => {
    const api = installApi()
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => {
      api.emit({ kind: 'sync_complete', status: 'complete', message: 'Sync complete.', device: { id: 'lan-peer', name: 'iPad' } })
    })
    expect(result.current.lanSyncStatus.kind).toBe('success')
    expect(result.current.autoLanSyncLastRunByDevice['lan-peer']).toBeTruthy()
  })
})

describe('useLanSync vault join (J4-1)', () => {
  it('a needs_consent vault_join opens the prompt; Join syncs again with joinVault, Keep separate merges nothing', async () => {
    const api = installApi()
    const lanSyncCommand = vi.fn(async (command: { id: string }) => ({ ok: true, commandId: command.id }))
    Object.assign((window as unknown as { poutine: Record<string, unknown> }).poutine, { lanSyncCommand })
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    const needsConsent = { kind: 'vault_join', errorCode: 'needs_consent', message: 'This device has its own notes and has never synced with iPad.', device: { id: 'ipad', name: 'iPad' } }
    await act(async () => { api.emit(needsConsent) })
    expect(result.current.lanVaultJoinPrompt).toEqual({ deviceId: 'ipad', deviceName: 'iPad', message: needsConsent.message })

    await act(async () => { result.current.keepLanVaultSeparate(result.current.lanVaultJoinPrompt!) })
    expect(result.current.lanVaultJoinPrompt).toBeNull()
    expect(lanSyncCommand).not.toHaveBeenCalled()

    await act(async () => { api.emit(needsConsent) })
    await act(async () => { result.current.joinLanVault(result.current.lanVaultJoinPrompt!) })
    await waitFor(() => expect(lanSyncCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'sync', deviceId: 'ipad', joinVault: true })))
    expect(result.current.lanVaultJoinPrompt).toBeNull()

    await act(async () => { api.emit({ kind: 'vault_join', errorCode: 'joined', message: 'Joined iPad’s vault.', device: { id: 'ipad', name: 'iPad' } }) })
    expect(result.current.lanSyncStatus).toEqual({ kind: 'success', message: 'Joined iPad’s vault.' })
  })
})

describe('useLanSync pairing advertise failures (W1 advertiseFailure)', () => {
  it('an advertise failure event keeps its native pairing class and marks the status, so the pairing session ends', async () => {
    const api = installApi()
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => {
      api.emit({ kind: 'sync_transport_error', message: 'Cannot advertise over Bonjour: the LAN listener is not started yet.', errorClass: 'pairing', advertiseFailure: true })
    })
    expect(result.current.lanSyncStatus).toEqual({ kind: 'error', message: 'Cannot advertise over Bonjour: the LAN listener is not started yet.', errorClass: 'pairing', advertiseFailure: true })
    expect(isPairingAdvertiseFailureStatus(result.current.lanSyncStatus)).toBe(true)
  })

  it('another pairing failure (a wrong code an inbound peer sent) does not end the session', async () => {
    const api = installApi()
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => {
      api.emit({ kind: 'sync_transport_error', message: 'Wrong pairing codes.', errorClass: 'pairing' })
    })
    expect(result.current.lanSyncStatus).toEqual({ kind: 'error', message: 'Wrong pairing codes.', errorClass: 'pairing' })
    expect(isPairingAdvertiseFailureStatus(result.current.lanSyncStatus)).toBe(false)
  })
})

describe('useLanSync swallowed reads', () => {
  it('logs failed LAN settings reads and stays idle with auto sync off', async () => {
    installApi()
    Object.assign(window.poutine as object, { readAppSettings: vi.fn(async () => { throw new Error('settings down') }) })
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => {
      const events = logged.mock.calls.map((call) => call[0])
      expect(events).toEqual(expect.arrayContaining(['settings.lan_auto_sync_read_failed', 'settings.lan_transport_primed_read_failed']))
    })
    expect(result.current.lanSyncStatus).toEqual({ kind: 'idle', message: '' })
    expect(result.current.autoLanSyncEnabled).toBe(true)
    logged.mockRestore()
  })

  it('logs an unreadable pairing audit and still writes the next entry', async () => {
    const api = installApi()
    const writeFile = vi.fn(async () => undefined)
    const readFile = vi.fn(async () => { throw new Error('unreadable') })
    Object.assign(window.poutine as object, { readFile, writeFile })
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => {
      api.emit({ kind: 'paired', message: 'Pairing complete.', device: { id: 'ipad', name: 'iPad' } })
    })
    await waitFor(() => expect(logged).toHaveBeenCalledWith('vault.pairing_audit_read_failed', expect.any(Error)))
    expect(result.current.lanSyncStatus).toEqual({ kind: 'success', message: 'Pairing complete.' })
    expect(writeFile).toHaveBeenCalledWith(expect.stringContaining(PAIRING_AUDIT_RELATIVE_PATH), expect.any(String))
    logged.mockRestore()
  })
})

describe('useLanSync advertise command rejected by main', () => {
  it('a {ok:false, errorClass} advertise result shows the class and ends the pairing session', async () => {
    const api = installApi()
    const lanSyncCommand = vi.fn(async () => ({ ok: false as const, errorClass: 'pairing' as const, message: 'Cannot advertise over Bonjour.' }))
    Object.assign((window as unknown as { poutine: object }).poutine, { lanSyncCommand })
    const { result } = renderHook(() => useLanSync({ vaultPath: '/vault' }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => { result.current.sendLanSyncCommand({ command: 'advertise' }) })
    await waitFor(() => expect(result.current.lanSyncStatus.kind).toBe('error'))
    expect(result.current.lanSyncStatus).toMatchObject({ kind: 'error', errorClass: 'pairing', advertiseFailure: true })
    expect(isPairingAdvertiseFailureStatus(result.current.lanSyncStatus)).toBe(true)
  })
})

describe('useLanSync refused Bluetooth unpair notice', () => {
  it('a security_warning with the unpair errorCode shows in the Sync panel status and the notice owner', async () => {
    const api = installApi()
    const { result } = renderHook(() => ({ lan: useLanSync({ vaultPath: '/vault' }), notices: useAppNotices() }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => {
      api.emit({ kind: 'security_warning', errorCode: 'unpair_notice_refused', message: 'Invalid envelope.', device: { id: 'mac_alex', name: 'mac_alex' } })
      api.emit({ kind: 'security_warning', message: 'Key changed.', device: { id: 'mac_alex', name: 'Mac' } })
    })
    expect(result.current.notices.map((notice) => notice.key)).toEqual(['unpair-notice-refused'])
    expect(result.current.lan.lanSyncStatus.kind).toBe('error')
    resolveAppNotice('unpair-notice-refused')
  })

  it('the helper\'s cleared-pairings warning shows its text in the Sync panel status and the notice owner', async () => {
    const api = installApi()
    const message = "This Mac's LAN pairings could not be read and were cleared. Pair your devices again."
    const { result } = renderHook(() => ({ lan: useLanSync({ vaultPath: '/vault' }), notices: useAppNotices() }))
    await waitFor(() => expect(api.onLanSyncEvent).toHaveBeenCalled())
    await act(async () => { api.emit({ kind: 'security_warning', errorCode: 'trust_store_cleared', message }) })
    expect(result.current.notices.map((notice) => [notice.key, notice.message])).toEqual([['lan-trust-store-cleared', message]])
    expect(result.current.lan.lanSyncStatus).toMatchObject({ kind: 'error', message })
    resolveAppNotice('lan-trust-store-cleared')
  })
})
