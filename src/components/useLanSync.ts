import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { readRawSetting, readSetting } from '../domain/settings/readSetting'
import { mapEntriesChange, queueAppSettingsPatch, queueAppSettingsEntries } from '../services/appSettingsPatch'
import { cryptoRandomUUID, type SyncDeviceIdentity } from '../app/syncDeviceIdentity'
import {
  autoLanSyncEnabledFromAppSettings,
  autoLanSyncSettingsPatch,
  autoLanSyncLastRunFromSettings,
  autoLanSyncStatus,
  type AutoLanSyncLastRunByDevice,
  type AutoLanSyncStatus,
} from '../app/lanAutoSyncCoordinator'
import {
  configureLanSync,
  flushVaultWritesBeforeSync,
  hasLanSyncCommandBridge,
  lanSyncCommandBridge,
  lanDeviceIdentityStore,
  lanPairedDeviceStore,
  subscribeLanSyncEvents,
} from '../app/lanSyncAdapter'
import {
  lanSyncCommandErrorMessage,
  commandPrimesSyncTransport,
  commandShouldClearVisibleError,
  isAutomaticSyncTransportStart,
  isPairingBlockingStatus,
  pairedDevicesFromNativeDevices,
  lanSyncStatusError,
  lanSyncStatusWithErrorText,
  LAN_PAIRED_DEVICES_IDLE,
  type LanSyncStatus,
  type LanPairedDevice,
  type LanPairedDevicesStatus,
} from '../app/lanSyncStateMachine'
import { reachablePairedDeviceIdsFromEvents } from '../app/lanSyncPanelModels'
import {
  appendLanSyncEventToLog,
  clearLanSyncEventLog,
  getLanSyncEventLogSnapshot,
  subscribeLanSyncEventLog,
} from '../app/lanSyncEventLog'
import { getLanPeerLastSeenSnapshot, subscribeLanPeerLastSeen } from '../app/lanPeerLastSeenStore'
import { syncErrorClass } from '../app/syncErrors'
import { LAN_SYNC_RETRY_MAX, isTransientConnectivitySyncError, lanRetryDelayMs } from '../app/lanAutoSyncTriggers'
import { isRemoteRelaySyncEvent } from '../app/syncEventOrigin'
import { appendPairingAuditEntry, parsePairingAuditLog, PAIRING_AUDIT_RELATIVE_PATH, type LanPairingAuditAction } from '../app/lanPairingAudit'
import { platformApi } from '../platform/platformApi'
import { publishAppNotice, reportPermissionDenial, resolvePermissionDenied } from '../app/appNoticeStore'
import { lanTrustStoreClearedErrorCode, lanTrustStoreClearedNotice, unpairNoticeRefusedErrorCode, unpairNoticeRefusedNotice } from '../domain/appNotices'
import { logRuntimeError } from '../services/logger'
import { LAN_PAIRING_SESSION_LIFETIME_MS, type LanPairingInvitation } from '../platform/lanPairingInvitation'
import type { LanSyncCommand } from '../app/lanSyncBridge'
import { vaultJoinedMessage, vaultJoinPromptAfter, vaultJoinSyncCommand, vaultKeptSeparateMessage, type VaultJoinPrompt } from '../app/vaultJoinPrompt'
import { errorMessageOr } from '../domain/errors.ts'
import { joinVaultPath } from '../domain/vaultPathIdentity'

export type { LanSyncStatus, LanPairedDevice, LanPairedDevicesStatus } from '../app/lanSyncStateMachine'
import { nowDate } from '../domain/dateKeys'


/** Human-readable label for a LAN sync command, used in event-log messages so
 *  every user action and its result is visible (not just what native reports). */
function lanSyncCommandLabel(command: string): string {
  switch (command) {
    case 'advertise': return 'Show pairing code'
    case 'scan': return 'Find device on network'
    case 'start_sync_transport': return 'Start sync transport'
    case 'pair': return 'Pair'
    case 'sync': return 'Sync'
    case 'exchange_heads': return 'Exchange heads'
    case 'revoke': return 'Revoke pairing'
    case 'notify_unpair': return 'Notify unpair'
    case 'cancel': return 'Cancel'
    default: return command
  }
}

/**
 * LAN sync hook. Manages the LAN tab
 * events, paired devices (shared trust store), sync/auto-sync status, and the
 * shared device identity, over the LAN command/event channel. Pairing trust and
 * the conflict inbox are shared across transports.
 *
 * Automatic sync is not this hook's: it is native on every host with LAN sync, once per
 * process (the Mac helper, the iOS `LanSyncRuntime`; APP-3, APP-5), whichever panels are
 * open. The hook sets the switch, starts manual syncs (retrying a transient connectivity
 * failure) and shows what the engines report.
 */
