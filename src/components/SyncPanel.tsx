import { useEffect, useRef, useState } from 'react'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { isEnterKey } from '../app/keyboardMatch'
import { userFacingError } from '../domain/errorText/errorCore.ts'
import { nowMs } from '../domain/dateKeys.ts'
import { queueAppSettingsPatch } from '../services/appSettingsPatch'
import { ChevronDown, ChevronRight, KeyRound, Link2, ScanLine, Unplug } from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { NoticeCard } from './NoticeCard'
import { HeightCollapse } from './Motion'
import { useMotionPresenceValue } from './motionHooks'
import { CenteredPopup } from './CenteredPopup'
import { CheckboxInput, ConflictChoiceRadio } from './FormAtoms'
import { lanSyncPanelMeta, type SyncPanelMeta } from '../app/panelMeta'
import { SYNC_PAIRED_DEVICES_IDLE, type SyncStatus, type SyncPairedDevice, type SyncPairedDevicesStatus } from '../app/syncStateMachine'
import {
  syncDeviceIdentityFromSettings,
  syncDeviceIdentityWithDeviceInfo,
  createSyncDeviceIdentity,
  readLocalDeviceInfo,
  createSyncPairingSession,
  type SyncDeviceIdentity,
  type SyncPairingSession,
} from '../app/syncDeviceIdentity'
import { deviceIdentityStore, listMountedVaultConflicts, syncConflictStore, type SyncConflictVault, type VaultConflictInbox } from '../app/syncAdapter'
import { syncConflictVaults } from '../app/syncConflictVaults'
import { lanPairingScanner } from '../app/lanSyncAdapter'
import { reportPermissionDenial } from '../app/appNoticeStore'
import { formatLanPairingCodeInput, lanPairingCodeEntry, LAN_PAIRING_CODE_PLACEHOLDER, type LanPairingInvitation } from '../platform/lanPairingInvitation'
import { lastSyncedRelativeLabel, type AutoSyncLastRunByDevice, type AutoSyncStatus } from '../app/autoSyncCoordinator'
import { syncIdentityNeedsPersisted } from '../app/syncStateMachine'
import {
  conflictFieldLabel,
  conflictFieldReasonLabel,
  heldDeletionSummary,
  type GroupedConflictField,
  type HeldDeletionReview,
  type KeptHistoryReview,
  resolutionUndoRevision,
  relativeTimeShort,
  type GroupedConflict,
  isActiveSyncStatus,
  isPairingAdvertiseFailureStatus,
  isPairingPanelStatus,
  isProvisionalPeripheralRow,
  buildUnifiedSyncDeviceRows,
  deviceIdWithDashBreaks,
  filterUnifiedSyncDeviceRows,
  absentConflictSideLabel,
  conflictGroupExplanation,
  droppedFieldsRemovedLines,
  conflictGroupSummary,
  deviceFilterIsApplicable,
  connectedDeviceIdsFromEvents,
  connectionDirectionByDevice,
  mergeDiscoveredDevices,
  mergePairedDeviceList,
  newestSyncEvents,
  pairDisabledReasons,
  PAIRING_CODE_ENTRY_REASON,
  reachablePairedDeviceIdsFromEvents,
  syncDisabledReasons,
  syncEventDescription,
  syncEventTimestampLabel,
  syncResultHasConflicts,
  trimNewestSyncEvents,
  vaultConflictSections,
} from '../app/syncPanelModels'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { platformApi } from '../platform/platformApi'
import type { SyncConflictDecision } from '../platform/syncConflictTypes'
import { cx } from '../app/uiText'
import { TextButton } from './TextButton'
import { PairedDeviceOllamaShareLine } from './PairedDeviceOllamaShareLine'
import { platformRuntimePolicy } from '../app/platformPolicy'
import { TextInput } from './TextInput'
import { TextareaInput } from './TextareaInput'
import { QrCode } from './QrCode'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { markdownTextLines } from '../domain/markdownLineEndings'
import { clamp } from '../domain/clamp.ts'

/** Size a conflict-diff textarea to its content (1 row min, 8 max) so a multi-line value
 *  like a markdown note body ($body) is readable instead of crammed into one line. */
function conflictTextareaRows(value: string): number {
  return clamp(markdownTextLines(value).length, 1, 8)
}

export type SyncPanelProps = {
  syncEvents: TimestampedSyncEvent[]
  /** Disk-backed deviceId → ISO last-seen, used to fill the "last seen" column
   *  for paired peers not yet rediscovered this session (survives restart). */
  persistedLastSeen?: Record<string, string>
  pairedDeviceList: SyncPairedDevice[]
  refreshPairedDevices: () => Promise<void> | void
  schedulePairedDevicesRefresh?: () => void
  pairedDevicesStatus?: SyncPairedDevicesStatus
  /** The typed pairing code (or pasted QR payload) in the Pair popup. */
  syncPairingCode: string
  setSyncPairingCode: (value: string) => void
  /** The QR invitation this device shows (the advertise reply; carries the code). */
  pairingInvitation?: LanPairingInvitation | null
  syncDeviceIdentity: SyncDeviceIdentity | null
  setSyncDeviceIdentity: (identity: SyncDeviceIdentity) => void
  updateSyncDeviceIdentity: (patch: Partial<SyncDeviceIdentity>) => void
  syncError: string
  setSyncError: (value: string) => void
  syncStatus: SyncStatus
  autoSyncEnabled: boolean
  setAutoSyncEnabled: (value: boolean) => void
  autoSyncLastRunByDevice: AutoSyncLastRunByDevice
  autoSyncStatus: AutoSyncStatus
  vaultPath: string
  sendSyncCommand: (command: Omit<SyncCommand, 'id'>) => void
  clearSyncData: () => void
  openRawFilePanel?: (title: string, path: string) => Promise<void> | void
  openEditableRawFilePanel?: (title: string, path: string) => Promise<void> | void
  /** Panel copy/labels. Defaults to the LAN meta; callers may pass their own. */
  meta?: SyncPanelMeta
  /** Optional transport-specific extra section (e.g. desktop Remote Sync),
   *  rendered between Sync Policy and Pair a Device. */
  remoteSyncSection?: React.ReactNode
  /** The vaults whose conflict inboxes are shown (the window's mounted vaults, primary
   *  first). Default: the open vault at `vaultPath` only. */
  conflictVaults?: SyncConflictVault[]
  /** Pairing, devices, and the LAN auto-sync policy. Remote-only sync hides them. */
  showLanPairing?: boolean
}

