/**
 * Who answers each desktop sync command on each system (PORT-2). The names come from the helper's
 * contract (shared/contracts/native/lan-sync-helper.json) and `Record` requires every one, so a new
 * command does not compile until Linux and Windows say what happens to it.
 * syncCommandRoutes.test.ts holds the Git program's own command list against this table, and
 * win32/remoteGitExe.test.ts asks the built program for every command routed to it.
 */
import type { SyncHelperCommandName } from '../../src/platform/nativeContracts.generated'
import { hostPlatform } from './host.ts'

/**
 * - `lan-helper`: the Mac helper (every command on a Mac).
 * - `git-remote`: one `PoutineGitRemote` Remote Sync round.
 * - `git-conflicts`: one `PoutineGitRemote` conflict-inbox command.
 * - `main`: main keeps what it needs from the command, so nothing else runs.
 * - `no-lan`: housekeeping for LAN sync, which this system has not got. Nobody waits for it.
 * - `unsupported`: someone may wait for an answer, so the caller gets an error at once. The
 *   interface must not offer it here (the `lanSync` capability is off).
 */
export type SyncCommandRoute = 'lan-helper' | 'git-remote' | 'git-conflicts' | 'main' | 'no-lan' | 'unsupported'

type OtherRoutes = Record<'linux' | 'win32', Exclude<SyncCommandRoute, 'lan-helper'>>

const same = (route: OtherRoutes['linux']): OtherRoutes => ({ linux: route, win32: route })

const gitRemote = same('git-remote')
const gitConflicts = same('git-conflicts')
const noLan = same('no-lan')
const unsupported = same('unsupported')

export const syncCommandRoutes: Record<SyncHelperCommandName, OtherRoutes> = {
  set_remote_sync_config: same('main'),
  remote_sync_now: gitRemote,
  remote_sync_push: gitRemote,
  remote_sync_verify: gitRemote,
  remote_clone: gitRemote,
  erase_remote_note_history: gitRemote,

  list_conflicts: gitConflicts,
  resolve_conflict: gitConflicts,
  resolve_conflict_group: gitConflicts,
  promote_conflict_copy: gitConflicts,
  discard_conflict_copy: gitConflicts,
  resolve_held_deletion: gitConflicts,
  resolve_unrelated_history: gitConflicts,

  start_sync_transport: noLan,
  set_local_device_name: noLan,
  set_ollama_share: noLan,
  flush_drafts_done: noLan,
  cancel: noLan,
  set_peer_endpoint: noLan,
  set_auto_sync: noLan,
  reconnect_peers: noLan,
  sync_all_peers: noLan,
  add_repo: noLan,
  remove_repo: noLan,
  forget_repo: noLan,
  queue_hold_granted: noLan,

  scan: unsupported,
  advertise: unsupported,
  pair: unsupported,
  rotate_key: unsupported,
  revoke: unsupported,
  forget: unsupported,
  notify_unpair: unsupported,
  sync: unsupported,
  get_identity: unsupported,
  list_paired_devices: unsupported,
  clear_paired_devices: unsupported,
}

/** The route of one command. A system that is neither Linux nor Windows is served as a Mac. */
export function syncCommandRoute(command: string, platform: NodeJS.Platform = hostPlatform()): SyncCommandRoute {
  if (platform !== 'linux' && platform !== 'win32') return 'lan-helper'
  const row = (syncCommandRoutes as Partial<Record<string, OtherRoutes>>)[command]
  return row ? row[platform] : 'unsupported'
}

export const unsupportedSyncCommandMessage = (command: string) => `This computer does not support the sync command "${command}".`