export function useLanSync(options: { loadAutoSettings?: boolean; vaultPath?: string } = {}) {
  const vaultPathRef = useRef(options.vaultPath ?? '')
  useEffect(() => { vaultPathRef.current = options.vaultPath ?? '' }, [options.vaultPath])

  async function recordPairingAudit(action: LanPairingAuditAction, deviceId: string, deviceName: string) {
    const root = vaultPathRef.current
    if (!root || !deviceId) return
    const api = platformApi()
    if (!api?.writeFile) return
    const path = joinVaultPath(root, PAIRING_AUDIT_RELATIVE_PATH)
    try {
      const raw = await api.readFile?.(path).catch((error: unknown) => { logRuntimeError('vault.pairing_audit_read_failed', error); return null }) ?? null
      const next = appendPairingAuditEntry(parsePairingAuditLog(raw), { action, deviceId, deviceName: deviceName || deviceId, transport: 'lan', at: nowDate().toISOString() })
      await api.writeFile(path, JSON.stringify(next, null, 2))
    } catch {
      // best-effort: audit is best-effort
    }
  }

  // Event feed lives in an app-lifetime store (see lanSyncEventLog) so it
  // survives this panel being unmounted when another tab is opened over it.
  const lanSyncEvents = useSyncExternalStore(subscribeLanSyncEventLog, getLanSyncEventLogSnapshot)
  // Disk-backed last-seen, so paired rows show a real time (not "Never") after
  // a restart before the peer is rediscovered.
  const persistedLastSeen = useSyncExternalStore(subscribeLanPeerLastSeen, getLanPeerLastSeenSnapshot)
  const [lanPairedDevices, setLanPairedDevices] = useState<LanPairedDevice[]>([])
  const [lanPairedDevicesStatus, setLanPairedDevicesStatus] = useState<LanPairedDevicesStatus>(LAN_PAIRED_DEVICES_IDLE)
  const [lanSyncPairingCode, setLanSyncPairingCode] = useState('')
  // The QR invitation this device is showing (from the advertise reply). It carries the
  // pairing code, so it lives only here — never in the event log or app settings — and
  // is dropped when the single-use session pairs, expires or locks.
  const [lanPairingInvitation, setLanPairingInvitation] = useState<LanPairingInvitation | null>(null)
  const pairingInvitationTimerRef = useRef<number | null>(null)
  const [lanSyncStatus, setLanSyncStatus] = useState<LanSyncStatus>({ kind: 'idle', message: '' })
  const lanSyncError = lanSyncStatusError(lanSyncStatus)
  const setLanSyncError = useCallback((message: string) => setLanSyncStatus((current) => lanSyncStatusWithErrorText(current, message)), [])
  const [lanDeviceIdentity, setLanDeviceIdentity] = useState<SyncDeviceIdentity | null>(null)
  // J4-1: a first sync refused to merge this vault into a peer's; the user chooses Join or Keep separate.
  const [lanVaultJoinPrompt, setLanVaultJoinPrompt] = useState<VaultJoinPrompt | null>(null)
  const [autoLanSyncEnabled, setAutoLanSyncEnabledState] = useState(true)
  const [autoLanSyncLastRunByDevice, setAutoLanSyncLastRunByDeviceState] = useState<AutoLanSyncLastRunByDevice>({})
  const [autoLanSyncConflictBlocked, setAutoLanSyncConflictBlocked] = useState(false)
  const [autoLanSyncBlockedDeviceIds, setAutoLanSyncBlockedDeviceIdsState] = useState<Set<string>>(() => new Set())
  // Defer the OS Local Network permission prompt until the user
  // engages LAN sync (a Sync-screen button). Until primed, automatic transport starts —
  // including the panel-mount start — are suppressed. Persisted, so passive sync resumes
  // on later launches once the user has opted in.
  // NOTE: in-session priming (a button press) does NOT auto-fire start_sync_transport —
  // the pressed command (scan/advertise/sync) starts the transport itself. Firing a
  // second start_sync_transport concurrently raced the browser and aborted the in-flight
  // discovery query (restartDiscovery restarts a just-created browser). The native
  // engines start the transport themselves at launch.
  const lanTransportPrimedRef = useRef(false)

  const autoLanSyncEnabledRef = useRef(true)
  const autoLanSyncLastRunByDeviceRef = useRef<AutoLanSyncLastRunByDevice>({})
  const autoLanSyncBlockedDeviceIdsRef = useRef<Set<string>>(new Set())
  const refreshTimerRef = useRef<number | null>(null)
  const pairedDevicesRefreshGenerationRef = useRef(0)
  const syncInProgressRef = useRef(false)
  const activeSyncDeviceIdRef = useRef('')
  const lanSyncEventsRef = useRef<TimestampedSyncEvent[]>([])
  const syncTerminalEventVersionRef = useRef(0)
  // Per-peer retry counter for the jittered backoff after a transient connectivity failure.
  const autoSyncLockRetryCountRef = useRef<Record<string, number>>({})
  const autoSyncRetryTimersRef = useRef<number[]>([])
  const sendLanSyncCommandRef = useRef<(command: Omit<LanSyncCommand, 'id'>) => void>(() => undefined)

  const setAutoLanSyncBlockedDeviceIds = useCallback((next: Set<string>) => {
    autoLanSyncBlockedDeviceIdsRef.current = next
    setAutoLanSyncBlockedDeviceIdsState(next)
  }, [])

  useEffect(() => { lanSyncEventsRef.current = lanSyncEvents }, [lanSyncEvents])

  // Load shared device identity + LAN auto-sync settings on mount.
  useEffect(() => {
    if (options.loadAutoSettings === false) return undefined
    let disposed = false
    void (async () => {
      try {
        const settings = await lanDeviceIdentityStore().readAppSettings?.()
        if (disposed || !settings) return
        const identity = readRawSetting(settings, 'bluetoothDeviceIdentity')
        if (identity && typeof identity === 'object') setLanDeviceIdentity(identity as SyncDeviceIdentity)
        const enabled = autoLanSyncEnabledFromAppSettings(settings)
        const lastRun = autoLanSyncLastRunFromSettings(readSetting(settings, 'autoLanSyncLastRunByDevice'))
        autoLanSyncEnabledRef.current = enabled
        autoLanSyncLastRunByDeviceRef.current = lastRun
        setAutoLanSyncEnabledState(enabled)
        setAutoLanSyncLastRunByDeviceState(lastRun)
      } catch (error) {
        logRuntimeError('settings.lan_auto_sync_read_failed', error)
      }
    })()
    return () => { disposed = true }
  }, [options.loadAutoSettings])

  // Mark the LAN transport user-activated (and persist it), allowing automatic starts
  // from now on, including after a relaunch. Idempotent. The same record is "this Mac set up
  // sync": until it is set, main asks the helper for no Keychain item (electron/lanSyncSetUp.ts).
  const primeLanTransport = useCallback(() => {
    if (lanTransportPrimedRef.current) return
    lanTransportPrimedRef.current = true
    queueAppSettingsPatch({ lanTransportPrimed: true }, lanDeviceIdentityStore())
  }, [])

  // A prior session primed the transport (pair/scan/sync): automatic starts are allowed.
  // The native engines bring it up at launch themselves (a second concurrent
  // start_sync_transport would race the browser, see the NOTE above).
  useEffect(() => {
    let disposed = false
    void (async () => {
      try {
        const settings = await lanDeviceIdentityStore().readAppSettings?.()
        if (disposed || !settings) return
        if (readSetting(settings, 'lanTransportPrimed')) lanTransportPrimedRef.current = true
      } catch (error) {
        logRuntimeError('settings.lan_transport_primed_read_failed', error)
      }
    })()
    return () => { disposed = true }
  }, [])

  const persistAutoLanSyncLastRun = useCallback((next: AutoLanSyncLastRunByDevice) => {
    const previous = autoLanSyncLastRunByDeviceRef.current
    autoLanSyncLastRunByDeviceRef.current = next
    setAutoLanSyncLastRunByDeviceState(next)
    queueAppSettingsEntries('autoLanSyncLastRunByDevice', mapEntriesChange(previous, next), lanDeviceIdentityStore())
  }, [])

  const setAutoLanSyncEnabled = useCallback((value: boolean) => {
    const next = Boolean(value)
    autoLanSyncEnabledRef.current = next
    setAutoLanSyncEnabledState(next)
    queueAppSettingsPatch(autoLanSyncSettingsPatch(next), lanDeviceIdentityStore())
    // Let the always-mounted background auto-sync engine re-read the flag.
    try { dispatchTypedEvent('poutine:lan-auto-sync-settings-changed', window, { detail: { enabled: next } }) } catch {
      // best-effort: the background engine re-reads the auto-sync flag on its own if this event cannot be sent
    }
    if (next && hasLanSyncCommandBridge()) {
      // Enabling auto-sync is an explicit opt-in → prime, then start.
      primeLanTransport()
      queueMicrotask(() => sendLanSyncCommandRef.current({ command: 'start_sync_transport', reason: 'auto' }))
    }
  }, [primeLanTransport])

  const toggleAutoLanSyncEnabled = useCallback(() => {
    setAutoLanSyncEnabled(!autoLanSyncEnabledRef.current)
  }, [setAutoLanSyncEnabled])

  function appendLanSyncEvent(event: SyncEvent) {
    appendLanSyncEventToLog(event)
  }

  const upsertLanPairedDevice = useCallback((device: LanPairedDevice) => {
    if (!device.id || !device.publicKey || !device.keyAgreementPublicKey) return
    setLanPairedDevices((current) => {
      const byId = new Map(current.map((d) => [d.id, d]))
      const existing = byId.get(device.id)
      byId.set(device.id, {
        id: device.id,
        name: device.name || existing?.name || device.id,
        publicKey: device.publicKey,
        keyAgreementPublicKey: device.keyAgreementPublicKey,
      })
      return [...byId.values()]
    })
  }, [])

  const removeLanPairedDevice = useCallback((deviceId: string) => {
    setLanPairedDevices((current) => current.filter((d) => d.id !== deviceId))
  }, [])

  const refreshLanPairedDevices = useCallback(async () => {
    const store = lanPairedDeviceStore()
    if (!store.list) return
    const gen = pairedDevicesRefreshGenerationRef.current
    setLanPairedDevicesStatus({ kind: 'refreshing' })
    try {
      const devices = await store.list()
      if (gen !== pairedDevicesRefreshGenerationRef.current) return
      setLanPairedDevices(pairedDevicesFromNativeDevices(devices))
      setLanPairedDevicesStatus(LAN_PAIRED_DEVICES_IDLE)
    } catch (error) {
      if (gen !== pairedDevicesRefreshGenerationRef.current) return
      setLanPairedDevicesStatus({ kind: 'error', message: errorMessageOr(error, 'Unable to load paired devices.') })
    }
  }, [])

  const scheduleLanPairedDevicesRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current)
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null
      void refreshLanPairedDevices()
    }, 150)
  }, [refreshLanPairedDevices])

  const clearLanData = useCallback(() => {
    pairedDevicesRefreshGenerationRef.current += 1
    if (refreshTimerRef.current !== null) { window.clearTimeout(refreshTimerRef.current); refreshTimerRef.current = null }
    // Cancel any pending sync retries and reset their counters — otherwise a retry timer
    // scheduled before "Clear LAN data" would fire afterward and re-open the transport the user
    // just tore down.
    autoSyncRetryTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    autoSyncRetryTimersRef.current = []
    autoSyncLockRetryCountRef.current = {}
    activeSyncDeviceIdRef.current = ''
    syncInProgressRef.current = false
    lanSyncEventsRef.current = []
    clearLanSyncEventLog()
    setLanSyncPairingCode('')
    setLanPairingInvitation(null)
    setLanSyncStatus({ kind: 'idle', message: '' })
    setLanPairedDevices([])
    setLanPairedDevicesStatus(LAN_PAIRED_DEVICES_IDLE)
    const sendCommand = lanSyncCommandBridge()
    const clearPaired = lanPairedDeviceStore().clear
    let cancelPromise: Promise<unknown> = Promise.resolve()
    if (sendCommand) {
      // best-effort: cancelling an in-flight sync is optional before clearing LAN data; the clear still runs and reports its own failure
      try { cancelPromise = sendCommand({ id: cryptoRandomUUID(), command: 'cancel', reason: 'clear_lan_data' }).catch(() => undefined) } catch { cancelPromise = Promise.resolve() }
    }
    if (clearPaired) {
      void (async () => {
        try {
          await cancelPromise
          return await clearPaired()
        } catch (error) {
          const message = errorMessageOr(error, 'Unable to clear paired devices.')
          setLanSyncStatus({ kind: 'error', message })
          void refreshLanPairedDevices()
        }
      })()
    }
  }, [refreshLanPairedDevices])

  useEffect(() => {
    queueMicrotask(() => {
      // Refresh paired devices on mount. The transport start is deferred until the user
      // primes it (a Sync-screen button), so merely opening the Sync screen no longer
      // prompts for Local Network. (Launch resume for already-primed users is handled by
      // the persisted-flag effect above.)
      void refreshLanPairedDevices()
    })
  }, [refreshLanPairedDevices])

  // Tell the desktop helper which device id / name / vault path to launch with.
  // The helper owns its private keys, but these are app-level values: the device
  // id is used for self-filtering, branch naming, and the Bonjour identity; the
  // repo path lets the helper drive its libgit2 SyncCoordinator over the vault.
  // Must run before any command spawns the helper; a changed value restarts it.
  // No-op on iOS, where the native plugin owns its own identity + repo.
  useEffect(() => {
    const deviceId = lanDeviceIdentity?.deviceId
    if (!deviceId || !hasLanSyncCommandBridge()) return
    configureLanSync({
      deviceId,
      deviceName: lanDeviceIdentity?.deviceName ?? '',
      repoPath: options.vaultPath ?? '',
    })
  }, [lanDeviceIdentity?.deviceId, lanDeviceIdentity?.deviceName, options.vaultPath])

  // Push the local "Device name" to the native LAN layer (debounced) so what
  // peers see — advertise, pairing, and the authenticated heads name — matches
  // exactly what this device shows for itself, including a user-typed override.
  // Fires on load and on every edit; blank reverts peers to the auto name.
  useEffect(() => {
    if (!hasLanSyncCommandBridge()) return
    const name = lanDeviceIdentity?.deviceName ?? ''
    const timer = window.setTimeout(() => {
      sendLanSyncCommandRef.current({ command: 'set_local_device_name', localDeviceName: name })
    }, 400)
    return () => window.clearTimeout(timer)
  }, [lanDeviceIdentity?.deviceName])

  useEffect(() => () => {
    if (refreshTimerRef.current !== null) { window.clearTimeout(refreshTimerRef.current); refreshTimerRef.current = null }
    autoSyncRetryTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    autoSyncRetryTimersRef.current = []
    if (pairingInvitationTimerRef.current !== null) { window.clearTimeout(pairingInvitationTimerRef.current); pairingInvitationTimerRef.current = null }
  }, [])

  useEffect(() => {
    const unsubscribe = subscribeLanSyncEvents((event) => {
      // The persistent event log subscribes to the native stream itself, so we
      // only react to events here; appending is handled by the log.
      // Remote Sync events share this stream; they are not LAN state (sync-git #14).
      if (isRemoteRelaySyncEvent(event)) return
      // Z13: Local Network turned off is the permission owner's notice (Open Settings), not a
      // sync error; the transport starting once it is back on clears it.
      if (reportPermissionDenial({ code: event.errorCode })) return
      if (event.kind === 'sync_transport_started') resolvePermissionDenied('local-network')
      if (event.kind === 'error' || event.kind === 'sync_transport_error') {
        const message = event.message ?? 'LAN sync failed.'
        syncTerminalEventVersionRef.current += 1
        syncInProgressRef.current = false
        if (event.status !== 'conflict' && isTransientConnectivitySyncError(event)) {
          // The peer isn't up yet / the connection dropped — not a real error.
          // It's already in the Sync Events log; show a soft status (no red error
          // banner). The native engines sync again when the peer reappears; a manual
          // sync retries with the bounded backoff in the sync_complete handler.
          setLanSyncStatus((current) => isPairingBlockingStatus(current) || current.kind === 'success' ? current : { kind: 'progress', message })
        } else {
          if (event.status === 'conflict') {
            const id = event.device?.id || activeSyncDeviceIdRef.current
            if (id) setAutoLanSyncBlockedDeviceIds(new Set([...autoLanSyncBlockedDeviceIdsRef.current, id]))
            setAutoLanSyncConflictBlocked(true)
          }
          setLanSyncStatus({ kind: 'error', message, errorClass: syncErrorClass(event), ...(event.advertiseFailure === true ? { advertiseFailure: true } : {}) })
        }
      }
      if (event.kind === 'paired' || event.kind === 'pairing_expired' || event.kind === 'pairing_locked') {
        // The shown code is single-use: any of these ends it.
        setLanPairingInvitation(null)
      }
      if (event.kind === 'paired' && event.device?.id) {
        const publicKey = typeof event.device.publicKey === 'string' ? event.device.publicKey : ''
        const keyAgreementPublicKey = typeof event.device.syncKeyAgreementPublicKey === 'string' ? event.device.syncKeyAgreementPublicKey : ''
        if (publicKey && keyAgreementPublicKey) upsertLanPairedDevice({ id: event.device.id, name: event.device.name || event.device.id, publicKey, keyAgreementPublicKey })
        scheduleLanPairedDevicesRefresh()
        setLanSyncPairingCode('')
        setLanSyncStatus({ kind: 'success', message: event.message ?? 'Pairing complete.' })
        void recordPairingAudit('paired', event.device.id, event.device.name || event.device.id)
      }
      if (event.kind === 'security_warning') {
        // Consent-relevant re-pair (key changed / revoked-repair). Surface it in
        // the event log and as a visible status so the user can act (unpair if
        // unintended). Non-blocking — trust was still pinned by the helper.
        const message = event.message ?? 'Pairing security warning — review this device.'
        appendLanSyncEvent({ kind: 'security_warning', status: 'warning', message })
        if (event.errorCode === unpairNoticeRefusedErrorCode) publishAppNotice(unpairNoticeRefusedNotice())
        if (event.errorCode === lanTrustStoreClearedErrorCode) publishAppNotice(lanTrustStoreClearedNotice(message))
        setLanSyncStatus((current) => isPairingBlockingStatus(current) ? current : { kind: 'error', message })
      }
      if (event.kind === 'vault_join') {
        setLanVaultJoinPrompt((current) => vaultJoinPromptAfter(current, event))
        const joined = vaultJoinedMessage(event)
        if (joined) setLanSyncStatus((current) => isPairingBlockingStatus(current) ? current : { kind: 'success', message: joined })
      }
      if (event.kind === 'peer_renamed' && event.device?.id) {
        // Native persisted an authenticated name change — re-read the paired list
        // so the row reflects it (even when the peer later goes offline).
        scheduleLanPairedDevicesRefresh()
      }
      if ((event.kind === 'revoked' || event.kind === 'unpair_notice') && event.device?.id) {
        removeLanPairedDevice(event.device.id)
        // Clear the per-device retry counter so a re-pair with the same id starts fresh.
        delete autoSyncLockRetryCountRef.current[event.device.id]
        // Drop its last-run entry too, so the "Synced N ago" line doesn't keep citing a device
        // that's no longer paired.
        if (autoLanSyncLastRunByDeviceRef.current[event.device.id]) {
          const rest = { ...autoLanSyncLastRunByDeviceRef.current }
          delete rest[event.device.id]
          persistAutoLanSyncLastRun(rest)
        }
        scheduleLanPairedDevicesRefresh()
        void recordPairingAudit(event.kind === 'unpair_notice' ? 'unpairNoticeReceived' : 'revoked', event.device.id, event.device.name || event.device.id)
        if (event.kind === 'unpair_notice') setLanSyncStatus({ kind: 'success', message: event.message ?? `${event.device.name || event.device.id} revoked this pairing.` })
      }
      if (event.kind === 'sync_complete') {
        syncTerminalEventVersionRef.current += 1
        const completedDeviceId = event.device?.id || activeSyncDeviceIdRef.current
        syncInProgressRef.current = false
        activeSyncDeviceIdRef.current = ''
        if (event.status === 'error' || event.status === 'conflict') {
          const message = event.message ?? (event.status === 'conflict' ? 'Sync has unresolved conflicts. Open the conflict inbox to resolve them.' : 'Sync failed.')
          if (event.status === 'conflict' && completedDeviceId) {
            setAutoLanSyncBlockedDeviceIds(new Set([...autoLanSyncBlockedDeviceIdsRef.current, completedDeviceId]))
            setAutoLanSyncConflictBlocked(true)
          }
          // Retry a connectivity failure (peer not up yet / connection refused / timed out) instead
          // of raising a red error, with a bounded backoff; the event is already in the
          // log, and the native engines sync again when the peer reappears. Resets on
          // success.
          const connectivity = event.status === 'error' && isTransientConnectivitySyncError(event)
          const retriesSoFar = completedDeviceId ? autoSyncLockRetryCountRef.current[completedDeviceId] ?? 0 : 0
          if (connectivity && completedDeviceId && retriesSoFar < LAN_SYNC_RETRY_MAX) {
            const nextTry = retriesSoFar + 1
            autoSyncLockRetryCountRef.current[completedDeviceId] = nextTry
            const retryDeviceName = event.device?.name
            const timer = window.setTimeout(() => {
              if (syncInProgressRef.current) return
              sendLanSyncCommandRef.current({ command: 'sync', deviceId: completedDeviceId, deviceName: retryDeviceName })
            }, lanRetryDelayMs(retriesSoFar, true))
            autoSyncRetryTimersRef.current.push(timer)
            const label = `${event.device?.name || 'Device'} not reachable yet — retrying (${nextTry}/${LAN_SYNC_RETRY_MAX})…`
            setLanSyncStatus((current) => isPairingBlockingStatus(current) ? current : { kind: 'progress', message: label })
          } else if (connectivity) {
            // Out of retries, or no device: soft — no red error banner. The event is
            // logged; the native engines sync again when the peer reappears.
            setLanSyncStatus((current) => isPairingBlockingStatus(current) || current.kind === 'success' ? current : { kind: 'progress', message })
          } else {
            setLanSyncStatus((current) => isPairingBlockingStatus(current) ? current : { kind: 'error', message, errorClass: syncErrorClass(event) })
          }
        } else {
          if (completedDeviceId) autoSyncLockRetryCountRef.current[completedDeviceId] = 0
          // Record the last-synced time for ALL successful syncs (manual too) so
          // the "Synced N min ago" label is accurate, not just for auto-syncs.
          if (completedDeviceId) persistAutoLanSyncLastRun({ ...autoLanSyncLastRunByDeviceRef.current, [completedDeviceId]: nowDate().toISOString() })
          setLanSyncStatus((current) => isPairingBlockingStatus(current) ? current : { kind: 'success', message: event.message ?? 'Sync complete.' })
        }
      }
      if (event.kind === 'progress' && event.message) {
        setLanSyncStatus((current) => current.kind === 'success' || current.kind === 'error' || isPairingBlockingStatus(current) ? current : { kind: 'progress', message: event.message ?? '' })
      }
    })
    return () => { unsubscribe?.() }
  }, [persistAutoLanSyncLastRun, removeLanPairedDevice, scheduleLanPairedDevicesRefresh, setAutoLanSyncBlockedDeviceIds, upsertLanPairedDevice])

  const sendLanSyncCommand = useCallback((command: Omit<LanSyncCommand, 'id'>) => {
    if (command.command === 'sync' && syncInProgressRef.current) return
    // Defer the OS Local Network permission prompt: suppress automatic transport starts
    // until the user engages LAN sync (a Sync-screen button / manual start) primes it.
    if (isAutomaticSyncTransportStart(command) && !lanTransportPrimedRef.current) return
    if (commandPrimesSyncTransport(command)) primeLanTransport()
    if (commandShouldClearVisibleError(command)) setLanSyncError('')
    let id = ''
    try { id = cryptoRandomUUID() } catch (error) {
      const message = errorMessageOr(error, 'Secure random id is unavailable.')
      setLanSyncStatus({ kind: 'error', message }); return
    }
    const terminalVersionAtStart = syncTerminalEventVersionRef.current
    // Log the user action immediately, before touching native. This is the only
    // thing that always fires — so the event log shows that an advertise/scan was
    // started even if the native call no-ops, hangs, or rejects.
    const commandLabel = lanSyncCommandLabel(command.command)
    // Name the target device on device-directed commands (pair/sync/revoke/…) so the
    // feed reads "Pair requested with iPad" rather than a bare "Pair requested." that
    // hides which peer the action was aimed at.
    const targetName = command.deviceName || command.deviceId || ''
    const targetSuffix = targetName ? ` with ${targetName}` : ''
    appendLanSyncEvent({ kind: 'progress', status: 'requested', message: `${commandLabel} requested${targetSuffix}.` })
    if (command.command === 'sync') {
      syncInProgressRef.current = true
      activeSyncDeviceIdRef.current = command.deviceId ?? ''
      const peerName = command.deviceName || command.deviceId || 'selected device'
      setLanSyncStatus({ kind: 'progress', message: `Connecting to ${peerName} for sync…`, phase: 'syncing' })
    }
    const sendCommand = lanSyncCommandBridge()
    if (!sendCommand) {
      const message = 'LAN sync is unavailable in this build.'
      if (command.command === 'sync') { syncInProgressRef.current = false; activeSyncDeviceIdRef.current = '' }
      appendLanSyncEvent({ kind: 'error', status: 'error', message: `${commandLabel} failed: ${message}` })
      setLanSyncStatus({ kind: 'error', message }); return
    }
    // For a sync, flush pending vault writes to disk first so the helper's
    // libgit2 commit captures the latest saved edits (no-op on iOS / until the
    // app shell registers a flush). Other commands dispatch immediately.
    const dispatch = command.command === 'sync'
      ? (async () => {
        await flushVaultWritesBeforeSync()
        return sendCommand({ id, ...command })
      })()
      : sendCommand({ id, ...command })
    void (async () => {
      try {
        // A refused or failed command rejects (R14); the catch below shows it.
        const result = await dispatch
        if (!result.ok) throw Object.assign(new Error(result.message), result.errorClass ? { errorClass: result.errorClass } : {})
        if (command.command === 'sync') {
          if (syncTerminalEventVersionRef.current !== terminalVersionAtStart) return
          syncInProgressRef.current = false
          activeSyncDeviceIdRef.current = ''
          setLanSyncStatus({ kind: 'success', message: result.message || 'Sync complete.' })
        }
        if (command.command === 'revoke' && command.deviceId) {
          removeLanPairedDevice(command.deviceId)
          // Mirror the event-driven revoke cleanup: drop the retry counter + last-run entry and
          // record the audit, since a locally-initiated revoke may not round-trip a 'revoked' event.
          delete autoSyncLockRetryCountRef.current[command.deviceId]
          if (autoLanSyncLastRunByDeviceRef.current[command.deviceId]) {
            const rest = { ...autoLanSyncLastRunByDeviceRef.current }
            delete rest[command.deviceId]
            persistAutoLanSyncLastRun(rest)
          }
          void recordPairingAudit('revoked', command.deviceId, command.deviceName || command.deviceId)
          scheduleLanPairedDevicesRefresh()
          setLanSyncStatus({ kind: 'success', message: `Revoked ${command.deviceName || command.deviceId}.` })
        }
        if (command.command === 'pair') scheduleLanPairedDevicesRefresh()
        if (command.command === 'advertise' && result.pairingInvitation) {
          const invitation = result.pairingInvitation
          setLanPairingInvitation(invitation)
          // Hide it when the native session expires even if the expiry event is missed.
          if (pairingInvitationTimerRef.current !== null) window.clearTimeout(pairingInvitationTimerRef.current)
          pairingInvitationTimerRef.current = window.setTimeout(() => {
            pairingInvitationTimerRef.current = null
            setLanPairingInvitation((current) => current?.pairingSessionId === invitation.pairingSessionId ? null : current)
          }, LAN_PAIRING_SESSION_LIFETIME_MS)
        }
        // Non-sync commands (advertise/scan/pair/revoke) have no terminal native
        // event of their own, so confirm the native call was accepted. For scan in
        // particular (which can be a native no-op when the transport is already up)
        // this is the only feedback the user gets that the tap did anything.
        // "started", not "accepted": this fires when THIS device's command was accepted
        // locally (the bridge call returned ok) — not that the remote peer agreed. For a
        // pair, the actual handshake/dial happens after this and may still fail.
        if (command.command !== 'sync') appendLanSyncEvent({ kind: 'progress', status: 'started', message: `${commandLabel} started${targetSuffix}.` })
      } catch (error) {
        const errorClass = syncErrorClass(error)
        const message = lanSyncCommandErrorMessage(errorMessageOr(error, 'LAN command failed.'), errorClass)
        appendLanSyncEvent({ kind: 'error', status: 'error', message: `${commandLabel} failed: ${message}` })
        if (command.command === 'sync' && syncTerminalEventVersionRef.current !== terminalVersionAtStart) return
        if (command.command === 'sync') { syncInProgressRef.current = false; activeSyncDeviceIdRef.current = '' }
        setLanSyncStatus({ kind: 'error', message, errorClass, advertiseFailure: command.command === 'advertise' })
      }
    })()
  }, [persistAutoLanSyncLastRun, setLanSyncError, primeLanTransport, removeLanPairedDevice, scheduleLanPairedDevicesRefresh])
  useEffect(() => {
    sendLanSyncCommandRef.current = sendLanSyncCommand
  }, [sendLanSyncCommand])

  function updateLanDeviceIdentity(patch: Partial<SyncDeviceIdentity>) {
    setLanDeviceIdentity((current) => {
      if (!current) return current
      const next = { ...current, ...patch }
      queueAppSettingsPatch({ bluetoothDeviceIdentity: next }, lanDeviceIdentityStore())
      return next
    })
  }

  // Join (merge): sync again, letting the prompt's vault adopt the peer's vault id although it holds objects.
  const joinLanVault = useCallback((prompt: VaultJoinPrompt) => {
    setLanVaultJoinPrompt(null)
    sendLanSyncCommand(vaultJoinSyncCommand(prompt))
  }, [sendLanSyncCommand])
  const keepLanVaultSeparate = useCallback((prompt: VaultJoinPrompt) => {
    setLanVaultJoinPrompt(null)
    appendLanSyncEventToLog({ kind: 'progress', status: 'info', message: vaultKeptSeparateMessage(prompt), device: { id: prompt.deviceId, name: prompt.deviceName } })
  }, [])

  const autoLanSyncSummary: AutoLanSyncStatus = autoLanSyncStatus({
    enabled: autoLanSyncEnabled,
    pairedDevices: lanPairedDevices,
    reachableDeviceIds: reachablePairedDeviceIdsFromEvents(lanSyncEvents),
    lastRunByDevice: autoLanSyncLastRunByDevice,
    blockedDeviceIds: autoLanSyncBlockedDeviceIds,
    conflictBlocked: autoLanSyncConflictBlocked,
  })

  return {
    lanSyncEvents,
    persistedLastSeen,
    lanPairedDevices,
    lanPairedDevicesStatus,
    refreshLanPairedDevices,
    scheduleLanPairedDevicesRefresh,
    lanSyncPairingCode,
    setLanSyncPairingCode,
    lanPairingInvitation,
    lanSyncError,
    setLanSyncError,
    lanSyncStatus,
    autoLanSyncEnabled,
    setAutoLanSyncEnabled,
    toggleAutoLanSyncEnabled,
    autoLanSyncLastRunByDevice,
    autoLanSyncStatus: autoLanSyncSummary,
    lanDeviceIdentity,
    setLanDeviceIdentity,
    updateLanDeviceIdentity,
    sendLanSyncCommand,
    clearLanData,
    lanVaultJoinPrompt,
    joinLanVault,
    keepLanVaultSeparate,
  }
}
