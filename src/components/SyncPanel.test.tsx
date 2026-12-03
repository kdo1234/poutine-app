import type { PlatformApi } from '../platform/platformApiTypes'
import { execFileSync } from 'node:child_process'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSyncConflictExplanation, buildSyncDiagnosticsModel, mergeDiscoveredDevices, mergePairedDevices, mergePairedDeviceList, pairDisabledReasons, PAIRING_CODE_ENTRY_REASON, reachablePairedDeviceIdsFromEvents, syncDisabledReasons, syncEventDescription, syncEventTimestampLabel } from '../app/syncPanelModels'
import { SyncPanel } from './SyncPanel'
import { settingStore } from '../services/settingStore'
import * as destructiveConfirm from '../platform/confirmDestructive'
import { at } from '../test/at';
import { gitBin } from '../../scripts/lib/gitBin.mjs'

// A valid typed pairing code (30 Crockford base32 characters, grouped) and the QR
// invitation the native layer returns for `advertise`.
const PAIRING_CODE = '8BEEV 8M2VY HJJ02 TWJGM 89DHS HHBAK'
function invitationFor(pairingSessionId: string) {
  return {
    pairingSessionId,
    uri: `poutine-pair:v2?c=8BEEV8M2VYHJJ02TWJGM89DHSHHBAK&sid=${pairingSessionId}&n=n&d=macbook_alex&dn=Mac&fp=fp`,
    code: PAIRING_CODE,
    qrModules: ['1110111', '1010101', '1110111', '0000000', '1110111', '1010101', '1110111'],
  }
}