export function SyncPanel({ syncEvents, persistedLastSeen, pairedDeviceList, refreshPairedDevices, schedulePairedDevicesRefresh, pairedDevicesStatus = SYNC_PAIRED_DEVICES_IDLE, syncPairingCode, setSyncPairingCode, pairingInvitation, syncDeviceIdentity, setSyncDeviceIdentity, updateSyncDeviceIdentity, syncError, setSyncError, syncStatus, autoSyncEnabled, setAutoSyncEnabled, autoSyncLastRunByDevice, vaultPath, sendSyncCommand, meta = lanSyncPanelMeta, remoteSyncSection, conflictVaults, showLanPairing = true }: SyncPanelProps) {
  const [activePairingSession, setActivePairingSession] = useState<SyncPairingSession | null>(null)
  // The last discovery/advertise action the user started, so we can re-issue it when the
  // app returns to the foreground (recovers the case where Local Network was denied at the
  // prompt then enabled later in Settings — the action then takes effect without a re-tap).
  const lastSyncActionRef = useRef<'advertise' | 'scan' | null>(null)
  const [pairingKeyError, setPairingKeyError] = useState('')
  // The 1st/2nd Device cards collapse to just their heading + one-line summary by
  // default (keeps the tall pairing panel compact); tapping the heading expands the
  // controls. Exception: a fresh user with NO paired devices sees both cards expanded
  // so the primary pairing actions are visible without hunting. Initial-only — once the
  // user has a paired device, the cards stay collapsed until tapped.
  const [expandedPairingRoles, setExpandedPairingRoles] = useState<{ first: boolean; second: boolean }>(() => {
    let initiallyExpanded: boolean
    try { initiallyExpanded = mergePairedDeviceList(pairedDeviceList).length === 0 } catch { initiallyExpanded = false }
    return { first: initiallyExpanded, second: initiallyExpanded }
  })
  const togglePairingRole = (role: 'first' | 'second') => setExpandedPairingRoles((current) => ({ ...current, [role]: !current[role] }))
  // Unified device list: two AND-filters (both off = show everything) and the
  // whether the typed-code Pair popup is open.
  const [deviceFilters, setDeviceFilters] = useState<{ paired: boolean; reachable: boolean; connected: boolean }>({ paired: false, reachable: false, connected: false })
  const [pairPopupOpen, setPairPopupOpen] = useState(false)
  const [conflictInboxes, setConflictInboxes] = useState<VaultConflictInbox[]>([])
  const [syncConflictError, setSyncConflictError] = useState('')
  // The device whose Sync the user just tapped, so its row button shows "Syncing…"
  // (cleared when the sync finishes). Manual feedback; auto-sync shows its own status.
  const [syncingDeviceId, setSyncingDeviceId] = useState('')
  // The grouped object whose resolve dialog is open (null = closed), and the
  // per-field Local/Remote choice keyed by the field entry's id.
  const [activeConflictKey, setActiveConflictKey] = useState<string | null>(null)
  const [conflictFieldChoices, setConflictFieldChoices] = useState<Record<string, 'local' | 'remote'>>({})
  // Editable raw value per side, keyed by entry id, so the resolve dialog is an editable
  // diff: the user can tweak either side's value before keeping it.
  // Only what the user typed: an unedited side sends no value, so a side with no value
  // (a deleted file, an absent field) is never written as "" (Y3).
  const [conflictFieldEdits, setConflictFieldEdits] = useState<Record<string, { local?: string; remote?: string }>>({})
  // Objects (vault root + object path) of the most recent resolution, for one-tap Undo (A3).
  const [undoableObjects, setUndoableObjects] = useState<Array<{ root: string; path: string }>>([])
  const [undoableSince, setUndoableSince] = useState(0)
  // Each mounted vault's inbox, grouped on its own; every resolve names the group's vault.
  const vaultsForConflicts = conflictVaults ?? syncConflictVaults(null, vaultPath)
  const conflictVaultsKey = vaultsForConflicts.map((vault) => vault.path).join('\n')
  const conflictVaultsRef = useRef(vaultsForConflicts)
  useEffect(() => { conflictVaultsRef.current = vaultsForConflicts })
  const conflictSections = vaultConflictSections(conflictInboxes)
  const groupedConflicts = conflictSections.flatMap((section) => section.groups)
  const showConflictVaultNames = conflictSections.length > 1
  const activeConflictPresence = useMotionPresenceValue(activeConflictKey)
  const activeConflictGroup = activeConflictPresence.present ? groupedConflicts.find((group) => group.key === activeConflictPresence.present) ?? null : null
  const discoveredDevices = mergeDiscoveredDevices(syncEvents)
  const reachableDeviceIds = reachablePairedDeviceIdsFromEvents(syncEvents)
  const connectedDeviceIds = connectedDeviceIdsFromEvents(syncEvents)
  const connectionDirectionByDeviceMap = connectionDirectionByDevice(syncEvents)
  const nearbyDevices = discoveredDevices.filter((device) => !isProvisionalPeripheralRow(device))
  const pairedDevices = mergePairedDeviceList(pairedDeviceList)
  const localIdentity = {
    deviceId: syncDeviceIdentity?.deviceId,
    publicKey: syncDeviceIdentity?.publicKey,
    syncKeyAgreementPublicKey: syncDeviceIdentity?.syncKeyAgreementPublicKey,
  }
  const unifiedDeviceRows = buildUnifiedSyncDeviceRows({
    pairedDevices,
    discoveredDevices: nearbyDevices,
    reachableDeviceIds,
    connectedDeviceIds,
    connectionDirectionByDevice: connectionDirectionByDeviceMap,
    events: syncEvents,
    localDeviceId: syncDeviceIdentity?.deviceId,
    persistedLastSeen,
    lastSyncByDevice: autoSyncLastRunByDevice,
  })
  // Map deviceId → real name so event rows can show "Mac connected" instead of a raw
  // id when a native event only carried the id (paired + discovered rows both have names).
  const deviceNameById = new Map<string, string>()
  for (const row of unifiedDeviceRows) if (row.name && row.name !== row.id) deviceNameById.set(row.id, row.name)
  const visibleDeviceRows = filterUnifiedSyncDeviceRows(unifiedDeviceRows, deviceFilters)
  // A filter checkbox only shows when it would actually split the list (>1 device
  // and both values present for that attribute).
  const deviceFilterApplicable = {
    paired: deviceFilterIsApplicable(unifiedDeviceRows, 'paired'),
    reachable: deviceFilterIsApplicable(unifiedDeviceRows, 'reachable'),
    connected: deviceFilterIsApplicable(unifiedDeviceRows, 'connected'),
  }
  const pairPopupPresence = useMotionPresenceValue(pairPopupOpen ? 'pair' : null)
  const latestEvents = trimNewestSyncEvents(syncEvents)
  const latestConflictSyncEvent = newestSyncEvents(syncEvents).find(syncResultHasConflicts)
  const latestConflictSyncEventKey = latestConflictSyncEvent
    ? [
      latestConflictSyncEvent.receivedAt ?? '',
      latestConflictSyncEvent.receivedOrder ?? '',
      latestConflictSyncEvent.status ?? '',
      latestConflictSyncEvent.conflicts ?? '',
      latestConflictSyncEvent.message ?? '',
    ].join(':')
    : ''
  const newestEvents = newestSyncEvents(syncEvents)
  const latestPairedEvent = newestEvents.find((event) => event.kind === 'paired')
  const latestPairingExpiredEvent = newestEvents.find((event) => event.kind === 'pairing_expired')
  const latestPairingLockedEvent = newestEvents.find((event) => event.kind === 'pairing_locked')
  const activePairingSessionTerminated = Boolean(activePairingSession?.pairingSessionId && (
    latestPairingExpiredEvent?.device?.pairingSessionId === activePairingSession.pairingSessionId
    || latestPairingLockedEvent?.device?.pairingSessionId === activePairingSession.pairingSessionId
    || latestPairedEvent?.device?.pairingSessionId === activePairingSession.pairingSessionId
    || isPairingAdvertiseFailureStatus(syncStatus)
  ))
  // The QR + typed code for this device's live session (the invitation is dropped when
  // the single-use session pairs, expires or locks).
  const visibleInvitation = activePairingSession && !activePairingSessionTerminated
    && pairingInvitation?.pairingSessionId === activePairingSession.pairingSessionId
    ? pairingInvitation
    : null
  const scanPairingCode = lanPairingScanner()
  // Distinguish a code that timed out / was locked from one that was never shown, so the
  // 1st-device card can prompt the user to create a new one instead of silently going blank.
  const pairingCodeExpired = Boolean(activePairingSession?.pairingSessionId
    && latestPairingExpiredEvent?.device?.pairingSessionId === activePairingSession.pairingSessionId)
  const pairingCodeLocked = Boolean(activePairingSession?.pairingSessionId
    && latestPairingLockedEvent?.device?.pairingSessionId === activePairingSession.pairingSessionId)
  // The typed code is the only input: native finds the advertiser by the locator the code derives.
  const canPair = Boolean(lanPairingCodeEntry(syncPairingCode) === 'complete' && syncDeviceIdentity?.deviceId && syncDeviceIdentity.publicKey)
  const isSyncing = isActiveSyncStatus(syncStatus)
  const pairReasons = canPair ? [] : pairDisabledReasons(syncPairingCode, localIdentity)
  const latestPairedMessage = latestPairedEvent?.message ?? (latestPairedEvent?.device?.name ? `Paired with ${latestPairedEvent.device.name}` : '')
  const currentPairStatus = isPairingPanelStatus(syncStatus)
    ? syncStatus.message
    : ''

  const { sections } = meta

  async function refreshSyncConflicts() {
    setConflictInboxes(await listMountedVaultConflicts(conflictVaultsRef.current))
  }

  // Open the single per-object resolve dialog: default every field to Local
  // seed each side's editable value, then let the user switch and/or edit before applying.
  // Default each field to the NEWER side (by updatedAt) so a quick Apply doesn't silently
  // clobber a strictly-newer remote edit; ties / unknown fall back to local (keep mine).
  function openConflictResolve(group: GroupedConflict) {
    const choices: Record<string, 'local' | 'remote'> = {}
    for (const field of group.fields) choices[field.entryId] = field.newer ?? 'local'
    setConflictFieldChoices(choices)
    setConflictFieldEdits({})
    setActiveConflictKey(group.key)
  }

  function setConflictFieldChoice(entryId: string, choice: 'local' | 'remote') {
    setConflictFieldChoices((current) => ({ ...current, [entryId]: choice }))
  }

  function setConflictFieldEdit(entryId: string, side: 'local' | 'remote', value: string) {
    setConflictFieldEdits((current) => ({ ...current, [entryId]: { ...current[entryId], [side]: value } }))
  }

  // Apply the per-field choices for one object in a single commit. keepLocal commits the
  // local value; keepRemote writes the field's remote value. When the user edited the
  // kept side's value, that edited value is sent and written verbatim. `side` settles every
  // field one way (a dropped-fields entry's Restore = remote, Discard = local).
  async function applyConflictGroup(group: GroupedConflict, sideForAll?: 'local' | 'remote') {
    const store = syncConflictStore()
    // One resolution per underlying inbox entry: a displayed field can fold several duplicate
    // entries (same object+field from repeated/stale sync attempts), and all must be cleared.
    const resolutions = group.fields.flatMap((field) => {
      const side = sideForAll ?? (conflictFieldChoices[field.entryId] === 'remote' ? 'remote' : 'local')
      const original = side === 'remote' ? field.remoteValue : field.localValue
      const edited = conflictFieldEdits[field.entryId]?.[side]
      const decision = (side === 'remote' ? 'keepRemote' : 'keepLocal') as SyncConflictDecision
      const valuePart = edited !== undefined && edited !== original ? { value: edited } : {}
      return field.entryIds.map((id) => ({ id, decision, ...valuePart }))
    })
    const resolvedAt = nowMs()
    try {
      if (store.resolveGroup) {
        await store.resolveGroup({ root: group.vaultRoot, resolutions })
      } else if (store.resolve) {
        for (const resolution of resolutions) await store.resolve({ root: group.vaultRoot, ...resolution })
      }
      setUndoableSince(resolvedAt)
      setUndoableObjects([{ root: group.vaultRoot, path: group.objectPath }])
      await refreshSyncConflicts()
      setActiveConflictKey(null)
    } catch (error) {
      setSyncConflictError(userFacingError(error, { action: 'resolve the conflict' }))
    }
  }

  // One side of a conflict field. A side with no value (Y3) reads "Deleted on <device>" for
  // a whole object and "Removed on <device>" for a field: keeping it keeps the deletion,
  // keeping the other side restores it.
  function renderConflictSide(field: GroupedConflictField, side: 'local' | 'remote', peerName: string, objectPath: string) {
    const isLocal = side === 'local'
    const deviceName = isLocal ? 'This device' : peerName
    const updatedAt = isLocal ? field.localUpdatedAt : field.remoteUpdatedAt
    const value = conflictFieldEdits[field.entryId]?.[side] ?? (isLocal ? field.localValue : field.remoteValue) ?? ''
    const absent = absentConflictSideLabel(field.field)
    // SY1: a binary side is shown by its size and kept as its bytes; it has no text to edit.
    const binary = isLocal ? field.localBinary : field.remoteBinary
    const choice = field.deleted ? (field.deleted === side ? `Keep ${absent.toLowerCase()}` : 'Restore') : null
    const valueLabel = `${isLocal ? 'This device' : peerName} value for ${conflictFieldLabel(objectPath, field.field)}`
    return (
      <label className={`sync-conflict-diff-option${conflictFieldChoices[field.entryId] === side ? ' is-selected' : ''}${field.newer === side ? ' is-newer' : ''}`}>
        <span className="sync-conflict-diff-head">
          <ConflictChoiceRadio
            name={`conflict-${field.entryId}`}
            checked={conflictFieldChoices[field.entryId] === side}
            onChange={() => setConflictFieldChoice(field.entryId, side)}
          />
          <span className="sync-conflict-diff-side">
            {choice ? `${choice} · ` : ''}{deviceName}{updatedAt ? ` · ${relativeTimeShort(updatedAt)}` : ''}{field.newer === side ? <span className="sync-conflict-newer-badge">Newer</span> : null}
          </span>
        </span>
        {field.deleted === side ? (
          <span className="settings-muted">{`${absent} on ${isLocal ? 'this device' : peerName}`}</span>
        ) : binary ? (
          <span className="settings-muted">{binary}</span>
        ) : (
          <TextareaInput
            className="sync-conflict-diff-input"
            textareaClassName="textarea-control-input sync-conflict-diff-textarea"
            rows={conflictTextareaRows(value)}
            label={valueLabel}
            placeholder="Empty"
            value={value}
            onFocus={() => setConflictFieldChoice(field.entryId, side)}
            onChange={(next) => setConflictFieldEdit(field.entryId, side, next)}
          />
        )}
      </label>
    )
  }

  // Y2: "Apply deletions" removes the held files (after an explicit confirm); "Keep mine"
  // drops the hold and the files stay.
  async function settleHeldDeletion(review: HeldDeletionReview, decision: 'apply' | 'keep') {
    const resolveHeldDeletion = syncConflictStore().resolveHeldDeletion
    if (!resolveHeldDeletion) return
    if (decision === 'apply') {
      const confirmed = await confirmDestructiveAction({
        title: 'Apply deletions?',
        message: `${heldDeletionSummary(review, deviceNameById.get(review.deviceId) ?? review.deviceId)}. Files changed here since then are kept.`,
        confirmTitle: 'Apply deletions',
      })
      if (!confirmed) return
    }
    try {
      await resolveHeldDeletion({ root: review.vaultRoot, id: review.id, decision })
      await refreshSyncConflicts()
    } catch (error) {
      setSyncConflictError(userFacingError(error, { action: 'settle the held deletions' }))
    }
  }

  // SY6: "Keep this device's" is undone here: Ask again forgets the kept history, so the next sync with the peer fetches it and asks.
  async function askAboutKeptHistoryAgain(review: KeptHistoryReview) {
    const resolveUnrelatedHistory = syncConflictStore().resolveUnrelatedHistory
    if (!resolveUnrelatedHistory) return
    try {
      await resolveUnrelatedHistory({ root: review.vaultRoot, id: review.id, decision: 'askAgain' })
      await refreshSyncConflicts()
    } catch (error) {
      setSyncConflictError(userFacingError(error, { action: 'ask about the kept history again' }))
    }
  }

  // Unpair (revoke) notifies the peer and severs trust; Forget clears stored trust.
  // Both are destructive and were one accidental tap away — confirm first.
  async function confirmAndRevokeDevice(deviceId: string, deviceName: string, paired: boolean) {
    const confirmed = await confirmDestructiveAction({
      title: paired ? `Unpair ${deviceName}?` : `Forget ${deviceName}?`,
      message: paired
        ? 'This removes the pairing on this device and notifies the other device. You will have to pair again to sync.'
        : 'This clears any stored trust for this device.',
      confirmTitle: paired ? 'Unpair' : 'Forget',
      cancelTitle: 'Cancel',
    })
    if (!confirmed) return
    sendSyncCommand({ command: paired ? 'revoke' : 'forget', deviceId, deviceName })
  }

  // Undo the most recent resolution (A3): restore each resolved object to the
  // version just BEFORE the resolution commit (the prior entry in its git history),
  // then re-sync. Best-effort and bounded to the last resolution.
  async function undoLastResolution() {
    const api = platformApi()
    if (!api?.objectGitHistory || !api?.restoreObjectGitVersion) { setUndoableObjects([]); return }
    try {
      for (const { root, path } of undoableObjects) {
        // objectGitHistory/restoreObjectGitVersion expect an ABSOLUTE file path (the Electron
        // main validates it against the trusted vault root, and mobile strips the root back
        // off). undoableObjects holds vault-RELATIVE object paths, so join them to their vault.
        const absolutePath = joinVaultPath(root, path)
        const history = await api.objectGitHistory(root, absolutePath)
        const revision = history.ok ? resolutionUndoRevision(history.entries, undoableSince) : null
        if (!revision) continue
        await api.restoreObjectGitVersion(root, absolutePath, revision)
      }
      try { dispatchTypedEvent('poutine:vault-object-committed', window) } catch {
        // best-effort: other panels learn about the undo on their own if this event cannot be sent
      }
      setUndoableObjects([])
      await refreshSyncConflicts()
    } catch (error) {
      setSyncConflictError(userFacingError(error, { action: 'undo the resolution' }))
    }
  }

  /**
   * Runs a pairing step with an identity that holds the helper's sync keys. Asking the helper
   * for them (get_identity) loads or makes them in the Keychain, so it happens only here, at the
   * first pairing: opening the panel touches no Keychain. Saved keys are used as they are.
   */
  function withSyncKeys(action: string, run: (identity: SyncDeviceIdentity) => void) {
    if (!syncDeviceIdentity) {
      setPairingKeyError('Device identity is still loading.')
      return
    }
    if (syncDeviceIdentity.publicKey && syncDeviceIdentity.syncKeyAgreementPublicKey) {
      run(syncDeviceIdentity)
      return
    }
    const identity = syncDeviceIdentity
    const getPublicKey = deviceIdentityStore().getPublicKey
    const showError = (message: string) => {
      setPairingKeyError(message)
      setSyncError(message)
    }
    if (!getPublicKey) {
      showError('This device has no sync encryption key, and this build cannot make one.')
      return
    }
    void (async () => {
      try {
        const result = await getPublicKey()
        const publicKey = result.publicKey.trim()
        const syncKeyAgreementPublicKey = result.syncKeyAgreementPublicKey.trim()
        if (!publicKey || !syncKeyAgreementPublicKey) throw new Error('The sync helper did not return a sync encryption key.')
        if (!mountedRef.current) return
        updateSyncDeviceIdentity({ publicKey, syncKeyAgreementPublicKey })
        setPairingKeyError('')
        run({ ...identity, publicKey, syncKeyAgreementPublicKey })
      } catch (error) {
        if (mountedRef.current) showError(userFacingError(error, { action }))
      }
    })()
  }

  useEffect(() => {
    queueMicrotask(() => {
      if (schedulePairedDevicesRefresh) schedulePairedDevicesRefresh()
      else void refreshPairedDevices()
    })
  }, [refreshPairedDevices, schedulePairedDevicesRefresh])

  useEffect(() => {
    if (!syncingDeviceId || isSyncing || syncStatus.kind === 'idle') return
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) setSyncingDeviceId('')
    })
    return () => { disposed = true }
  }, [syncStatus.kind, isSyncing, syncingDeviceId])


  // Foreground re-fire: when the app becomes visible again, re-issue the last sync action
  // the user started. This recovers the case where the user denied the Local Network
  // prompt, enabled it later in iOS Settings, and came back — the advertise /
  // discovery then takes effect without a manual re-tap. No-op when nothing was started.
  useEffect(() => {
    function onForeground() {
      if (document.hidden) return
      // Only while the code is still showing: native keeps the live session's code, so
      // the QR on screen stays valid; a used or expired session isn't reopened.
      if (lastSyncActionRef.current === 'advertise' && activePairingSession && visibleInvitation && syncDeviceIdentity?.publicKey && syncDeviceIdentity?.syncKeyAgreementPublicKey) {
        sendSyncCommand({
          command: 'advertise',
          localDeviceId: syncDeviceIdentity.deviceId,
          localDeviceName: syncDeviceIdentity.deviceName,
          pairingSessionId: activePairingSession.pairingSessionId,
          nonce: activePairingSession.nonce,
          publicKey: syncDeviceIdentity.publicKey,
          syncKeyAgreementPublicKey: syncDeviceIdentity.syncKeyAgreementPublicKey,
        })
      } else if (lastSyncActionRef.current === 'scan') {
        sendSyncCommand({ command: 'scan' })
      }
    }
    document.addEventListener('visibilitychange', onForeground)
    window.addEventListener('focus', onForeground)
    return () => {
      document.removeEventListener('visibilitychange', onForeground)
      window.removeEventListener('focus', onForeground)
    }
  }, [activePairingSession, visibleInvitation, syncDeviceIdentity, sendSyncCommand])

  useEffect(() => {
    queueMicrotask(() => {
      void refreshSyncConflicts()
    })
    return syncConflictStore().subscribe?.(() => {
      void refreshSyncConflicts()
    })
  }, [conflictVaultsKey])

  useEffect(() => {
    if (!latestConflictSyncEventKey) return
    queueMicrotask(() => {
      void refreshSyncConflicts()
    })
  }, [latestConflictSyncEventKey])

  useEffect(() => {
    if (syncDeviceIdentity) return
    let disposed = false
    async function loadIdentity() {
      try {
        const identityStore = deviceIdentityStore()
        const settings = await identityStore.readAppSettings?.()
        // Main (Mac) or the native plugin (iOS) gave this device its id at boot: never mint one here.
        if (!identityStore.deviceIdentity) throw new Error('The device id is unavailable in this build.')
        const { deviceId } = await identityStore.deviceIdentity()
        const deviceInfo = await readLocalDeviceInfo(identityStore)
        const loadedIdentity = syncDeviceIdentityFromSettings(settings)
        // Never ask the helper for its keys here: the ask loads or makes them in the Keychain, so
        // it waits for a pairing (`withSyncKeys`). A new identity holds a renderer key until then.
        const identity = loadedIdentity
          ? syncDeviceIdentityWithDeviceInfo(loadedIdentity, deviceInfo)
          : await createSyncDeviceIdentity({ deviceId }, deviceInfo)
        if (disposed) return
        setSyncDeviceIdentity(identity)
        if (syncIdentityNeedsPersisted(loadedIdentity, identity)) {
          queueAppSettingsPatch({ bluetoothDeviceIdentity: identity }, identityStore)
        }
      } catch (error) {
        if (!disposed) setSyncError(userFacingError(error, { action: 'load the device identity' }))
      }
    }
    void loadIdentity()
    return () => { disposed = true }
  }, [syncDeviceIdentity, setSyncDeviceIdentity, setSyncError])

  const mountedRef = useRef(true)
  useEffect(() => () => { mountedRef.current = false }, [])

  function advertisePairingSession() {
    withSyncKeys('start secure pairing', advertiseWithIdentity)
  }

  function advertiseWithIdentity(identity: SyncDeviceIdentity) {
    let nextSession: SyncPairingSession
    try {
      nextSession = createSyncPairingSession()
    } catch (error) {
      const message = userFacingError(error, { action: 'start secure pairing' })
      setPairingKeyError(message)
      setSyncError(message)
      return
    }
    setActivePairingSession(nextSession)
    setPairingKeyError('')
    lastSyncActionRef.current = 'advertise'
    updateSyncDeviceIdentity(identity)
    sendSyncCommand({
      command: 'advertise',
      localDeviceId: identity.deviceId,
      localDeviceName: identity.deviceName,
      pairingSessionId: nextSession.pairingSessionId,
      nonce: nextSession.nonce,
      publicKey: identity.publicKey,
      syncKeyAgreementPublicKey: identity.syncKeyAgreementPublicKey,
    })
  }

  function pairTypedCode() {
    if (!canPair) return
    // A typed code (or a pasted QR payload); native finds the advertiser by the locator
    // the code derives, fetches its sealed offer and verifies it.
    sendPairCommand(syncPairingCode.trim())
  }

  function sendPairCommand(pairingCode: string) {
    withSyncKeys('pair this device', (identity) => sendSyncCommand({
      command: 'pair',
      pairingCode,
      localDeviceId: identity.deviceId,
      localDeviceName: identity.deviceName,
    }))
  }

  // Scan the other device's QR code (iPhone/iPad camera). The payload names the device
  // and pins its key fingerprint, so no device has to be picked first.
  async function scanAndPair() {
    if (!scanPairingCode) return
    setPairingKeyError('')
    try {
      const result = await scanPairingCode()
      if (result.cancelled || !result.payload) return
      sendPairCommand(result.payload)
    } catch (error) {
      // Z13: a denied camera is the permission owner's notice, with Open Settings.
      if (!reportPermissionDenial(error)) setSyncError(`${userFacingError(error, { action: 'start the QR scanner' })} Type the code instead.`)
    }
  }

  // Pair popup: opening clears any stale code; closing clears it again.
  function openPairPopup() {
    setSyncPairingCode('')
    setPairPopupOpen(true)
  }

  function closePairPopup() {
    setPairPopupOpen(false)
    setSyncPairingCode('')
  }

  function submitPairPopup() {
    if (!canPair) return
    pairTypedCode()
    closePairPopup()
  }

  function handlePairingCodeKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (isEnterKey(event) && canPair) {
      event.preventDefault()
      submitPairPopup()
    }
  }

  return (
    <section className="settings-panel sync-panel">
      <div className="settings-content">
        {showLanPairing ? (
        <>
        <section className="settings-section sync-identity-section">
          <div className="sync-identity-row">
            <div className="sync-identity-pair">
              <h2>{sections.identity.label}</h2>
              <input
                className="settings-text-input"
                aria-label="Device name"
                value={syncDeviceIdentity?.deviceName ?? ''}
                onChange={(event) => updateSyncDeviceIdentity({ deviceName: event.target.value })}
              />
            </div>
            <div className="sync-identity-pair">
              <h2>{sections.identity.idLabel}</h2>
              <span className="settings-readonly-value" role="textbox" aria-readonly="true" aria-label={sections.identity.idLabel}>
                {syncDeviceIdentity?.deviceId ?? ''}
              </span>
            </div>
          </div>
        </section>
        <section className="settings-section settings-inline-section sync-policy-section">
          <h2>Sync Policy</h2>
          <CheckboxInput controlClassName="sync-auto-toggle-row" label="Auto-sync" checked={autoSyncEnabled} onChange={setAutoSyncEnabled}>
            Auto-sync
          </CheckboxInput>
          <small className="settings-muted" aria-label="Last sync" aria-live="polite">
            {lastSyncedRelativeLabel(autoSyncLastRunByDevice)}
          </small>
        </section>
        </>
        ) : null}
        {remoteSyncSection}
        {showLanPairing ? (
        <>
        <section className="settings-section sync-pairing-section">
          <h2>Pair a device</h2>
          <HeightCollapse open={Boolean(latestPairedMessage)} className="sync-pair-status-collapse">
            {latestPairedMessage ? (
              <div className="sync-pair-status sync-pair-status-success motion-status-enter" role="status" aria-live="polite">
                {latestPairedMessage}
              </div>
            ) : null}
          </HeightCollapse>
          <div className="sync-pairing-role-grid">
            <section className="sync-pairing-role-card">
              <div
                className="sync-pairing-role-header"
                role="button"
                tabIndex={0}
                aria-expanded={expandedPairingRoles.first}
                onClick={() => togglePairingRole('first')}
                onKeyDown={(event) => { if (isEnterKey(event) || event.key === ' ') { event.preventDefault(); togglePairingRole('first') } }}
              >
                <div className="sync-pairing-role-heading">
                  <h3>1st Device</h3>
                  <p>Start here on the device you want the 2nd device to find.</p>
                </div>
                {expandedPairingRoles.first
                  ? <ChevronDown className="sync-pairing-role-chevron" size={18} aria-hidden="true" />
                  : <ChevronRight data-directional className="sync-pairing-role-chevron" size={18} aria-hidden="true" />}
              </div>
              <HeightCollapse open={expandedPairingRoles.first} className="sync-pairing-role-collapse">
                <div className="sync-pairing-role-body">
                  <div className="settings-action-list">
                    <TextButton icon={<KeyRound />} onClick={advertisePairingSession}>
                      {sections.advertise.label}
                    </TextButton>
                  </div>
                  {pairingKeyError ? <small className="settings-muted">{pairingKeyError}</small> : null}
                  <HeightCollapse open={Boolean(visibleInvitation)} className="sync-pairing-code-collapse">
                    {visibleInvitation ? (
                      <div className="sync-pairing-code-panel motion-status-enter" aria-live="polite">
                        <span>{sections.pairDevice.visibleCodeLabel}</span>
                        <QrCode className="sync-pairing-qr" modules={visibleInvitation.qrModules} label="Pairing QR code" />
                        <strong className="sync-pairing-code-text" aria-label="Pairing code">{visibleInvitation.code}</strong>
                        <p>Keep this screen open. On the 2nd device, tap {sections.scanQr.label} and point the camera at this QR code — or tap {sections.typeCode.label} and type the code. It works once, for 2 minutes.</p>
                      </div>
                    ) : null}
                  </HeightCollapse>
                  {!visibleInvitation ? (
                    pairingCodeLocked
                      ? <small className="settings-muted">Too many wrong codes. Tap {sections.advertise.label} to create a new one.</small>
                      : pairingCodeExpired
                        ? <small className="settings-muted">Pairing code expired. Tap {sections.advertise.label} to create a new one.</small>
                        : <small className="settings-muted">Not currently discoverable.</small>
                  ) : null}
                </div>
              </HeightCollapse>
            </section>

            <section className="sync-pairing-role-card">
              <div
                className="sync-pairing-role-header"
                role="button"
                tabIndex={0}
                aria-expanded={expandedPairingRoles.second}
                onClick={() => togglePairingRole('second')}
                onKeyDown={(event) => { if (isEnterKey(event) || event.key === ' ') { event.preventDefault(); togglePairingRole('second') } }}
              >
                <div className="sync-pairing-role-heading">
                  <h3>2nd Device</h3>
                  <p>Use this on the device that will scan the QR code or type the code.</p>
                </div>
                {expandedPairingRoles.second
                  ? <ChevronDown className="sync-pairing-role-chevron" size={18} aria-hidden="true" />
                  : <ChevronRight data-directional className="sync-pairing-role-chevron" size={18} aria-hidden="true" />}
              </div>
              <HeightCollapse open={expandedPairingRoles.second} className="sync-pairing-role-collapse">
              <div className="sync-pairing-role-body">
              <div className="settings-action-list">
                {scanPairingCode ? (
                  <TextButton icon={<ScanLine />} onClick={() => void scanAndPair()}>
                    {sections.scanQr.label}
                  </TextButton>
                ) : null}
                <TextButton icon={<Link2 />} onClick={openPairPopup}>
                  {sections.typeCode.label}
                </TextButton>
              </div>
              <HeightCollapse open={Boolean(currentPairStatus && syncStatus.kind !== 'success')} className="sync-pair-status-collapse">
                {currentPairStatus && syncStatus.kind !== 'success' ? (
                  <div className={`sync-pair-status sync-pair-status-${syncStatus.kind} motion-status-enter`} role="status" aria-live="assertive">
                    {currentPairStatus}
                  </div>
                ) : null}
              </HeightCollapse>
              <small className="settings-muted">
                {scanPairingCode ? 'Scan the QR code on the 1st device, or ' : ''}Tap {sections.typeCode.label} and type the code shown under its QR code.
              </small>
              </div>
              </HeightCollapse>
            </section>
          </div>
        </section>
        <section className="settings-section settings-inline-section">
          <h2>Devices</h2>
          {deviceFilterApplicable.paired || deviceFilterApplicable.reachable || deviceFilterApplicable.connected ? (
          <div className="sync-device-filter-bar">
            <div className="sync-device-filters" role="group" aria-label="Device filters">
              {deviceFilterApplicable.paired ? (
                <CheckboxInput controlClassName="sync-auto-toggle-row" label="Paired" checked={deviceFilters.paired} onChange={(checked) => setDeviceFilters((current) => ({ ...current, paired: checked }))}>
                  Paired
                </CheckboxInput>
              ) : null}
              {deviceFilterApplicable.reachable ? (
                <CheckboxInput controlClassName="sync-auto-toggle-row" label="Reachable" checked={deviceFilters.reachable} onChange={(checked) => setDeviceFilters((current) => ({ ...current, reachable: checked }))}>
                  Reachable
                </CheckboxInput>
              ) : null}
              {deviceFilterApplicable.connected ? (
                <CheckboxInput controlClassName="sync-auto-toggle-row" label="Connected" checked={deviceFilters.connected} onChange={(checked) => setDeviceFilters((current) => ({ ...current, connected: checked }))}>
                  Connected
                </CheckboxInput>
              ) : null}
            </div>
          </div>
          ) : null}
          {visibleDeviceRows.length > 0 ? (
            <ul className="sync-device-list" aria-label="Devices">
              {visibleDeviceRows.map((row) => {
                const rowSyncReasons = syncDisabledReasons({ id: row.id }, localIdentity, isSyncing)
                // The device name is the prominent line; show the id as a separate
                // page-styled line below it (only when the name is a real name, to
                // avoid repeating the id when there's no name).
                const displayName = row.name && row.name !== row.id ? row.name : null
                // Connection state as a colored badge (clearer than a run-on bullet line);
                // the rest (paired flag, last seen/sync) stays as the muted metadata line.
                const connectionState = connectedDeviceIds.has(row.id) ? 'connected'
                  : row.reachable ? 'reachable'
                  : row.paired ? 'unreachable' : 'nearby'
                // For a live connection, show which side reached which: outbound = we
                // dialed them, inbound = they dialed us.
                const connectedLabel = row.connectionDirection ? `Connected (${row.connectionDirection})` : 'Connected'
                const stateLabel = { connected: connectedLabel, reachable: 'Reachable', unreachable: 'Not reachable', nearby: 'Nearby' }[connectionState]
                const deviceMeta = [
                  row.paired ? 'Paired' : null,
                  `last seen ${row.lastSeen}`,
                  row.lastSync ? `last sync ${row.lastSync}` : null,
                ].filter(Boolean).join(' · ')
                return (
                  <li className="sync-device-row" key={row.id}>
                    <div className="sync-device-row-main">
                      <strong className="sync-device-row-name">{displayName ?? deviceIdWithDashBreaks(row.id)}</strong>
                      {displayName ? <span className="sync-device-row-id">{deviceIdWithDashBreaks(row.id)}</span> : null}
                      <small className="sync-device-row-info">
                        <span className={`sync-device-state sync-device-state-${connectionState}`}>{stateLabel}</span>
                        {deviceMeta ? ` · ${deviceMeta}` : ''}
                      </small>
                      {row.paired && !platformRuntimePolicy().isMobileBuild ? <PairedDeviceOllamaShareLine /> : null}
                    </div>
                    <div className="settings-action-list sync-device-row-actions">
                      {row.paired ? (() => {
                        const rowIsSyncing = isSyncing && syncingDeviceId === row.id
                        return (
                        <TextButton
                          className={cx(rowIsSyncing && 'is-syncing')}
                          icon={<RefreshActionIcon />}
                          disabled={rowSyncReasons.length > 0 || rowIsSyncing}
                          title={rowIsSyncing ? 'Syncing…' : rowSyncReasons[0]}
                          onClick={() => { setSyncingDeviceId(row.id); sendSyncCommand({ command: 'sync', deviceId: row.id, deviceName: row.name }) }}
                        >
                          {rowIsSyncing ? 'Syncing…' : sections.pairedDevices.syncLabel}
                        </TextButton>
                        )
                      })() : null}
                      {/* Forget is available for every device, not just paired ones —
                          it also clears any stale/revoked trust entry left over for a
                          device that no longer shows as paired (e.g. after an error or
                          reinstall). Paired → "Unpair" (revokes + notifies the peer);
                          otherwise → "Forget". The native revoke no-ops safely when
                          there's no trust entry. */}
                      <TextButton
                        icon={<Unplug />}
                        title={row.paired ? undefined : 'Clear any stored trust for this device'}
                        onClick={() => void confirmAndRevokeDevice(row.id, row.name, row.paired)}
                      >
                        {row.paired ? sections.pairedDevices.revokeLabel : 'Forget'}
                      </TextButton>
                    </div>
                    {/* Why Sync is disabled, shown inline — a title tooltip is invisible on
                        touch devices, so an iPhone user would see a dead button with no reason. */}
                    {row.paired && rowSyncReasons.length > 0 && !(isSyncing && syncingDeviceId === row.id) ? (
                      <small className="sync-device-row-reason settings-muted">{rowSyncReasons[0]}</small>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : (
            <small className="settings-muted">
              {unifiedDeviceRows.length === 0
                ? pairedDevicesStatus.kind === 'error'
                  ? 'Paired devices could not be loaded from Keychain. Unlock the device or reopen the app.'
                  : 'No paired or nearby devices yet. Use Pair a Device above.'
                : 'No devices match the selected filters.'}
            </small>
          )}
          {pairedDevicesStatus.kind === 'refreshing' ? <small className="settings-muted">Refreshing paired devices…</small> : null}
        </section>
        {syncError ? <NoticeCard title={meta.errorTitle} message={syncError} onDismiss={() => setSyncError('')} /> : null}
        {pairedDevicesStatus.kind === 'error' ? <NoticeCard title={meta.errorTitle} message={pairedDevicesStatus.message} dismissLabel="Retry" onDismiss={() => void refreshPairedDevices()} /> : null}
        </>
        ) : null}
        <section className="settings-section">
          <h2>Conflict Inbox{groupedConflicts.length > 0 ? <span className="sync-conflict-count" aria-label={`${groupedConflicts.length} conflicts need attention`}>{groupedConflicts.length}</span> : null}</h2>
          {syncConflictError ? <NoticeCard title="Sync Conflicts" message={syncConflictError} onDismiss={() => setSyncConflictError('')} /> : null}
          {undoableObjects.length > 0 ? (
            <div className="sync-conflict-undo" role="status">
              <span>Resolved {undoableObjects.length} object{undoableObjects.length === 1 ? '' : 's'}.</span>
              <TextButton onClick={() => void undoLastResolution()}>Undo</TextButton>
              <TextButton aria-label="Dismiss" onClick={() => setUndoableObjects([])}>Dismiss</TextButton>
            </div>
          ) : null}
          {groupedConflicts.length > 0 ? <small className="settings-muted">Resolve these conflicts, then run Sync again.</small> : null}
          {conflictSections.map((section) => (
            <div className="sync-conflict-vault" key={section.vault.path} aria-label={showConflictVaultNames ? `Conflicts in ${section.vault.name}` : undefined} role={showConflictVaultNames ? 'group' : undefined}>
              {showConflictVaultNames && (section.groups.length > 0 || section.error) ? <h3 className="sync-conflict-vault-name">{section.vault.name}</h3> : null}
              {section.error ? (
                <small className="settings-muted">{showConflictVaultNames ? `Conflict inbox of ${section.vault.name} could not be loaded: ${section.error}` : `Conflict inbox could not be loaded: ${section.error}`}</small>
              ) : null}
              {section.heldDeletions.length > 0 ? (
                <div className="settings-action-list sync-conflict-list" aria-label="Held deletions">
                  {section.heldDeletions.map((review) => (
                    <div className="sync-conflict-row" key={review.key}>
                      <div className="sync-conflict-summary">
                        <strong>{heldDeletionSummary(review, deviceNameById.get(review.deviceId) ?? review.deviceId)}</strong>
                        <small className="settings-muted">Held back: every other change from that sync applied, and these files are still here.</small>
                        <ul className="sync-held-deletion-paths" aria-label="Held files">
                          {review.paths.map((path) => <li key={path}>{path}</li>)}
                        </ul>
                      </div>
                      <div className="sync-conflict-decision-row">
                        <TextButton onClick={() => void settleHeldDeletion(review, 'apply')}>Apply deletions</TextButton>
                        <TextButton onClick={() => void settleHeldDeletion(review, 'keep')}>Keep mine</TextButton>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              {section.keptHistories.length > 0 ? (
                <div className="settings-action-list sync-conflict-list" aria-label="Kept histories">
                  {section.keptHistories.map((review) => (
                    <div className="sync-conflict-row" key={review.key}>
                      <div className="sync-conflict-summary">
                        <strong>{`You kept this device's history over ${review.deviceName}'s`}</strong>
                        <small className="settings-muted">{`Sync with ${review.deviceName} stays paused. Ask again to choose once more: the next sync asks.`}</small>
                      </div>
                      <div className="sync-conflict-decision-row">
                        <TextButton onClick={() => void askAboutKeptHistoryAgain(review)}>Ask again</TextButton>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              {section.groups.length > 0 ? (
                <div className="settings-action-list sync-conflict-list">
                  {section.groups.map((group) => (
                    <div className="sync-conflict-row" key={group.key}>
                      <div className="sync-conflict-summary">
                        <strong>{group.objectPath}</strong>
                        <small className="settings-muted">
                          {conflictGroupSummary(group)}
                        </small>
                      </div>
                      <div className="sync-conflict-decision-row">
                        <TextButton onClick={() => openConflictResolve(group)}>Resolve</TextButton>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          {groupedConflicts.length === 0 && !conflictSections.some((section) => section.error || section.heldDeletions.length > 0 || section.keptHistories.length > 0) ? (
            <small className="settings-muted">No sync conflicts.</small>
          ) : null}
        </section>
        <section className="settings-section">
          <h2>{sections.status.label}</h2>
          {latestEvents.length > 0 ? (
            <ul className="sync-event-list" aria-label={sections.status.label}>
              {latestEvents.map((event, index) => (
                <li className="sync-event-row" key={`${event.kind}:${event.commandId ?? event.receivedAt ?? index}:${event.receivedOrder ?? index}`}>
                  <time dateTime={event.receivedAt ?? event.device?.lastSeenAt}>
                    {syncEventTimestampLabel(event)} <span aria-hidden="true">·</span> {syncEventDescription(event, deviceNameById)}
                  </time>
                </li>
              ))}
            </ul>
          ) : <small className="settings-muted">{sections.status.emptyLabel}</small>}
        </section>
      </div>
      {pairPopupPresence.present ? (
        <CenteredPopup
          open={pairPopupOpen}
          title="Pair"
          ariaLabel="Pair with a typed code"
          size="sm"
          closeLabel="Close pair dialog"
          onClose={closePairPopup}
          className="sync-pair-popup"
          actions={(
            <>
              <TextButton onClick={closePairPopup}>Cancel</TextButton>
              <TextButton icon={<Link2 />} disabled={!canPair} onClick={submitPairPopup}>
                {sections.pairDevice.submitLabel}
              </TextButton>
            </>
          )}
        >
            <p className="sync-pair-popup-copy">Type the code shown under the QR code on the other device.</p>
            <TextInput
              label="Pairing Code"
              className="sync-pair-code-input"
              autoFocus
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              blurOnEnter={false}
              value={syncPairingCode}
              placeholder={LAN_PAIRING_CODE_PLACEHOLDER}
              invalid={lanPairingCodeEntry(syncPairingCode) === 'invalid'}
              onChange={(value) => setSyncPairingCode(formatLanPairingCodeInput(value))}
              onKeyDown={handlePairingCodeKeyDown}
            />
            {(() => {
              // The "type the code" instruction is already shown above the field,
              // so drop that reason here to avoid duplicating it.
              const popupReasons = pairReasons.filter((reason) => reason !== PAIRING_CODE_ENTRY_REASON)
              return popupReasons.length > 0 ? (
                <ul className="sync-pair-disabled-reasons" aria-label="Pair unavailable reasons">
                  {popupReasons.map((reason) => <li key={reason}>{reason}</li>)}
                </ul>
              ) : null
            })()}
        </CenteredPopup>
      ) : null}
      {activeConflictGroup ? (
        <CenteredPopup
          open={Boolean(activeConflictKey)}
          title={`Resolve ${activeConflictGroup.objectPath}`}
          ariaLabel={`Resolve ${activeConflictGroup.objectPath}`}
          size="md"
          closeLabel="Close conflict resolver"
          onClose={() => setActiveConflictKey(null)}
          className="sync-conflict-modal"
          actions={activeConflictGroup.droppedFields ? (
            <>
              <TextButton onClick={() => setActiveConflictKey(null)}>Cancel</TextButton>
              <TextButton onClick={() => void applyConflictGroup(activeConflictGroup, 'local')}>Discard</TextButton>
              <TextButton onClick={() => void applyConflictGroup(activeConflictGroup, 'remote')}>Restore</TextButton>
            </>
          ) : (
            <>
              <TextButton onClick={() => setActiveConflictKey(null)}>Cancel</TextButton>
              <TextButton onClick={() => void applyConflictGroup(activeConflictGroup)}>Apply</TextButton>
            </>
          )}
        >
            <p className="settings-muted">{conflictGroupExplanation(activeConflictGroup)}</p>
            {activeConflictGroup.droppedFields ? (
              <pre className="sync-conflict-removed-lines" aria-label="Removed lines">{droppedFieldsRemovedLines(activeConflictGroup).join('\n')}</pre>
            ) : (
            <div className="sync-conflict-field-list">
              {activeConflictGroup.fields.map((field) => (
                <div className="sync-conflict-field-diff" key={field.entryId}>
                  <strong>{conflictFieldLabel(activeConflictGroup.objectPath, field.field)}</strong>
                  {field.reason ? <small className="settings-muted">{conflictFieldReasonLabel(field.reason)}</small> : null}
                  <div className="sync-conflict-diff" role="radiogroup" aria-label={`Choose a value for ${conflictFieldLabel(activeConflictGroup.objectPath, field.field)}`}>
                    {renderConflictSide(field, 'local', activeConflictGroup.device, activeConflictGroup.objectPath)}
                    {renderConflictSide(field, 'remote', activeConflictGroup.device, activeConflictGroup.objectPath)}
                  </div>
                </div>
              ))}
            </div>
            )}
        </CenteredPopup>
      ) : null}
    </section>
  )
}
