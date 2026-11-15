/**
 * Which transport produced a helper sync event. The remote git relay rides
 * the same helper event stream as LAN sync; the Mac helper tags every relay
 * event `direction: "remote"` (MacRemoteGitSyncService.map), and the relay's
 * terminal result is `remote_sync_status`. LAN UI state (status line, retry
 * and conflict blocks, last-run) must ignore these (sync-git #14); the sync
 * event log and the persistent sync status indicator still record them.
 */
export function isRemoteRelaySyncEvent(event: { kind?: string; direction?: unknown }): boolean {
  return event.direction === 'remote' || event.kind === 'remote_sync_status'
}
