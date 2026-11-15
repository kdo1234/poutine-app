import type { ConflictInboxEntryKind, HeldSyncDeletion, SyncConflictFieldChange, UnrelatedSyncHistory } from './syncConflictTypes'
import type { rendererOnlySyncCommandNames, rendererOnlySyncEventKinds, SyncErrorClass, SyncHelperCommandName, SyncHelperEventKind } from './nativeContracts.generated'
import type { VaultIdAdoption } from '../domain/vaultIdAdoption'

/**
 * Wire command names come from shared/contracts/native/lan-sync-helper.json
 * (the Mac helper's stdio protocol); the renderer-only ones are mapped to
 * plugin calls by the iOS LanSync adapter and rejected by the Mac helper.
 */
export type SyncCommandName = SyncHelperCommandName | typeof rendererOnlySyncCommandNames[number]

type SyncConflictResolutionInput = { id: string; decision: string; value?: string }

export type SyncPairedDeviceWire = {
  deviceId: string
  deviceName?: string
  publicKey: string
  keyAgreementPublicKey: string
  keyId: string
  isRevoked: boolean
  /** RD-5: the peer's platform and when it was last seen (ISO), from its signed heads; absent until its first sync. */
  platform?: 'mac' | 'ios'
  /** The peer's IANA time zone from its signed heads. Absent, or dropped when the id was not a real zone. */
  timeZone?: string
  lastSeenAt?: string
  /** L2: main-process only — stripped before the list reaches a renderer (electron/lanSyncEventTags.ts). */
  wake?: LanPeerWakeInfo
}

/** A paired device as the renderer's `listBluetoothPairedDevices` returns it (the trust store, both platforms). */
export type RendererPairedDevice = Omit<SyncPairedDeviceWire, 'wake'>

export type SyncCommand = {
  id: string
  /** Operation id of the invoke that wrote this helper line. Absent outside an invoke. */
  op?: string
  command: SyncCommandName
  deviceId?: string
  deviceName?: string
  localDeviceId?: string
  localDeviceName?: string
  pairingSessionId?: string
  nonce?: string
  /** pair: the scanned QR payload (poutine-pair:v2?…) or the typed pairing code. */
  pairingCode?: string
  keyAgreementPublicKey?: string
  syncKeyAgreementPublicKey?: string
  publicKey?: number[] | string
  localPublicKey?: number[] | string
  localSyncKeyAgreementPublicKey?: string
  newPublicKey?: number[] | string
  /** rotate_key: base64 DER signature by the peer's currently pinned key (PairingKeyRotation). */
  rotationSignature?: string
  reason?: string
  localHeads?: Record<string, unknown>
  manifest?: Record<string, unknown>
  bundlePath?: string
  plan?: Record<string, unknown>
  conflictId?: string
  decision?: string
  resolutions?: SyncConflictResolutionInput[]
  // Remote git relay args (set_remote_sync_config / remote_sync_verify). A
  // stored token is referenced by `remoteTokenVaultKey` and filled in by the
  // Electron main process; `remoteToken` is only set for a token the user just
  // typed. Either way it only transits IPC + the helper's stdin, never disk.
  remoteUrl?: string
  remoteUsername?: string
  remoteToken?: string
  remoteTokenVaultKey?: string
  // set_ollama_share: the local Ollama port to share with paired devices over the
  // encrypted LAN relay, or null to stop sharing (the default).
  ollamaPort?: number | null
  // set_peer_endpoint: peerHost defaults to 127.0.0.1 in the helper.
  peerHost?: string
  peerPort?: number
  // set_auto_sync: the LAN auto-sync switch.
  enabled?: boolean
  // sync: the user chose Join on a vault_join needs_consent (J4-1), so this sync may merge
  // this vault into the peer's although it holds objects.
  joinVault?: boolean
  // Multi-vault: the vault repo a repo-scoped command targets (sync, conflicts,
  // Remote Sync, members signing) or add_repo/remove_repo registers. Absent =
  // the helper's first repo.
  repoPath?: string
  /** erase_remote_note_history: the note file to drop, `note/<one>.md`. */
  objectPath?: string
  /** erase_remote_note_history: report the commit count and do not move the branch or push. */
  previewOnly?: boolean
}

