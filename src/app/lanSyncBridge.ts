import { type SyncCommand, type SyncEvent, syncCommand } from './syncBridge'

export type LanSyncCommand = SyncCommand
export type LanSyncEvent = SyncEvent

export function lanSyncCommand(command: Omit<LanSyncCommand, 'id'> & { id?: string }): LanSyncCommand {
  return syncCommand(command)
}