describe('SyncPanel', () => {
  const identity = { deviceId: 'macbook_alex', deviceName: "Alex's MacBook", publicKey: 'mac-public-key', syncKeyAgreementPublicKey: 'mac-sync-key' }

  beforeEach(() => {
    window.poutine = undefined
    vi.restoreAllMocks()
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => '11111111-2222-4333-8444-555555555555'),
      getRandomValues: vi.fn((bytes: Uint8Array) => {
        bytes.fill(7)
        return bytes
      }),
      subtle: {
        generateKey: vi.fn(async () => ({ publicKey: {} })),
        exportKey: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
      },
    })
  })

  function renderSyncPanel(overrides: Partial<Parameters<typeof SyncPanel>[0]> = {}, options: { expandRoleCards?: boolean } = {}) {
    const { expandRoleCards = true } = options
    const props: Parameters<typeof SyncPanel>[0] = {
      syncEvents: [],
      pairedDeviceList: [],
      refreshPairedDevices: vi.fn(),
      schedulePairedDevicesRefresh: vi.fn(),
      pairedDevicesStatus: { kind: 'idle' },
      syncPairingCode: '',
      setSyncPairingCode: vi.fn(),
      syncDeviceIdentity: identity,
      setSyncDeviceIdentity: vi.fn(),
      updateSyncDeviceIdentity: vi.fn(),
      syncError: '',
      setSyncError: vi.fn(),
      syncStatus: { kind: 'idle', message: '' },
      autoSyncEnabled: false,
      setAutoSyncEnabled: vi.fn(),
      autoSyncLastRunByDevice: {},
      autoSyncStatus: { kind: 'off', message: 'Auto sync is off.' },
      vaultPath: '/vault',
      sendSyncCommand: vi.fn(),
      clearSyncData: vi.fn(),
      ...overrides,
    }
    const view = render(<SyncPanel {...props} />)
    // The 1st/2nd Device cards collapse to their heading by default. Expand both
    // so existing pairing-control assertions can reach the controls; tests for the
    // collapse behavior itself pass { expandRoleCards: false }.
    if (expandRoleCards) {
      for (const label of [/^1st Device/i, /^2nd Device/i]) {
        const header = view.queryByRole('button', { name: label })
        if (header && header.getAttribute('aria-expanded') === 'false') fireEvent.click(header)
      }
    }
    return { ...view, props }
  }

  function deviceList() {
    return screen.getByRole('list', { name: 'Devices' })
  }

  function deviceRow(name: string) {
    const list = deviceList()
    // The device name is part of the combined "Device Info" line, so match it as
    // a substring of the row's text rather than as a discrete text node.
    const row = within(list).getAllByRole('listitem').find((li) => li.textContent?.includes(name))
    if (!row) throw new Error(`No device row for ${name}`)
    return within(row)
  }

  function queryDeviceRow(name: string) {
    const list = screen.queryByRole('list', { name: 'Devices' })
    if (!list) return null
    return within(list).getAllByRole('listitem').find((li) => li.textContent?.includes(name)) ?? null
  }

  function openPair() {
    fireEvent.click(screen.getByRole('button', { name: /^Type Code$/i }))
  }

  function pairDialog() {
    return within(screen.getByRole('dialog'))
  }

  function pairableIpad(overrides: Record<string, unknown> = {}) {
    return {
      id: 'ipad_alex',
      name: "Alex's iPad",
      publicKey: 'ipad-public-key',
      ...overrides,
    }
  }

  function ipadFound(overrides: Record<string, unknown> = {}) {
    return { kind: 'device_found' as const, device: pairableIpad(overrides) }
  }

  /** Tap Create Pairing Code, then deliver the native invitation for that session. */
  function startVisiblePairingCode() {
    const sendSyncCommand = vi.fn()
    const rendered = renderSyncPanel({ sendSyncCommand })

    fireEvent.click(screen.getByRole('button', { name: /^Create Pairing Code$/i }))
    const pairingSessionId: string = at(sendSyncCommand.mock.calls, 0)[0].pairingSessionId
    const props = { ...rendered.props, sendSyncCommand, pairingInvitation: invitationFor(pairingSessionId) }
    rendered.rerender(<SyncPanel {...props} />)
    expect(screen.getByText(PAIRING_CODE)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Pairing QR code' })).toBeInTheDocument()

    return { ...rendered, props, sendSyncCommand, pairingSessionId }
  }

  function titleConflict(overrides: Record<string, unknown> = {}) {
    return {
      id: 'ipad_alex:task/shared.toml#title',
      objectPath: 'task/shared.toml',
      objectType: 'tasks',
      device: "Alex's iPad",
      autoMergedFields: [],
      pendingFields: ['title'],
      fieldChanges: [{ field: 'title', localValue: '"Local title"', remoteValue: '"Remote title"' }],
      conflictCopyPath: '.poutine/sync/conflicts/ipad_tasks_shared.toml.title.json',
      lifecycle: 'temporary',
      detectedAt: '2026-06-01T12:00:00.000Z',
      ...overrides,
    }
  }

  function conflictSyncEvent() {
    return {
      kind: 'error' as const,
      status: 'conflict' as const,
      conflicts: 1,
      message: 'Sync has 1 unresolved conflict.',
      receivedAt: '2026-06-01T12:00:01.000Z',
      receivedOrder: 1,
    }
  }

  async function renderAfterConflictSync(listSyncConflicts: ReturnType<typeof vi.fn>) {
    window.poutine = {
      listSyncConflicts,
      onSyncConflictEvent: vi.fn(() => () => undefined),
    } as unknown as PlatformApi

    const { rerender, props } = renderSyncPanel()

    await waitFor(() => expect(listSyncConflicts).toHaveBeenCalledTimes(1))
    expect(screen.getByText('No sync conflicts.')).toBeInTheDocument()

    rerender(<SyncPanel
      {...props}
      syncEvents={[conflictSyncEvent()]}
    />)
  }

  it('auto-expands both pairing cards when there are no paired devices', () => {
    renderSyncPanel({ pairedDeviceList: [] }, { expandRoleCards: false })
    // A fresh user (no paired devices) sees the primary actions without hunting.
    expect(screen.getByRole('button', { name: /^1st Device/i })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /^Create Pairing Code$/i })).toBeInTheDocument()
  })

  it('a paired device row says whether this Mac shares its Ollama models with it', () => {
    act(() => { void settingStore('ollamaShareEnabled').set(false) })
    renderSyncPanel({ pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'k', keyAgreementPublicKey: 'k' }] })
    expect(deviceRow("Alex's iPad").getByRole('status').textContent).toBe("Not sharing this Mac's Ollama models.")
    act(() => { void settingStore('ollamaShareEnabled').set(true) })
    expect(deviceRow("Alex's iPad").getByRole('status').textContent).toBe("Sharing this Mac's Ollama models with this device.")
    act(() => { void settingStore('ollamaShareEnabled').set(false) })
  })

  it('collapses the 1st/2nd Device cards by default and toggles them on header tap', () => {
    // With a paired device present, the cards stay collapsed by default.
    renderSyncPanel({ pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'k', keyAgreementPublicKey: 'k' }] }, { expandRoleCards: false })

    // Collapsed by default: heading + summary visible, controls hidden.
    expect(screen.getByRole('heading', { name: '1st Device' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Create Pairing Code$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Type Code$/i })).not.toBeInTheDocument()

    const firstHeader = screen.getByRole('button', { name: /^1st Device/i })
    expect(firstHeader).toHaveAttribute('aria-expanded', 'false')

    // Tapping the heading expands the card's controls.
    fireEvent.click(firstHeader)
    expect(firstHeader).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /^Create Pairing Code$/i })).toBeInTheDocument()

    // Tapping again collapses it back.
    fireEvent.click(firstHeader)
    expect(firstHeader).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /^Create Pairing Code$/i })).not.toBeInTheDocument()
  })

  it('renders the pairing role blocks without QR UI or old security copy', () => {
    renderSyncPanel()

    expect(screen.getByRole('heading', { name: 'Pair a device' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '1st Device' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '2nd Device' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Create Pairing Code$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Type Code$/i })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Device name' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Device ID' })).toBeInTheDocument()
    expect(screen.getByLabelText('Device name')).toHaveValue("Alex's MacBook")
    expect(screen.getByLabelText('Device ID')).toHaveTextContent('macbook_alex')
    expect(screen.queryByLabelText('Device id')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/QR pairing payload/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/poutine-sync:\/\/pair/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Pair once, then exchange encrypted and signed Git bundles/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Pairing requires the QR code/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Rotate a device key/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Send Unpair Notice/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/Select a nearby device that's showing a pairing code/i)).not.toBeInTheDocument()
  })

  it('renders the auto-sync toggle and status in the Sync Policy section', () => {
    const setAutoSyncEnabled = vi.fn()
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [{ kind: 'sync_peer_found', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad" } }],
      autoSyncEnabled: true,
      setAutoSyncEnabled,
      autoSyncStatus: { kind: 'nearby', message: "Nearby: Alex's iPad" },
      autoSyncLastRunByDevice: { ipad_alex: '2026-06-01T11:57:00Z' },
    })

    expect(screen.getByRole('heading', { name: 'Sync Policy' })).toBeInTheDocument()
    const toggle = screen.getByRole('checkbox', { name: 'Auto-sync' })
    expect(toggle).toBeChecked()
    // The helper text is gone; a "Synced N … ago" label is always shown.
    expect(screen.getByLabelText('Last sync')).toHaveTextContent(/Synced .* ago/)
    expect(screen.queryByText(/While this app is open/)).not.toBeInTheDocument()

    fireEvent.click(toggle)
    expect(setAutoSyncEnabled).toHaveBeenCalledWith(false)
  })

  it('shows "Not synced yet" when there is no recorded sync', () => {
    renderSyncPanel({ autoSyncEnabled: true, autoSyncLastRunByDevice: {} })
    expect(screen.getByLabelText('Last sync')).toHaveTextContent('Not synced yet')
  })

  it('advertises a pairing session and shows the native QR code and typed code for it', () => {
    const { sendSyncCommand, rerender, props } = startVisiblePairingCode()

    expect(sendSyncCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'advertise',
      localDeviceId: 'macbook_alex',
      localDeviceName: "Alex's MacBook",
      publicKey: 'mac-public-key',
      syncKeyAgreementPublicKey: 'mac-sync-key',
    }))
    // The code is generated natively: the renderer sends only the public session ids.
    expect(at(sendSyncCommand.mock.calls, 0)[0]).not.toHaveProperty('pairingCode')
    expect(at(sendSyncCommand.mock.calls, 0)[0].deviceId).toBeUndefined()
    expect(screen.getByText(/On the 2nd device, tap Scan QR Code and point the camera at this QR code/)).toBeInTheDocument()
    // The QR draws the native module matrix (one path, quiet zone included in the viewBox).
    const qr = screen.getByRole('img', { name: 'Pairing QR code' })
    expect(qr).toHaveAttribute('viewBox', '0 0 15 15')

    // An invitation for another session (stale reply) is not shown.
    rerender(<SyncPanel {...props} pairingInvitation={invitationFor('another-session')} />)
    expect(screen.queryByText(PAIRING_CODE)).not.toBeInTheDocument()
  })
  it('does not advertise a pairing session without secure randomness', () => {
    const sendSyncCommand = vi.fn()
    const setSyncError = vi.fn()
    vi.stubGlobal('crypto', {
      subtle: {
        generateKey: vi.fn(async () => ({ publicKey: {} })),
        exportKey: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
      },
    })
    renderSyncPanel({ sendSyncCommand, setSyncError })

    fireEvent.click(screen.getByRole('button', { name: /^Create Pairing Code$/i }))

    expect(sendSyncCommand).not.toHaveBeenCalled()
    expect(setSyncError).toHaveBeenCalledWith('Couldn\'t start secure pairing. Secure random byte generation is unavailable in this renderer.')
    expect(screen.getByText('Couldn\'t start secure pairing. Secure random byte generation is unavailable in this renderer.')).toBeInTheDocument()
  })

  it('asks the helper for its sync keys at Create Pairing Code, then advertises with them', async () => {
    const sendSyncCommand = vi.fn()
    const updateSyncDeviceIdentity = vi.fn()
    const getBluetoothDevicePublicKey = vi.fn(async () => ({ publicKey: 'helper-public-key', syncKeyAgreementPublicKey: 'helper-sync-key' }))
    window.poutine = { getBluetoothDevicePublicKey } as unknown as PlatformApi
    renderSyncPanel({
      sendSyncCommand,
      updateSyncDeviceIdentity,
      syncDeviceIdentity: { deviceId: 'macbook_alex', deviceName: "Alex's MacBook", publicKey: 'renderer-public-key' },
    })
    expect(getBluetoothDevicePublicKey).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /^Create Pairing Code$/i }))

    await waitFor(() => expect(sendSyncCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'advertise',
      localDeviceId: 'macbook_alex',
      publicKey: 'helper-public-key',
      syncKeyAgreementPublicKey: 'helper-sync-key',
    })))
    expect(getBluetoothDevicePublicKey).toHaveBeenCalledTimes(1)
    expect(updateSyncDeviceIdentity).toHaveBeenCalledWith({ publicKey: 'helper-public-key', syncKeyAgreementPublicKey: 'helper-sync-key' })
  })

  it('shows a failed key ask at Create Pairing Code and advertises nothing', async () => {
    const sendSyncCommand = vi.fn()
    const setSyncError = vi.fn()
    window.poutine = { getBluetoothDevicePublicKey: vi.fn(async () => { throw new Error('helper down') }) } as unknown as PlatformApi
    renderSyncPanel({
      sendSyncCommand,
      setSyncError,
      syncDeviceIdentity: { deviceId: 'macbook_alex', deviceName: "Alex's MacBook", publicKey: 'renderer-public-key' },
    })

    fireEvent.click(screen.getByRole('button', { name: /^Create Pairing Code$/i }))

    await waitFor(() => expect(setSyncError).toHaveBeenCalledWith(expect.stringMatching(/^Couldn't start secure pairing/)))
    expect(sendSyncCommand).not.toHaveBeenCalled()
  })

  it('explains when this build cannot make a sync key', () => {
    const sendSyncCommand = vi.fn()
    const setSyncError = vi.fn()
    renderSyncPanel({
      sendSyncCommand,
      setSyncError,
      syncDeviceIdentity: { deviceId: 'macbook_alex', deviceName: "Alex's MacBook", publicKey: 'mac-public-key' },
    })

    fireEvent.click(screen.getByRole('button', { name: /^Create Pairing Code$/i }))

    expect(sendSyncCommand).not.toHaveBeenCalled()
    expect(setSyncError).toHaveBeenCalledWith('This device has no sync encryption key, and this build cannot make one.')
    expect(screen.getByText('This device has no sync encryption key, and this build cannot make one.')).toBeInTheDocument()
  })

  // LAN-TRUST-RECOVER: the helper's get_identity loads or makes its keys in the Keychain, so looking
  // at the panel never asks for them, whatever the saved identity holds.
  it.each([
    ['no saved identity', {}],
    ['a saved identity with no sync key', { bluetoothDeviceIdentity: { deviceId: 'mac-boot-id', deviceName: "Alex's MacBook", publicKey: 'saved-public-key' } }],
    ['a saved identity with its keys', { bluetoothDeviceIdentity: { deviceId: 'mac-boot-id', deviceName: "Alex's MacBook", publicKey: 'saved-public-key', syncKeyAgreementPublicKey: 'saved-sync-key' } }],
  ])('opening the panel with %s asks the helper for no keys', async (_name, settings) => {
    const setSyncDeviceIdentity = vi.fn()
    const getBluetoothDevicePublicKey = vi.fn(async () => ({ publicKey: 'helper-public-key', syncKeyAgreementPublicKey: 'helper-sync-key' }))
    window.poutine = {
      lanSyncCommand: vi.fn(async () => ({ ok: true })),
      readAppSettings: vi.fn(async () => settings),
      deviceIdentity: vi.fn(async () => ({ deviceId: 'mac-boot-id' })),
      getBluetoothDevicePublicKey,
    } as unknown as PlatformApi
    renderSyncPanel({ syncDeviceIdentity: null, setSyncDeviceIdentity })

    await waitFor(() => expect(setSyncDeviceIdentity).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'mac-boot-id' })))
    expect(setSyncDeviceIdentity).not.toHaveBeenCalledWith(expect.objectContaining({ publicKey: 'helper-public-key' }))
    expect(getBluetoothDevicePublicKey).not.toHaveBeenCalled()
  })

  it('opening the panel with a loaded identity missing its sync key asks the helper for no keys', async () => {
    const getBluetoothDevicePublicKey = vi.fn(async () => ({ publicKey: 'helper-public-key', syncKeyAgreementPublicKey: 'helper-sync-key' }))
    window.poutine = { getBluetoothDevicePublicKey } as unknown as PlatformApi
    renderSyncPanel({ syncDeviceIdentity: { deviceId: 'macbook_alex', deviceName: "Alex's MacBook", publicKey: 'renderer-public-key' } })
    await act(async () => { await Promise.resolve() })
    expect(getBluetoothDevicePublicKey).not.toHaveBeenCalled()
    // Pairing stays one tap away: Create Pairing Code asks for the keys itself (no Repair Identity step).
    expect(screen.getByRole('button', { name: /^Create Pairing Code$/i })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /^Repair Identity$/i })).not.toBeInTheDocument()
  })

  it('clears the visible pairing code after a device pairs', () => {
    const { rerender, props, sendSyncCommand, pairingSessionId } = startVisiblePairingCode()

    rerender(<SyncPanel
      {...props}
      sendSyncCommand={sendSyncCommand}
      syncEvents={[{ kind: 'paired', message: "Paired with Alex's iPhone", device: { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key', pairingSessionId } }]}
    />)

    expect(screen.queryByText(PAIRING_CODE)).not.toBeInTheDocument()
    expect(screen.getByText('Not currently discoverable.')).toBeInTheDocument()
  })

  it('clears the visible pairing code after the native session expires', () => {
    const { rerender, props, sendSyncCommand, pairingSessionId } = startVisiblePairingCode()

    rerender(<SyncPanel
      {...props}
      sendSyncCommand={sendSyncCommand}
      syncEvents={[{ kind: 'pairing_expired', message: 'Pairing code expired.', device: { id: pairingSessionId, name: pairingSessionId, pairingSessionId } }]}
    />)

    expect(screen.queryByText(PAIRING_CODE)).not.toBeInTheDocument()
    expect(screen.getByText('Pairing code expired. Tap Create Pairing Code to create a new one.')).toBeInTheDocument()
  })

  it('clears the visible pairing code after the native session locks', () => {
    const { rerender, props, sendSyncCommand, pairingSessionId } = startVisiblePairingCode()

    rerender(<SyncPanel
      {...props}
      sendSyncCommand={sendSyncCommand}
      syncEvents={[{ kind: 'pairing_locked', message: 'Too many wrong pairing codes.', device: { id: pairingSessionId, name: pairingSessionId, pairingSessionId } }]}
    />)

    expect(screen.queryByText(PAIRING_CODE)).not.toBeInTheDocument()
    expect(screen.getByText('Too many wrong codes. Tap Create Pairing Code to create a new one.')).toBeInTheDocument()
  })

  it('clears the visible pairing code when native advertising fails', () => {
    const { rerender, props, sendSyncCommand } = startVisiblePairingCode()

    rerender(<SyncPanel
      {...props}
      sendSyncCommand={sendSyncCommand}
      syncStatus={{ kind: 'error', message: 'Bluetooth advertising failed: not powered on', advertiseFailure: true }}
    />)

    expect(screen.queryByText(PAIRING_CODE)).not.toBeInTheDocument()
    expect(screen.getByText('Not currently discoverable.')).toBeInTheDocument()
  })

  it('shows pairing-specific error statuses inside the Pair panel', () => {
    renderSyncPanel({
      syncStatus: {
        kind: 'error',
        message: 'Too many wrong pairing codes. Show a new pairing code and try again.',
        errorClass: 'pairing',
      },
    })

    expect(screen.getByRole('status')).toHaveTextContent('Too many wrong pairing codes. Show a new pairing code and try again.')
  })

  it('shows a newly generated pairing code even when an old paired event remains in the log', () => {
    const sendSyncCommand = vi.fn()
    const { rerender, props } = renderSyncPanel({
      sendSyncCommand,
      syncEvents: [
        { kind: 'paired', message: 'Paired with iPhone', device: { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key' } },
      ],
    })

    fireEvent.click(screen.getByRole('button', { name: /^Create Pairing Code$/i }))
    rerender(<SyncPanel {...props} pairingInvitation={invitationFor(at(sendSyncCommand.mock.calls, 0)[0].pairingSessionId)} />)

    expect(screen.getByText(PAIRING_CODE)).toBeInTheDocument()
    expect(screen.queryByText('Not currently discoverable.')).not.toBeInTheDocument()
  })

  it('scans the other device\'s QR code and pairs with its payload (iPhone/iPad)', async () => {
    const payload = invitationFor('session_9').uri
    const scanPairingCode = vi.fn(async () => ({ cancelled: false, payload }))
    window.poutine = { scanPairingCode } as unknown as PlatformApi
    const sendSyncCommand = vi.fn()
    renderSyncPanel({ sendSyncCommand })

    fireEvent.click(screen.getByRole('button', { name: /^Scan QR Code$/i }))

    await waitFor(() => expect(sendSyncCommand).toHaveBeenCalledWith({
      command: 'pair',
      pairingCode: payload,
      localDeviceId: 'macbook_alex',
      localDeviceName: "Alex's MacBook",
    }))
    expect(scanPairingCode).toHaveBeenCalledOnce()
  })

  it('does nothing when the QR scan is cancelled, and shows a scanner error', async () => {
    const setSyncError = vi.fn()
    const sendSyncCommand = vi.fn()
    const scanPairingCode = vi.fn()
      .mockResolvedValueOnce({ cancelled: true })
      .mockRejectedValueOnce(new Error('Poutine isn\'t allowed to use the camera.'))
    window.poutine = { scanPairingCode } as unknown as PlatformApi
    renderSyncPanel({ sendSyncCommand, setSyncError })

    fireEvent.click(screen.getByRole('button', { name: /^Scan QR Code$/i }))
    await waitFor(() => expect(scanPairingCode).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: /^Scan QR Code$/i }))
    await waitFor(() => expect(setSyncError).toHaveBeenCalledWith('Couldn\'t start the QR scanner. Poutine isn\'t allowed to use the camera. Type the code instead.'))
    expect(sendSyncCommand).not.toHaveBeenCalled()
  })

  it('offers no QR scanning where the host has no camera scanner (the Mac shows the QR)', () => {
    renderSyncPanel()
    expect(screen.queryByRole('button', { name: /^Scan QR Code$/i })).not.toBeInTheDocument()
  })

  it('opens the typed-code popup with no target device and sends no command', () => {
    const sendSyncCommand = vi.fn()
    renderSyncPanel({ sendSyncCommand })

    openPair()

    expect(pairDialog().getByLabelText('Pairing Code')).toBeInTheDocument()
    expect(pairDialog().getByText('Type the code shown under the QR code on the other device.')).toBeInTheDocument()
    expect(sendSyncCommand).not.toHaveBeenCalled()
  })

  it('opens the typed-code popup while showing a pairing code — no role-switch confirm', () => {
    // The device advertises AND browses at once, so typing a code while a code is shown
    // needs no confirmation and leaves the shown code in place.
    const confirmSpy = vi.spyOn(destructiveConfirm, 'confirmDestructiveAction')
    const { sendSyncCommand } = startVisiblePairingCode()
    sendSyncCommand.mockClear()

    openPair()

    expect(pairDialog().getByLabelText('Pairing Code')).toBeInTheDocument()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(sendSyncCommand).not.toHaveBeenCalled()
    expect(screen.getByText(PAIRING_CODE)).toBeInTheDocument()
  })

  it('takes the native device id into mobile identity settings without asking the Keychain for keys', async () => {
    const setSyncDeviceIdentity = vi.fn()
    const writeAppSettings = vi.fn()
    const getBluetoothDevicePublicKey = vi.fn()
    vi.stubGlobal('poutine', {
      readAppSettings: vi.fn(async () => ({
        bluetoothDeviceIdentity: {
          deviceId: 'iphone_alex',
          deviceName: "Alex's iPhone",
          publicKey: 'stale-renderer-public-key',
        },
      })),
      writeAppSettings,
      deviceIdentity: vi.fn(async () => ({ deviceId: '8E4BF3B7-C92C-443E-BB57-8A3A0C81BB0F' })),
      getBluetoothDevicePublicKey,
      getBluetoothDeviceInfo: vi.fn(async () => ({ kind: 'iphone', deviceId: '8E4BF3B7-C92C-443E-BB57-8A3A0C81BB0F', name: "Alex's iPhone" })),
    })

    renderSyncPanel({
      syncDeviceIdentity: null,
      setSyncDeviceIdentity,
    })

    await waitFor(() => {
      expect(setSyncDeviceIdentity).toHaveBeenCalledWith({
        deviceId: '8E4BF3B7-C92C-443E-BB57-8A3A0C81BB0F',
        deviceName: "Alex's iPhone",
        publicKey: 'stale-renderer-public-key',
      })
    })
    expect(writeAppSettings).toHaveBeenCalledWith({
      bluetoothDeviceIdentity: {
        deviceId: '8E4BF3B7-C92C-443E-BB57-8A3A0C81BB0F',
        deviceName: "Alex's iPhone",
        publicKey: 'stale-renderer-public-key',
      },
    })
    expect(getBluetoothDevicePublicKey).not.toHaveBeenCalled()
  })

  it('types the pairing code into a text field, upper-cased and grouped in fives', () => {
    const setSyncPairingCode = vi.fn()
    renderSyncPanel({
      setSyncPairingCode,
      syncEvents: [ipadFound()],
      syncPairingCode: '8BEEV',
    })

    openPair()
    const input = pairDialog().getByLabelText('Pairing Code')
    expect(input).toHaveValue('8BEEV')
    expect(input).not.toHaveAttribute('readonly')
    expect(input).toHaveAttribute('autocapitalize', 'characters')
    expect(input).toHaveAttribute('placeholder', 'XXXXX XXXXX XXXXX XXXXX XXXXX XXXXX')

    fireEvent.change(input, { target: { value: '8beev8m2-vyhj' } })
    expect(setSyncPairingCode).toHaveBeenLastCalledWith('8BEEV 8M2VY HJ')
    // A pasted QR payload is kept as is (native parses it).
    fireEvent.change(input, { target: { value: ' poutine-pair:v2?c=X ' } })
    expect(setSyncPairingCode).toHaveBeenLastCalledWith('poutine-pair:v2?c=X')
  })
  it('submits the typed code with Enter once it is complete, naming no device', () => {
    const sendSyncCommand = vi.fn()
    renderSyncPanel({ sendSyncCommand, syncPairingCode: PAIRING_CODE })

    openPair()
    fireEvent.keyDown(pairDialog().getByLabelText('Pairing Code'), { key: 'Enter' })
    expect(sendSyncCommand).toHaveBeenCalledWith({
      command: 'pair',
      pairingCode: PAIRING_CODE,
      localDeviceId: 'macbook_alex',
      localDeviceName: "Alex's MacBook",
    })
  })

  it('requires a complete pairing code before pairing, with no device selected', () => {
    // An incomplete code: dialog submit disabled; the "type the code" guidance appears
    // once (above the field), not duplicated as an unavailable-reason at the bottom.
    const short = renderSyncPanel({ syncPairingCode: '8BEEV 8M2VY' })
    openPair()
    expect(pairDialog().getByRole('button', { name: /^Pair$/i })).toBeDisabled()
    expect(pairDialog().getByText(/Type the code shown under the QR code on/i)).toBeInTheDocument()
    expect(pairDialog().queryByRole('list', { name: 'Pair unavailable reasons' })).not.toBeInTheDocument()
    short.unmount()

    // A complete code: submit enabled, no reasons.
    renderSyncPanel({ syncPairingCode: PAIRING_CODE })
    openPair()
    expect(pairDialog().getByRole('button', { name: /^Pair$/i })).toBeEnabled()
    expect(pairDialog().queryByRole('list', { name: 'Pair unavailable reasons' })).not.toBeInTheDocument()
  })

  it('does not open the pairing status slot for transient scan progress', () => {
    const { container } = renderSyncPanel({
      syncStatus: { kind: 'progress', message: 'Finding pairing devices...' },
    })

    expect(screen.queryByText('Finding pairing devices...')).not.toBeInTheDocument()
    expect(container.querySelector('.sync-pair-status')).toBeNull()
  })

  it('keeps actual pairing errors visible in the pairing status slot', () => {
    renderSyncPanel({
      syncStatus: { kind: 'error', message: 'Pairing failed: wrong pairing code.', errorClass: 'pairing' },
    })

    expect(screen.getByText('Pairing failed: wrong pairing code.')).toBeInTheDocument()
  })

  it('explains when local identity is not ready before pairing', () => {
    renderSyncPanel({
      syncDeviceIdentity: null,
      syncEvents: [ipadFound()],
      syncPairingCode: PAIRING_CODE,
    })

    openPair()
    expect(pairDialog().getByRole('button', { name: /^Pair$/i })).toBeDisabled()
    expect(pairDialog().getByRole('list', { name: 'Pair unavailable reasons' })).toHaveTextContent('This device identity is still loading.')
  })

  it('pairs a typed code with an identity missing its sync key once the helper gives its keys', async () => {
    const sendSyncCommand = vi.fn()
    window.poutine = { getBluetoothDevicePublicKey: vi.fn(async () => ({ publicKey: 'helper-public-key', syncKeyAgreementPublicKey: 'helper-sync-key' })) } as unknown as PlatformApi
    renderSyncPanel({
      sendSyncCommand,
      syncDeviceIdentity: { deviceId: 'macbook_alex', deviceName: "Alex's MacBook", publicKey: 'mac-public-key' },
      syncEvents: [ipadFound()],
      syncPairingCode: PAIRING_CODE,
    })

    openPair()
    fireEvent.click(pairDialog().getByRole('button', { name: /^Pair$/i }))

    await waitFor(() => expect(sendSyncCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'pair', localDeviceId: 'macbook_alex' })))
  })

  it('merges later discovered device events into earlier rows and keeps public keys', () => {
    expect(mergeDiscoveredDevices([
      { kind: 'device_found', device: { id: 'ipad_alex', name: 'iPad' } },
      { kind: 'device_found', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
      { kind: 'device_found', device: { id: 'ipad_alex', name: '' } },
    ])).toEqual([
      { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' },
    ])
  })

  it('upgrades a provisional peripheral discovery when the real device id arrives', () => {
    expect(mergeDiscoveredDevices([
      { kind: 'device_found', device: { id: 'B34B37C5-8F6B-43C8-A247-1E9ED9F1E105', peripheralId: 'B34B37C5-8F6B-43C8-A247-1E9ED9F1E105', name: 'Poutine Device' } },
      { kind: 'device_found', device: { id: 'ipad_alex', peripheralId: 'B34B37C5-8F6B-43C8-A247-1E9ED9F1E105', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
    ])).toEqual([
      { id: 'ipad_alex', peripheralId: 'B34B37C5-8F6B-43C8-A247-1E9ED9F1E105', name: "Alex's iPad", publicKey: 'ipad-public-key' },
    ])
  })

  it('drops stale discovered devices after the pairing session ttl', () => {
    expect(mergeDiscoveredDevices([
      { kind: 'device_found', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
      { kind: 'progress', receivedAt: '2026-06-01T12:03:01Z', message: 'Still scanning.' },
    ])).toEqual([])
  })

  it('removes discovered pairing sessions when the peer pairs successfully', () => {
    expect(mergeDiscoveredDevices([
      { kind: 'device_found', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
      { kind: 'paired', receivedAt: '2026-06-01T12:01:00Z', message: "Paired with Alex's iPad.", device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', pairingSessionId: 'session_1', syncKeyAgreementPublicKey: 'ipad-sync-key' } },
    ])).toEqual([])

    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'device_found', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
        { kind: 'paired', receivedAt: '2026-06-01T12:01:00Z', message: "Paired with Alex's iPad.", device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', pairingSessionId: 'session_1', syncKeyAgreementPublicKey: 'ipad-sync-key' } },
      ],
      syncPairingCode: PAIRING_CODE,
    })

    // The peer now appears as a paired row (Sync/Unpair), not a pairable one.
    const row = deviceRow("Alex's iPad")
    expect(row.getByRole('button', { name: /^Sync$/i })).toBeInTheDocument()
    expect(row.getByRole('button', { name: /^Unpair$/i })).toBeInTheDocument()
    expect(row.queryByRole('button', { name: /^Pair$/i })).not.toBeInTheDocument()
  })

  it('does not allow pairing against an expired discovered session', () => {
    renderSyncPanel({
      syncEvents: [
        { kind: 'device_found', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
        { kind: 'pairing_expired', receivedAt: '2026-06-01T12:01:00Z', message: 'Pairing code expired.', device: { id: 'session_1', name: 'session_1', pairingSessionId: 'session_1' } },
      ],
      syncPairingCode: PAIRING_CODE,
    })

    // The expired session drops the device from nearby: no pairable row at all.
    const row = queryDeviceRow("Alex's iPad")
    expect(row ? within(row).queryByRole('button', { name: /^Pair$/i }) : null).toBeNull()
  })

  it('filters provisional discoveries without public keys out of the selectable device lists', () => {
    renderSyncPanel({
      syncEvents: [
        { kind: 'device_found', device: { id: 'B34B37C5-8F6B-43C8-A247-1E9ED9F1E105', name: 'Poutine Device' } },
        { kind: 'device_found', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
      ],
    })

    // Both are listed; a row never carries a Pair action (pairing is by typed code).
    expect(queryDeviceRow('Poutine Device')).not.toBeNull()
    expect(deviceRow("Alex's iPad").queryByRole('button', { name: /^Pair$/i })).not.toBeInTheDocument()
  })

  it('removes stale discovered devices when native reports the peer unavailable', () => {
    renderSyncPanel({
      syncEvents: [
        { kind: 'device_found', device: { id: 'ipad_alex', peripheralId: 'peripheral_1', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
        { kind: 'device_lost', device: { id: 'ipad_alex', peripheralId: 'peripheral_1', name: "Alex's iPad" } },
      ],
    })

    // The lost device is gone from nearby and there are no other devices.
    expect(queryDeviceRow("Alex's iPad")).toBeNull()
    expect(screen.queryByRole('list', { name: 'Devices' })).not.toBeInTheDocument()
  })

  it('keeps paired events out of the nearby pairable device list', () => {
    expect(mergeDiscoveredDevices([
      { kind: 'paired', message: 'Paired with iPhone', device: { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key' } },
    ])).toEqual([])
    expect(mergePairedDevices([
      { kind: 'paired', message: 'Paired with iPhone', device: { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key' } },
    ])).toEqual([
      { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key' },
    ])

    renderSyncPanel({
      syncEvents: [
        { kind: 'paired', message: 'Paired with iPhone', device: { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key' } },
      ],
      syncPairingCode: PAIRING_CODE,
    })

    // A bare paired event is neither a pairable nearby row nor a Keychain paired row.
    const row = queryDeviceRow("Alex's iPhone")
    expect(row ? within(row).queryByRole('button', { name: /^Pair$/i }) : null).toBeNull()
    expect(screen.getAllByText('Paired with iPhone').filter((node) => node.classList.contains('sync-pair-status'))).toHaveLength(1)
  })

  it('uses sync peer events as paired-device reachability without adding pairing targets', () => {
    const reachableIds = reachablePairedDeviceIdsFromEvents([
      { kind: 'sync_peer_found', receivedAt: '2026-06-01T12:00:00Z', message: "Alex's iPad is nearby.", device: { id: 'ipad_alex', name: "Alex's iPad" } },
    ], Date.parse('2026-06-01T12:00:01Z'))
    expect(reachableIds.has('ipad_alex')).toBe(true)
    expect(mergeDiscoveredDevices([
      { kind: 'sync_peer_found', receivedAt: '2026-06-01T12:00:00Z', message: "Alex's iPad is nearby.", device: { id: 'ipad_alex', name: "Alex's iPad" } },
    ])).toEqual([])

    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'sync_peer_found', receivedAt: new Date().toISOString(), message: "Alex's iPad is nearby.", device: { id: 'ipad_alex', name: "Alex's iPad" } },
      ],
    })

    const row = deviceRow("Alex's iPad")
    expect(row.getByText(/Reachable/)).toBeInTheDocument()
    expect(row.queryByRole('button', { name: /^Pair$/i })).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: /^Sync$/i })).toBeEnabled()
  })

  it('does not keep a paired device reachable forever from an old sync peer event', () => {
    expect(reachablePairedDeviceIdsFromEvents([
      { kind: 'sync_peer_found', receivedAt: '2026-06-01T12:00:00Z', message: "Alex's iPad is nearby.", device: { id: 'ipad_alex', name: "Alex's iPad" } },
      { kind: 'progress', receivedAt: '2026-06-01T12:03:01Z', message: 'Still scanning.' },
    ], Date.parse('2026-06-01T12:03:01Z')).has('ipad_alex')).toBe(false)

    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'sync_peer_found', receivedAt: '2026-06-01T12:00:00Z', message: "Alex's iPad is nearby.", device: { id: 'ipad_alex', name: "Alex's iPad" } },
        { kind: 'progress', receivedAt: '2026-06-01T12:03:01Z', message: 'Still scanning.' },
      ],
    })

    const row = deviceRow("Alex's iPad")
    expect(row.getByText(/Not reachable/)).toBeInTheDocument()
    expect(row.getByRole('button', { name: /^Sync$/i })).toBeEnabled()
    expect(row.getByRole('button', { name: /^Unpair$/i })).toBeEnabled()
  })

  it('clears paired-device reachability after a sync transport error for that device', () => {
    const events: TimestampedSyncEvent[] = [
      { kind: 'sync_peer_found', receivedAt: '2026-06-01T12:00:00Z', message: "Alex's iPad is nearby.", device: { id: 'ipad_alex', name: "Alex's iPad" } },
      { kind: 'sync_transport_error', receivedAt: '2026-06-01T12:00:01Z', message: "Alex's iPad sync transport failed.", device: { id: 'ipad_alex', name: "Alex's iPad" } },
    ]

    expect(reachablePairedDeviceIdsFromEvents(events, Date.parse('2026-06-01T12:00:02Z')).has('ipad_alex')).toBe(false)

    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: events,
    })

    expect(screen.getByRole('button', { name: /^Sync$/i })).toBeEnabled()
    expect(screen.queryByRole('list', { name: 'Sync unavailable reasons' })).not.toBeInTheDocument()
  })

  it('keeps paired device selection independent from nearby pairing selection', () => {
    const sendSyncCommand = vi.fn()
    renderSyncPanel({
      syncEvents: [
        { kind: 'device_found', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
        { kind: 'device_found', device: { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key' } },
        { kind: 'sync_peer_found', device: { id: 'iphone_alex', name: "Alex's iPhone" } },
      ],
      pairedDeviceList: [{ id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key', keyAgreementPublicKey: 'iphone-sync-key' }],
      syncPairingCode: PAIRING_CODE,
      sendSyncCommand,
    })

    // The paired iPhone has its own Sync action; a nearby row has no Pair action.
    expect(deviceRow("Alex's iPad").queryByRole('button', { name: /^Pair$/i })).not.toBeInTheDocument()

    fireEvent.click(deviceRow("Alex's iPhone").getByRole('button', { name: /^Sync$/i }))
    expect(sendSyncCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'sync',
      deviceId: 'iphone_alex',
    }))
    expect(at(sendSyncCommand.mock.calls, 0)[0]).not.toHaveProperty('localHeads')
  })

  it('does not fall back to a different paired device after the selected paired device disappears', () => {
    const sendSyncCommand = vi.fn()
    const { rerender, props } = renderSyncPanel({
      pairedDeviceList: [
        { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' },
        { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key', keyAgreementPublicKey: 'iphone-sync-key' },
      ],
      sendSyncCommand,
    })

    // Both paired devices start with their own per-row actions.
    expect(deviceRow("Alex's iPad").getByRole('button', { name: /^Sync$/i })).toBeInTheDocument()
    expect(deviceRow("Alex's iPhone").getByRole('button', { name: /^Sync$/i })).toBeInTheDocument()

    rerender(<SyncPanel
      {...props}
      pairedDeviceList={[{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }]}
      sendSyncCommand={sendSyncCommand}
    />)

    // The removed device has no row; the remaining one keeps its own actions.
    expect(queryDeviceRow("Alex's iPhone")).toBeNull()
    const ipadRow = deviceRow("Alex's iPad")
    expect(ipadRow.getByRole('button', { name: /^Sync$/i })).toBeInTheDocument()
    expect(ipadRow.getByRole('button', { name: /^Unpair$/i })).toBeInTheDocument()

    fireEvent.click(ipadRow.getByRole('button', { name: /^Sync$/i }))
    expect(sendSyncCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'sync',
      deviceId: 'ipad_alex',
    }))
  })

  it('shows paired devices as nearby when a current sync peer event exists', () => {
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'sync_peer_found', receivedAt: new Date().toISOString(), device: { id: 'ipad_alex', name: "Alex's iPad" } },
      ],
    })

    expect(deviceRow("Alex's iPad").getByText(/Reachable/)).toBeInTheDocument()
  })

  it('builds inspectable sync diagnostics from paired devices and native events', () => {
    const events: TimestampedSyncEvent[] = [
      { kind: 'sync_transport_started', receivedAt: '2026-06-01T12:00:00Z', message: 'Transport started' },
      { kind: 'sync_peer_connected', receivedAt: '2026-06-01T12:00:05Z', device: { id: 'ipad_alex', name: "Alex's iPad" }, message: 'Connected' },
      { kind: 'heads', receivedAt: '2026-06-01T12:00:10Z', device: { id: 'ipad_alex', name: "Alex's iPad" }, message: 'Exchanged heads' },
      { kind: 'sync_transport_error', receivedAt: '2026-06-01T12:00:40Z', device: { id: 'ipad_alex', name: "Alex's iPad" }, errorCode: 'corebluetooth_timeout', message: 'Native timeout' },
      { kind: 'progress', receivedAt: '2026-06-01T12:00:41Z', message: 'native log line' },
    ]
    const reachableIds = reachablePairedDeviceIdsFromEvents(events)

    const model = buildSyncDiagnosticsModel({
      events,
      pairedDevices: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      reachableDeviceIds: reachableIds,
      status: { kind: 'error', message: 'Native timeout' },
    })

    expect(model.pairedDeviceRows).toEqual([expect.objectContaining({ id: 'ipad_alex', reachable: false })])
    expect(model.reachableDeviceRows).toEqual([])
    expect(model.transportState).toBe('error: Native timeout')
    expect(model.lastHandshake).toContain("Exchanged heads with Alex's iPad.")
    expect(model.lastError).toContain('corebluetooth_timeout')
    expect(model.nativeLogs.map((event) => event.message)).toEqual(['native log line', 'Native timeout'])
  })

  it('shows paired devices in the list and sync activity in the Sync Events log', () => {
    renderSyncPanel({
      pairedDeviceList: [
        { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' },
        { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'iphone-public-key', keyAgreementPublicKey: 'iphone-sync-key' },
      ],
      syncStatus: { kind: 'progress', message: 'Syncing with Alex\'s iPad...' },
      syncEvents: [
        { kind: 'sync_peer_connected', receivedAt: '2026-06-01T12:00:05Z', device: { id: 'ipad_alex', name: "Alex's iPad" }, message: 'Connected' },
        { kind: 'error', receivedAt: '2026-06-01T12:00:40Z', errorCode: 'native_error', message: 'Native helper failed' },
      ],
    })

    // The separate "Sync Diagnostics" section is gone (duplicative with the
    // Sync Events log); paired devices appear in the unified Devices list.
    expect(screen.queryByRole('heading', { name: 'Sync Diagnostics' })).not.toBeInTheDocument()
    const list = deviceList()
    expect(list).toHaveTextContent("Alex's iPad")
    expect(list).toHaveTextContent("Alex's iPhone")
    // Sync activity (including the native error) is surfaced in the Sync Events log.
    const events = screen.getByRole('list', { name: 'Events' })
    expect(events).toHaveTextContent("Alex's iPad connected for sync.")
    expect(events).toHaveTextContent('Sync failed: Native helper failed.')
  })

  it('shows paired devices as not reachable without a matching current sync peer event', () => {
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
    })

    expect(deviceRow("Alex's iPad").getByText(/Not reachable/)).toBeInTheDocument()
  })

  it('allows Sync to initiate connection when the selected paired device is not yet reachable', () => {
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
    })

    expect(screen.getByRole('button', { name: /^Sync$/i })).toBeEnabled()
    expect(screen.queryByRole('list', { name: 'Sync unavailable reasons' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Unpair$/i })).toBeEnabled()
  })

  it('starts sync with the selected paired device name for useful status messages', () => {
    const sendSyncCommand = vi.fn()
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      sendSyncCommand,
    })

    fireEvent.click(screen.getByRole('button', { name: /^Sync$/i }))

    expect(sendSyncCommand).toHaveBeenCalledWith({
      command: 'sync',
      deviceId: 'ipad_alex',
      deviceName: "Alex's iPad",
    })
  })

  it('marks the tapped device sync button with the syncing motion class while sync is active', async () => {
    const sendSyncCommand = vi.fn()
    const { rerender, props } = renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      sendSyncCommand,
    })

    fireEvent.click(screen.getByRole('button', { name: /^Sync$/i }))
    await waitFor(() => expect(sendSyncCommand).toHaveBeenCalledWith({
      command: 'sync',
      deviceId: 'ipad_alex',
      deviceName: "Alex's iPad",
    }))
    rerender(
      <SyncPanel
        {...props}
        syncStatus={{ kind: 'progress', message: "Syncing with Alex's iPad...", phase: 'syncing' }}
        sendSyncCommand={sendSyncCommand}
      />,
    )

    expect(screen.getByRole('button', { name: /^Syncing…$/i })).toHaveClass('is-syncing')
  })

  it('enables Sync for paired reachable devices', () => {
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'sync_peer_connected', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad" } },
      ],
    })

    expect(screen.getByRole('button', { name: /^Sync$/i })).toBeEnabled()
  })

  it('disables Sync while a sync command is connecting', () => {
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'sync_peer_connected', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad" } },
      ],
      syncStatus: { kind: 'progress', message: 'Connecting...', phase: 'syncing' },
    })

    const syncButton = deviceRow("Alex's iPad").getByRole('button', { name: /^Sync$/i })
    expect(syncButton).toBeDisabled()
    expect(syncButton).toHaveAttribute('title', 'Sync is already running.')
  })

  it('keeps Sync enabled during paired-device reachability scanning', () => {
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'sync_peer_connected', receivedAt: '2026-06-01T12:00:00Z', device: { id: 'ipad_alex', name: "Alex's iPad" } },
      ],
      syncStatus: { kind: 'progress', message: 'Sync reachability is active. Keep paired devices nearby and open.' },
    })

    expect(screen.getByRole('button', { name: /^Sync$/i })).toBeEnabled()
  })

  it('disables Sync until the local Bluetooth identity is loaded', () => {
    renderSyncPanel({
      syncDeviceIdentity: null,
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
    })

    const row = deviceRow("Alex's iPad")
    const syncButton = row.getByRole('button', { name: /^Sync$/i })
    expect(syncButton).toBeDisabled()
    expect(syncButton).toHaveAttribute('title', 'This device identity is still loading.')
    expect(row.getByRole('button', { name: /^Unpair$/i })).toBeEnabled()
  })

  it('keeps Sync on when the local identity has no sync key yet (the helper holds its own)', () => {
    renderSyncPanel({
      syncDeviceIdentity: { deviceId: 'macbook_alex', deviceName: "Alex's MacBook", publicKey: 'mac-public-key' },
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
    })

    expect(deviceRow("Alex's iPad").getByRole('button', { name: /^Sync$/i })).toBeEnabled()
  })

  it('schedules a paired-device refresh when the Sync panel mounts', async () => {
    const schedulePairedDevicesRefresh = vi.fn()
    renderSyncPanel({ schedulePairedDevicesRefresh })

    await waitFor(() => expect(schedulePairedDevicesRefresh).toHaveBeenCalledTimes(1))
  })

  it('shows paired-device refresh status', () => {
    renderSyncPanel({ pairedDevicesStatus: { kind: 'refreshing' } })

    expect(screen.getByText('Refreshing paired devices…')).toBeInTheDocument()
  })

  it('explains paired-device load failures inside the paired-device area', () => {
    renderSyncPanel({ pairedDevicesStatus: { kind: 'error', message: 'Unable to load paired devices.' } })

    expect(screen.getByText('Paired devices could not be loaded from Keychain. Unlock the device or reopen the app.')).toBeInTheDocument()
  })

  it('merges paired devices from persisted state', () => {
    expect(mergePairedDeviceList([
      { id: 'ipad_alex', name: 'iPad', publicKey: '', keyAgreementPublicKey: '' },
      { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' },
      { id: 'iphone_alex', name: "Alex's iPhone", publicKey: '', keyAgreementPublicKey: '' },
    ])).toEqual([
      { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' },
    ])
  })

  it('pairs by the typed code with the local identity only', () => {
    vi.stubGlobal('crypto', {
      subtle: {
        generateKey: vi.fn(async () => ({ publicKey: {} })),
        exportKey: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
      },
      randomUUID: vi.fn(() => 'local_second_device_session'),
      getRandomValues: vi.fn((bytes: Uint8Array) => bytes.fill(7)),
    })
    const sendSyncCommand = vi.fn()
    renderSyncPanel({
      syncEvents: [{ kind: 'device_found', device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } }],
      syncPairingCode: PAIRING_CODE,
      sendSyncCommand,
    })

    openPair()
    fireEvent.click(pairDialog().getByRole('button', { name: /^Pair$/i }))

    // Native finds the advertiser by the locator the code derives: the command names
    // no device and carries the typed code only.
    expect(sendSyncCommand).toHaveBeenCalledWith({
      command: 'pair',
      pairingCode: PAIRING_CODE,
      localDeviceId: 'macbook_alex',
      localDeviceName: "Alex's MacBook",
    })
    expect(JSON.stringify(at(sendSyncCommand.mock.calls, 0)[0])).not.toContain('local_second_device_session')
  })

  it('does not show sync reachability status in the pairing card', () => {
    renderSyncPanel({
      syncStatus: { kind: 'progress', message: "Alex's iPad is connected for sync." },
    })

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('does not show sync completion status in the pairing card', () => {
    renderSyncPanel({
      syncStatus: { kind: 'success', message: "Received and applied changes from Alex's iPad." },
    })

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps paired fallback status styled as success during unrelated sync status', () => {
    renderSyncPanel({
      syncEvents: [
        { kind: 'paired', message: "Paired with Alex's iPad", device: { id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key' } },
      ],
      syncStatus: { kind: 'progress', message: "Alex's iPad is connected for sync." },
    })

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent("Paired with Alex's iPad")
    expect(status).toHaveClass('sync-pair-status-success')
    expect(status).not.toHaveClass('sync-pair-status-progress')
  })

  it('shows the no-events text outside the events list, not as a non-item child of it (UXIPHONE, axe list)', () => {
    renderSyncPanel({ syncEvents: [] })
    expect(screen.queryByRole('list', { name: 'Events' })).not.toBeInTheDocument()
  })

  it('renders sync events newest first as a single-column local timestamp and description list', () => {
    renderSyncPanel({
      syncEvents: [
        { kind: 'progress', status: 'Oldest progress event', receivedAt: '2026-06-01T12:34:56Z' },
        { kind: 'paired', message: 'Paired with iPad', receivedAt: '2026-06-01T12:35:07Z' },
        { kind: 'device_found', device: { id: 'ipad_alex', name: 'Newest discovery timestamp', lastSeenAt: '2026-06-01T12:36:00Z' } },
      ],
    })

    const list = screen.getByRole('list', { name: 'Events' })
    const rows = within(list).getAllByRole('listitem')
    expect(list).toHaveClass('sync-event-list')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent(/·\s*Found Newest discovery timestamp\./)
    expect(rows[1]).toHaveTextContent(/·\s*Paired with iPad\./)
    expect(rows[2]).toHaveTextContent(/·\s*Oldest progress event\./)
    expect(within(list).queryByText('progress')).not.toBeInTheDocument()
    expect(screen.getAllByText('Paired with iPad').filter((node) => node.classList.contains('sync-pair-status'))).toHaveLength(1)
  })

  it('uses timestamps before received order when rendering sync events', () => {
    renderSyncPanel({
      syncEvents: [
        { kind: 'progress', message: 'newer timestamp lower receive order', receivedAt: '2026-06-01T12:01:00Z', receivedOrder: 1 },
        { kind: 'progress', message: 'older timestamp higher receive order', receivedAt: '2026-06-01T12:00:00Z', receivedOrder: 2 },
      ],
    })

    const rows = within(screen.getByRole('list', { name: 'Events' })).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('newer timestamp lower receive order')
    expect(rows[1]).toHaveTextContent('older timestamp higher receive order')
  })

  it('renders sync events newest first when timestamps are missing or equal', () => {
    renderSyncPanel({
      syncEvents: [
        { kind: 'progress', message: 'old missing timestamp', receivedOrder: 1 },
        { kind: 'progress', message: 'new missing timestamp', receivedOrder: 2 },
        { kind: 'progress', message: 'old same timestamp', receivedAt: '2026-06-01T12:35:07', receivedOrder: 3 },
        { kind: 'progress', message: 'new same timestamp', receivedAt: '2026-06-01T12:35:07', receivedOrder: 4 },
      ],
    })

    const rows = within(screen.getByRole('list', { name: 'Events' })).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining('new same timestamp'),
      expect.stringContaining('old same timestamp'),
      expect.stringContaining('new missing timestamp'),
      expect.stringContaining('old missing timestamp'),
    ]))
    expect(rows[0]).toHaveTextContent('new same timestamp')
    expect(rows[1]).toHaveTextContent('old same timestamp')
    expect(rows[2]).toHaveTextContent('new missing timestamp')
    expect(rows[3]).toHaveTextContent('old missing timestamp')
  })

  it('keeps newest sync event rows stable when events share the same millisecond', () => {
    const { rerender, props } = renderSyncPanel({
      syncEvents: [
        { kind: 'progress', message: 'first event', receivedAt: '2026-06-01T12:35:07.001Z', receivedOrder: 1 },
      ],
    })

    rerender(<SyncPanel
      {...props}
      syncEvents={[
        { kind: 'progress', message: 'second event', receivedAt: '2026-06-01T12:35:07.001Z', receivedOrder: 2 },
        { kind: 'progress', message: 'first event', receivedAt: '2026-06-01T12:35:07.001Z', receivedOrder: 1 },
      ]}
    />)

    const rows = within(screen.getByRole('list', { name: 'Events' })).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('second event')
    expect(rows[1]).toHaveTextContent('first event')
  })

  it('renders only the 100 most recent sync events', () => {
    const events = Array.from({ length: 105 }, (_, index) => ({
      kind: 'progress' as const,
      message: `Event ${index}`,
      receivedAt: `2026-06-01T12:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`,
    }))

    renderSyncPanel({ syncEvents: events })

    const rows = within(screen.getByRole('list', { name: 'Events' })).getAllByRole('listitem')
    expect(rows).toHaveLength(100)
    expect(rows[0]).toHaveTextContent('Event 104')
    expect(rows.at(-1)).toHaveTextContent('Event 5')
    expect(screen.queryByText(/Event 4$/)).not.toBeInTheDocument()
  })

  // One inbox listing plus the host methods a test needs, then the panel.
  function renderInbox(inbox: { heldDeletions: unknown[]; conflicts: unknown[] }, host: Record<string, unknown>) {
    window.poutine = { listSyncConflicts: vi.fn(async () => inbox), onSyncConflictEvent: vi.fn(() => () => undefined), ...host } as unknown as PlatformApi
    renderSyncPanel()
  }

  it('shows a held mass deletion and applies it after a confirm, or keeps the files (Y2)', async () => {
    const resolveHeldSyncDeletion = vi.fn(async () => ({ removed: ['note/a.md'] }))
    const confirmDestructive = vi.fn(async () => ({ confirmed: true }))
    const hold = { id: 'ipad_alex', device: 'ipad_alex', files: { 'note/a.md': 'd1', 'note/b.md': 'd2' }, vaultFileCount: 12, heldAt: '2026-06-01T12:00:00.000Z' }
    renderInbox({ heldDeletions: [hold], conflicts: [] }, { resolveHeldSyncDeletion, confirmDestructive })

    expect(await screen.findByText('ipad_alex deleted 2 of 12 files')).toBeInTheDocument()
    expect(screen.getByText('note/b.md')).toBeInTheDocument()
    expect(screen.queryByText('No sync conflicts.')).not.toBeInTheDocument()
    for (const [button, decision] of [['Apply deletions', 'apply'], ['Keep mine', 'keep']]) {
      fireEvent.click(screen.getByRole('button', { name: button }))
      await waitFor(() => expect(resolveHeldSyncDeletion).toHaveBeenCalledWith({ root: '/vault', id: 'ipad_alex', decision }))
    }
    expect(confirmDestructive).toHaveBeenCalledTimes(1)
    expect(confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({ title: 'Apply deletions?', confirmTitle: 'Apply deletions' }))
  })

  it('lists a history this device kept and asks about it again from the Sync panel (SY6, L963)', async () => {
    const resolveUnrelatedSyncHistory = vi.fn(async () => undefined)
    const kept = { id: 'ipad_alex', device: 'ipad_alex', deviceName: 'Alex iPad', localHead: 'a', incomingHead: 'b', incomingRoots: ['r'], cause: 'startedOver', askedAt: '2026-06-01T12:00:00.000Z', declined: true }
    const open = { ...kept, id: 'pc_alex', deviceName: 'Alex PC', declined: false }
    renderInbox({ heldDeletions: [], conflicts: [], unrelatedHistories: [kept, open] } as never, { resolveUnrelatedSyncHistory })

    expect(await screen.findByText("You kept this device's history over Alex iPad's")).toBeInTheDocument()
    expect(screen.queryByText(/Alex PC/)).not.toBeInTheDocument()
    expect(screen.queryByText('No sync conflicts.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }))
    await waitFor(() => expect(resolveUnrelatedSyncHistory).toHaveBeenCalledWith({ root: '/vault', id: 'ipad_alex', decision: 'askAgain' }))
  })

  it.each([
    { field: '', pendingFields: [] as string[], absent: 'Deleted' },
    { field: 'title', pendingFields: ['title'], absent: 'Removed' },
  ])('shows a side with no value for field "$field" as "$absent on <device>" and keeps it without sending a value (Y3)', async ({ field, pendingFields, absent }) => {
    const resolveSyncConflictGroup = vi.fn(async () => ({ ok: true as const }))
    renderInbox({ heldDeletions: [], conflicts: [titleConflict({ pendingFields, fieldChanges: [{ field, localValue: 'mine', deleted: 'remote' }] })] }, { resolveSyncConflictGroup })

    fireEvent.click(await screen.findByRole('button', { name: /^Resolve/ }))
    expect(await screen.findByText(`${absent} on Alex's iPad`)).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Restore/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(`Keep ${absent.toLowerCase()}`) }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(resolveSyncConflictGroup).toHaveBeenCalledWith({ root: '/vault', resolutions: [{ id: 'ipad_alex:task/shared.toml#title', decision: 'keepRemote' }] }))
  })

  it.each([
    ['Restore', 'keepRemote'],
    ['Discard', 'keepLocal'],
  ])('settles a dropped-fields entry with %s (%s), showing only the removed lines (SD5, D4)', async (button, decision) => {
    const resolveSyncConflictGroup = vi.fn(async () => ({ ok: true as const }))
    const conflict = titleConflict({
      id: 'dropped-fields:task/shared.toml', device: "Fields Poutine doesn't use were removed", entryKind: 'dropped-fields', pendingFields: [],
      fieldChanges: [{ field: '', localValue: 'id = "task_a"\nname = "A"\n', remoteValue: 'id = "task_a"\nname = "A"\npronouns = "they"\n' }],
    })
    renderInbox({ heldDeletions: [], conflicts: [conflict] }, { resolveSyncConflictGroup })

    fireEvent.click(await screen.findByRole('button', { name: /^Resolve/ }))
    expect(await screen.findByLabelText('Removed lines')).toHaveTextContent(/^pronouns = "they"$/u)
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument()
    expect(screen.queryAllByRole('radio')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: button }))
    await waitFor(() => expect(resolveSyncConflictGroup).toHaveBeenCalledWith({ root: '/vault', resolutions: [{ id: 'dropped-fields:task/shared.toml', decision }] }))
  })

  // SY1: a real binary file on both sides is shown by its size, never decoded into a text box,
  // and keeping a side sends no value (the host writes that side's raw bytes).
  it('shows a binary side by its size and keeps it without decoding it', async () => {
    const png = (tag: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xff, 0xfe, tag, 0x00])
    const side = (bytes: Buffer) => ({ blobOid: execFileSync(gitBin, ['hash-object', '--stdin'], { input: bytes, encoding: 'utf8' }).trim(), size: bytes.length, binary: true, deleted: false })
    const resolveSyncConflictGroup = vi.fn(async () => ({ ok: true as const }))
    const conflict = titleConflict({ id: 'ipad_alex:attachment/photo.png', objectPath: 'attachment/photo.png', pendingFields: [], beforeRestore: true, fieldChanges: [{ field: '', localSide: side(png(0xa)), remoteSide: side(png(0xb)) }] })
    renderInbox({ heldDeletions: [], conflicts: [conflict] }, { resolveSyncConflictGroup })

    expect(await screen.findByText(/From before restore/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Resolve/ }))
    expect(await screen.findAllByText('Binary file · 16 bytes')).toHaveLength(2)
    expect(screen.queryAllByLabelText(/device value for|iPad value for/)).toEqual([])
    fireEvent.click(screen.getByRole('radio', { name: /Alex's iPad/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(resolveSyncConflictGroup).toHaveBeenCalledWith({ root: '/vault', resolutions: [{ id: 'ipad_alex:attachment/photo.png', decision: 'keepRemote' }] }))
  })

  it('opens the per-object resolve dialog and applies a per-field choice via resolveConflictGroup', async () => {
    const listSyncConflicts = vi.fn(async () => ({
      heldDeletions: [], conflicts: [titleConflict()],
    }))
    const resolveSyncConflictGroup = vi.fn(async () => ({ ok: true as const }))
    const objectGitHistory = vi.fn(async () => ({ ok: true as const, entries: [{ revision: 'r2', shortRevision: 'r2', committedAt: new Date().toISOString(), subject: '', relativePath: 'task/shared.toml' }, { revision: 'r1', shortRevision: 'r1', committedAt: '', subject: '', relativePath: 'task/shared.toml' }], hasMore: false }))
    const restoreObjectGitVersion = vi.fn(async () => ({ ok: true as const, content: '' }))
    const openEditableRawFilePanel = vi.fn()
    window.poutine = {
      listSyncConflicts,
      resolveSyncConflictGroup,
      objectGitHistory,
      restoreObjectGitVersion,
      onSyncConflictEvent: vi.fn(() => () => undefined),
    } as unknown as PlatformApi

    renderSyncPanel({ openEditableRawFilePanel })

    await screen.findByText('task/shared.toml')
    expect(screen.getByText('Resolve these conflicts, then run Sync again.')).toBeInTheDocument()
    expect(screen.getByText(/Alex's iPad · 1 field in conflict/)).toBeInTheDocument()

    // Open the single per-object resolve dialog.
    fireEvent.click(screen.getByRole('button', { name: /^Resolve/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Resolve task/shared.toml' })
    expect(dialog).toBeInTheDocument()
    expect(dialog).toHaveClass('motion-modal-frame')
    expect(dialog.closest('.motion-modal-backdrop')).toHaveAttribute('data-motion-state', 'entered')
    expect(screen.getByText('Title')).toBeInTheDocument()

    // Switch the field to the remote ("Alex's iPad") side, then Apply.
    fireEvent.click(screen.getByRole('radio', { name: /Alex's iPad/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(resolveSyncConflictGroup).toHaveBeenCalledWith({
      root: '/vault',
      resolutions: [{ id: 'ipad_alex:task/shared.toml#title', decision: 'keepRemote' }],
    }))

    // Undo (A3): banner appears; undo restores the version before the resolution. The git
    // history/restore APIs take an ABSOLUTE path (the Electron main validates it against the
    // trusted vault root), so the relative object path is joined to the vault root.
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(restoreObjectGitVersion).toHaveBeenCalledWith('/vault', '/vault/task/shared.toml', 'r1'))
    expect(objectGitHistory).toHaveBeenCalledWith('/vault', '/vault/task/shared.toml')
  })

  it('sends a user-edited value when keeping a side in the resolve dialog', async () => {
    const listSyncConflicts = vi.fn(async () => ({
      heldDeletions: [], conflicts: [titleConflict()],
    }))
    const resolveSyncConflictGroup = vi.fn(async () => ({ ok: true as const }))
    window.poutine = {
      listSyncConflicts,
      resolveSyncConflictGroup,
      onSyncConflictEvent: vi.fn(() => () => undefined),
    } as unknown as PlatformApi

    renderSyncPanel({})
    await screen.findByText('task/shared.toml')
    fireEvent.click(screen.getByRole('button', { name: /^Resolve/ }))
    await screen.findByRole('dialog', { name: 'Resolve task/shared.toml' })

    // Edit the local ("This device") value, keep that side (default), Apply → the edited
    // value is sent verbatim.
    const localInput = screen.getByRole('textbox', { name: /This device value for Title/ })
    fireEvent.change(localInput, { target: { value: '"Merged title"' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(resolveSyncConflictGroup).toHaveBeenCalledWith({
      root: '/vault',
      resolutions: [{ id: 'ipad_alex:task/shared.toml#title', decision: 'keepLocal', value: '"Merged title"' }],
    }))
  })

  it('lists every mounted vault\'s conflicts and resolves and undoes each in its own vault', async () => {
    const listSyncConflicts = vi.fn(async ({ root }: { root: string }) => ({
      heldDeletions: [],
      conflicts: root === '/work' ? [titleConflict({ id: 'ipad_alex:task/work.toml#title', objectPath: 'task/work.toml' })] : [titleConflict()],
    }))
    const resolveSyncConflictGroup = vi.fn(async () => ({ ok: true as const }))
    const objectGitHistory = vi.fn(async () => ({ ok: true as const, entries: [{ revision: 'w2', shortRevision: 'w2', committedAt: new Date().toISOString(), subject: '', relativePath: 'task/work.toml' }, { revision: 'w1', shortRevision: 'w1', committedAt: '', subject: '', relativePath: 'task/work.toml' }], hasMore: false }))
    const restoreObjectGitVersion = vi.fn(async () => ({ ok: true as const, content: '' }))
    window.poutine = {
      listSyncConflicts,
      resolveSyncConflictGroup,
      objectGitHistory,
      restoreObjectGitVersion,
      onSyncConflictEvent: vi.fn(() => () => undefined),
    } as unknown as PlatformApi

    renderSyncPanel({ conflictVaults: [
      { vaultId: 'vault_home', name: 'Home', path: '/vault' },
      { vaultId: 'vault_work', name: 'Work', path: '/work' },
    ] })

    const work = await screen.findByRole('group', { name: 'Conflicts in Work' })
    expect(within(work).getByText('task/work.toml')).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Conflicts in Home' })).getByText('task/shared.toml')).toBeInTheDocument()
    expect(listSyncConflicts).toHaveBeenCalledWith({ root: '/vault' })
    expect(listSyncConflicts).toHaveBeenCalledWith({ root: '/work' })

    fireEvent.click(within(work).getByRole('button', { name: /^Resolve/ }))
    await screen.findByRole('dialog', { name: 'Resolve task/work.toml' })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(resolveSyncConflictGroup).toHaveBeenCalledWith({
      root: '/work',
      resolutions: [{ id: 'ipad_alex:task/work.toml#title', decision: 'keepLocal' }],
    }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(restoreObjectGitVersion).toHaveBeenCalledWith('/work', '/work/task/work.toml', 'w1'))
  })

  it('keeps showing the other vaults\' conflicts when one mounted vault\'s inbox cannot be read', async () => {
    const listSyncConflicts = vi.fn(async ({ root }: { root: string }) => {
      if (root === '/work') throw new Error('That vault is not mounted in this window.')
      return { heldDeletions: [], conflicts: [titleConflict()] }
    })
    window.poutine = { listSyncConflicts, onSyncConflictEvent: vi.fn(() => () => undefined) } as unknown as PlatformApi

    renderSyncPanel({ conflictVaults: [
      { vaultId: 'vault_home', name: 'Home', path: '/vault' },
      { vaultId: 'vault_work', name: 'Work', path: '/work' },
    ] })

    await screen.findByText('task/shared.toml')
    expect(screen.getByText('Conflict inbox of Work could not be loaded: That vault is not mounted in this window.')).toBeInTheDocument()
  })

  it('builds conflict explanations from field names when values are unavailable', () => {
    expect(buildSyncConflictExplanation({
      id: 'ipad_alex:task/shared.toml',
      objectPath: 'task/shared.toml',
      objectType: 'tasks',
      device: "Alex's iPad",
      autoMergedFields: ['dueDate'],
      pendingFields: ['title'],
      lifecycle: 'temporary',
      detectedAt: '2026-06-01T12:00:00.000Z',
    })).toMatchObject({
      localChangedFields: ['title'],
      remoteChangedFields: ['title', 'dueDate'],
      suggestedMerge: 'Keep auto-merged dueDate and choose values for title.',
      fieldChanges: [
        { field: 'title', localValue: 'Changed locally', remoteValue: 'Changed remotely', suggestedValue: 'Needs your choice' },
        { field: 'dueDate', localValue: 'Unchanged or already merged', remoteValue: 'Merged from remote', suggestedValue: 'Already merged' },
      ],
    })
  })

  it('refreshes the conflict inbox when a sync result reports conflicts', async () => {
    const listSyncConflicts = vi.fn()
      .mockResolvedValueOnce({ heldDeletions: [], conflicts: [] })
      .mockResolvedValueOnce({
        heldDeletions: [], conflicts: [{
          id: 'ipad_alex:task/shared.toml',
          objectPath: 'task/shared.toml',
          objectType: 'tasks',
          device: "Alex's iPad",
          autoMergedFields: [],
          pendingFields: ['title'],
          conflictCopyPath: '.poutine/sync/conflicts/ipad_tasks_shared.toml.json',
          lifecycle: 'temporary',
          detectedAt: '2026-06-01T12:00:00.000Z',
        }],
      })
    await renderAfterConflictSync(listSyncConflicts)

    await screen.findByText('task/shared.toml')
    expect(listSyncConflicts).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/Alex's iPad · 1 field in conflict/)).toBeInTheDocument()
  })

  it('does not report no conflicts when conflict inbox refresh fails after a conflict sync result', async () => {
    const listSyncConflicts = vi.fn()
      .mockResolvedValueOnce({ heldDeletions: [], conflicts: [] })
      .mockRejectedValueOnce(new Error('Conflict inbox is unavailable'))
    await renderAfterConflictSync(listSyncConflicts)

    await screen.findByText('Conflict inbox could not be loaded: Conflict inbox is unavailable')
    expect(screen.queryByText('No sync conflicts.')).not.toBeInTheDocument()
  })

  it('groups multiple per-field conflicts for one object and applies all as Local by default', async () => {
    const listSyncConflicts = vi.fn(async () => ({
      heldDeletions: [], conflicts: [
        {
          id: 'ipad_alex:task/shared.toml#title',
          objectPath: 'task/shared.toml', objectType: 'tasks', device: "Alex's iPad",
          autoMergedFields: [], pendingFields: ['title'],
          fieldChanges: [{ field: 'title', localValue: '"L title"', remoteValue: '"R title"' }],
          conflictCopyPath: '.poutine/sync/conflicts/ipad_tasks_shared.toml.title.json',
          lifecycle: 'temporary', detectedAt: '2026-06-01T12:00:00.000Z',
        },
        {
          id: 'ipad_alex:task/shared.toml#status',
          objectPath: 'task/shared.toml', objectType: 'tasks', device: "Alex's iPad",
          autoMergedFields: [], pendingFields: ['status'],
          fieldChanges: [{ field: 'status', localValue: '"Todo"', remoteValue: '"Done"' }],
          conflictCopyPath: '.poutine/sync/conflicts/ipad_tasks_shared.toml.status.json',
          lifecycle: 'temporary', detectedAt: '2026-06-01T12:00:00.000Z',
        },
      ],
    }))
    const resolveSyncConflictGroup = vi.fn(async () => ({ ok: true as const }))
    window.poutine = {
      listSyncConflicts,
      resolveSyncConflictGroup,
      onSyncConflictEvent: vi.fn(() => () => undefined),
    } as unknown as PlatformApi

    renderSyncPanel()

    // Two per-field entries collapse into ONE object row.
    await screen.findByText('task/shared.toml')
    expect(screen.getByText(/Alex's iPad · 2 fields in conflict/)).toBeInTheDocument()
    expect(screen.getAllByText('task/shared.toml')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: /^Resolve/ }))
    await screen.findByRole('dialog', { name: 'Resolve task/shared.toml' })
    // Both fields are listed (2 fields → 4 radios), and Apply keeps Local by default.
    expect(screen.getAllByRole('radio')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(resolveSyncConflictGroup).toHaveBeenCalledWith({
      root: '/vault',
      resolutions: [
        { id: 'ipad_alex:task/shared.toml#title', decision: 'keepLocal' },
        { id: 'ipad_alex:task/shared.toml#status', decision: 'keepLocal' },
      ],
    }))
  })

  it('formats sync event timestamps as 12-hour local time with milliseconds', () => {
    expect(syncEventTimestampLabel({ kind: 'ready', receivedAt: '2026-06-01T07:08:09.123' })).toBe('07:08:09.123 AM')
    expect(syncEventTimestampLabel({ kind: 'ready', receivedAt: '2026-06-01T19:08:09.000' })).toBe('07:08:09.000 PM')
    expect(syncEventDescription({ kind: 'progress', status: 'Sending bundle' })).toBe('Sending bundle.')
  })

  it('formats sync events as sentence-case actions with subjects and verbs', () => {
    const device = { id: 'ipad_alex', name: "Alex's iPad" }
    expect(syncEventDescription({ kind: 'sync_transport_started' })).toBe('Sync transport started.')
    expect(syncEventDescription({ kind: 'sync_peer_connected', device })).toBe("Alex's iPad connected for sync.")
    expect(syncEventDescription({ kind: 'heads', device })).toBe("Exchanged heads with Alex's iPad.")
    expect(syncEventDescription({ kind: 'sync_complete' })).toBe('Sync complete.')
    expect(syncEventDescription({ kind: 'sync_transport_error', message: 'Peer timeout' })).toBe('Sync transport failed: Peer timeout.')
    expect(syncEventDescription({ kind: 'device_found', device })).toBe("Found Alex's iPad.")
    expect(syncEventDescription({ kind: 'device_lost', device })).toBe("Lost contact with Alex's iPad.")
  })

  it('reports every missing Pair requirement', () => {
    expect(pairDisabledReasons('')).toEqual([PAIRING_CODE_ENTRY_REASON])
    expect(pairDisabledReasons(PAIRING_CODE)).toEqual([])
    expect(pairDisabledReasons(PAIRING_CODE, { deviceId: undefined, publicKey: undefined })).toEqual([
      'This device identity is still loading.',
    ])
    expect(pairDisabledReasons(PAIRING_CODE, { deviceId: 'macbook_alex', publicKey: 'mac-public-key' })).toEqual([])
  })

  it('reports every missing Sync requirement', () => {
    expect(syncDisabledReasons(undefined, identity)).toEqual([
      'Select a paired device.',
    ])
    expect(syncDisabledReasons({ id: 'ipad_alex' }, undefined)).toEqual([])
    expect(syncDisabledReasons({ id: 'ipad_alex' }, { deviceId: undefined, publicKey: undefined })).toEqual([
      'This device identity is still loading.',
    ])
    expect(syncDisabledReasons({ id: 'ipad_alex' }, { deviceId: 'macbook_alex', publicKey: 'mac-public-key' })).toEqual([])
    expect(syncDisabledReasons({ id: 'ipad_alex' }, identity, true)).toEqual([
      'Sync is already running.',
    ])
  })

  it('toggles the Paired and Reachable filters repeatedly without crashing', () => {
    // Regression: reading event.currentTarget.checked inside the setState
    // updater crashed on the next toggle because React nulls currentTarget
    // after the handler returns. The handler must read .checked synchronously.
    renderSyncPanel({
      pairedDeviceList: [{ id: 'ipad_alex', name: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key' }],
      syncEvents: [
        { kind: 'device_found', device: { id: 'iphone_alex', name: "Alex's iPhone", publicKey: 'k' } },
      ],
    })

    const paired = screen.getByRole('checkbox', { name: 'Paired' })
    const reachable = screen.getByRole('checkbox', { name: 'Reachable' })
    fireEvent.click(paired)
    fireEvent.click(paired)
    fireEvent.click(reachable)
    fireEvent.click(reachable)
    fireEvent.click(paired)

    expect(screen.getByRole('list', { name: 'Devices' })).toBeInTheDocument()
  })
})