/** Wire event kinds from the helper contract, plus renderer-synthesized ones. */
export type SyncEventKind = SyncHelperEventKind | typeof rendererOnlySyncEventKinds[number]

type SyncConflictEntryWire = {
  id: string
  objectPath: string
  objectType: string
  device: string
  autoMergedFields: string[]
  pendingFields: string[]
  fieldChanges?: SyncConflictFieldChange[]
  conflictCopyPath?: string
  manualMergePath?: string
  lifecycle: 'temporary' | 'promoted'
  detectedAt: string
  entryKind?: ConflictInboxEntryKind
}

export type SyncEvent = {
  commandId?: string
  /** Main's id for one event it sends to every window (Electron): its key in the persisted LAN event log. */
  eventId?: string
  /** Vault repo a repo-scoped event belongs to (tagged by the helper's per-vault context; absent on device-level events and single-vault bridges). */
  repoPath?: string
  /** Durable vault id of that repo, when the emitter knows it. */
  vaultId?: string
  /** On a `joined` vault_join: the id the vault had and the one it took from the peer (the app-settings owner carries the vault's settings over). */
  vaultIdAdoption?: VaultIdAdoption
  kind: SyncEventKind
  status?: string
  passive?: boolean
  /** A successful sync_complete that only pushed this device's heads (native `SyncResult.headsOnly`): the peer runs the real exchange. */
  headsOnly?: boolean
  /** An error raised while advertising this device for pairing (class pairing, set natively): it ends the pairing session. */
  advertiseFailure?: boolean
  /** A progress line about this device's pairing (native `SyncProgressSource.pairing`): device-level, so it names no vault. */
  pairingProgress?: boolean
  conflicts?: number
  message?: string
  /** W1: a failure event's class (shared/contracts/native/lan-sync-helper.json `errorClasses`), set natively where the error is thrown. */
  errorClass?: SyncErrorClass
  device?: {
    id: string
    name: string
    accepted?: boolean
    peripheralId?: string
    publicKey?: number[] | string
    pairingSessionId?: string
    nonce?: string
    keyAgreementPublicKey?: string
    syncKeyAgreementPublicKey?: string
    lastSeenAt?: string
    // peer_ollama only: whether this paired peer shares its local Ollama over the
    // encrypted LAN relay (from its signed heads; see src/app/remoteOllamaModels.ts).
    ollamaShared?: boolean
  }
  heads?: Record<string, unknown>
  bundlePath?: string
  errorCode?: string
  changedPaths?: Array<{ path: string; status: string }>
  conflictEntries?: SyncConflictEntryWire[]
  /** On a `conflicts` reply: the peers' mass deletions this vault holds back (Y2). */
  heldDeletions?: HeldSyncDeletion[]
  /** SY6: on a `conflicts` reply, the open questions about a peer's unrelated (restored) history. */
  unrelatedHistories?: UnrelatedSyncHistory[]
  conflictId?: string
  conflictDecision?: string
  objectPath?: string
  pairedDevices?: SyncPairedDeviceWire[]
  direction?: 'inbound' | 'outbound' | 'remote'
  /** L2 `peer_wake_info`: how a paired peer can be woken. Main-process only (electron/lanSyncEventTags.ts). */
  wake?: LanPeerWakeInfo
  /** L2 `peers_pending`: paired device ids still missing this vault's latest commit. Main-process only. */
  deviceIds?: string[]
  /** erase_remote_note_history: commits the rewrite changed or dropped. */
  rewrittenCommits?: number
}

/** A paired peer's authenticated wake info (L2): APNs token (iPhone/iPad) or Ethernet MACs (Mac). */
export type LanPeerWakeInfo = { apnsToken?: string; apnsTopic?: string; apnsEnvironment?: string; ethernetMACs: string[] }

/** The device facts the host reports (`getBluetoothDeviceInfo`) that sync uses to name this device. */
export type SyncDeviceInfo = {
  kind?: string
  deviceId?: string
  name?: string
  modelName?: string
  systemName?: string
  systemVersion?: string
  displayName?: string
}
