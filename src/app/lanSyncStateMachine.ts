/**
 * LAN sync state-machine helpers — sibling to {@link ./syncStateMachine}.
 *
 * The status/paired-device/event-dedup helpers are transport-neutral (they
 * operate on the shared command/event protocol), so they are re-exported here
 * under LAN-friendly names. Only the event-limit constant is restated so the
 * LAN tab can be tuned independently later.
 */
export {
  SYNC_EVENT_LIMIT as LAN_SYNC_EVENT_LIMIT,
  
  syncCommandErrorMessage as lanSyncCommandErrorMessage,
  isPairingBlockingStatus,
  
  isAutomaticSyncTransportStart,
  commandPrimesSyncTransport,
  commandShouldClearVisibleError,
  
  isDuplicateDiscoveryOrReachabilityEvent,
  mergeDuplicateDiscoveryOrReachabilityEvent,
  isFeedVisibleSyncEvent,
  pairedDevicesFromNativeDevices,
  syncStatusError as lanSyncStatusError,
  syncStatusWithErrorText as lanSyncStatusWithErrorText,
  SYNC_PAIRED_DEVICES_IDLE as LAN_PAIRED_DEVICES_IDLE,
} from './syncStateMachine'

export type {
  SyncStatus as LanSyncStatus,
  SyncPairedDevice as LanPairedDevice,
  SyncPairedDevicesStatus as LanPairedDevicesStatus,
} from './syncStateMachine'
