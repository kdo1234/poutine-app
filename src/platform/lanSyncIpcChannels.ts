/**
 * app:lanSync* rows of the IPC channel table. ipcComposition.ts spreads them
 * into the runtime table. Handlers live in electron/lanSyncIpc.ts.
 */
import { invoke, v } from './ipcContract'
import type { RendererPairedDevice, SyncCommand } from './syncBridgeTypes'
import type { SyncErrorClass } from './nativeContracts.generated'

export const lanSyncIpcChannels = {
  'app:lanSyncConfigure': invoke<{ ok: true } | { ok: false; reason: 'not-mounted' }>()(v.shape<{ deviceId?: string; deviceName?: string; repoPath?: string }>()({
    deviceId: v.optional(v.string),
    deviceName: v.optional(v.string),
    repoPath: v.optional(v.string),
  })),
  'app:lanSyncMountRepo': invoke<{ ok: true }>()(v.string),
  'app:lanSyncUnmountRepo': invoke<{ ok: true }>()(v.string),
  'app:lanSyncForgetRepo': invoke<{ ok: true }>()(v.string),
  'app:lanSyncCommand': invoke<{ ok: true; commandId: string; pairingInvitation?: { pairingSessionId: string; uri: string; code: string; qrModules: string[] } } | { ok: false; errorClass?: SyncErrorClass; message: string }>()(v.shape<SyncCommand>()({
    id: v.string,
    op: v.optional(v.opId),
    command: v.literals<SyncCommand['command']>()({ start_sync_transport: true, scan: true, advertise: true, pair: true, rotate_key: true, revoke: true, forget: true, notify_unpair: true, sync: true, get_identity: true, set_local_device_name: true, set_ollama_share: true, flush_drafts_done: true, cancel: true, list_conflicts: true, resolve_conflict: true, resolve_conflict_group: true, promote_conflict_copy: true, discard_conflict_copy: true, resolve_held_deletion: true, resolve_unrelated_history: true, list_paired_devices: true, clear_paired_devices: true, set_remote_sync_config: true, remote_sync_now: true, remote_sync_push: true, remote_sync_verify: true, remote_clone: true, erase_remote_note_history: true, set_peer_endpoint: true, set_auto_sync: true, reconnect_peers: true, sync_all_peers: true, add_repo: true, remove_repo: true, forget_repo: true, queue_hold_granted: true, exchange_heads: true, send_bundle: true, receive_bundle: true, wake_peer: true }),
    deviceId: v.optional(v.string),
    deviceName: v.optional(v.string),
    localDeviceId: v.optional(v.string),
    localDeviceName: v.optional(v.string),
    pairingSessionId: v.optional(v.string),
    nonce: v.optional(v.string),
    pairingCode: v.optional(v.string),
    keyAgreementPublicKey: v.optional(v.string),
    syncKeyAgreementPublicKey: v.optional(v.string),
    publicKey: v.optional(v.union(v.string, v.arrayOf(v.number))),
    localPublicKey: v.optional(v.union(v.string, v.arrayOf(v.number))),
    localSyncKeyAgreementPublicKey: v.optional(v.string),
    newPublicKey: v.optional(v.union(v.string, v.arrayOf(v.number))),
    rotationSignature: v.optional(v.string),
    reason: v.optional(v.string),
    localHeads: v.optional(v.record(v.unknown)),
    manifest: v.optional(v.record(v.unknown)),
    bundlePath: v.optional(v.string),
    plan: v.optional(v.record(v.unknown)),
    conflictId: v.optional(v.string),
    decision: v.optional(v.string),
    resolutions: v.optional(v.arrayOf(v.shape<NonNullable<SyncCommand['resolutions']>[number]>()({ id: v.string, decision: v.string, value: v.optional(v.string) }))),
    remoteUrl: v.optional(v.string),
    remoteUsername: v.optional(v.string),
    remoteToken: v.optional(v.string),
    remoteTokenVaultKey: v.optional(v.string),
    ollamaPort: v.optional(v.nullable(v.number)),
    peerHost: v.optional(v.string),
    peerPort: v.optional(v.number),
    enabled: v.optional(v.boolean),
    joinVault: v.optional(v.boolean),
    repoPath: v.optional(v.string),
    objectPath: v.optional(v.string),
    previewOnly: v.optional(v.boolean),
  })),
  'app:lanSyncGetIdentity': invoke<{ publicKey: string; syncKeyAgreementPublicKey: string }>()(),
  'app:lanSyncListPairedDevices': invoke<RendererPairedDevice[]>()(),
  'app:lanSyncClearPairedDevices': invoke<{ ok: true; count: number }>()(),
} as const
