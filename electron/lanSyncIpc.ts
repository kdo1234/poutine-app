/**
 * app:lanSync* IPC. The helper child, the pre-configure queue, the pending-command
 * map and the stdin write stay in electron/main.ts and are passed in. This module
 * does not close over main's locals.
 */
import { isAbsolute } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { isSyncCommand, type SyncCommand, type SyncCommandName, type SyncEvent } from '../src/app/syncBridge'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { pairedDevicesForRenderer } from './lanSyncEventTags'
import { awaitPairingInvitation, type HelperPairingInvitation } from './lanSyncPairingInvitation'
import { syncErrorClass } from '../src/app/syncErrors'
import type { LanSyncRepoSet } from './lanSyncRepoSet'
import type { BoundedCache } from '../src/domain/boundedCache'
import { nowMs } from '../src/domain/dateKeys'
import type { LanSyncSetUp } from './lanSyncSetUp'

type LanSyncEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<LanSyncEvent>, 'handle'>

export type LanSyncIpcDeps = {
  assertTrustedVaultRoot: (root: unknown) => Promise<string>
  windowHasVault: (webContentsId: number, root: string) => boolean
  assertSenderVaultRoot: (senderId: number, root: unknown) => Promise<string>
  /** Stores the helper's launch identity. True when the device id changed. */
  adoptDeviceIdentity: (deviceId: string, deviceName: string) => boolean
  repos: Pick<LanSyncRepoSet, 'setWindowPrimary' | 'mount' | 'unmount' | 'repoForWindow'>
  markConfigured: () => void
  reconcileHelperRepos: (removed?: readonly string[]) => void
  /** Debounced restart of the helper child. The child and the kill stay in main. */
  relaunchHelperForDeviceChange: (changed: boolean) => void
  /** Commands held until the first configure. Main owns the array. */
  preConfigureQueue: SyncCommand[]
  /** Main's stdin write onto the helper. */
  sendLanSyncCommand: (command: SyncCommand) => void
  requestLanSyncResponse: <T>(command: SyncCommandName, match: (event: SyncEvent) => { value: T } | undefined, options: { timeoutMs: number; timeoutMessage: string; fields?: Partial<SyncCommand> }) => Promise<T>
  fillStoredRemoteSyncToken: (command: SyncCommand) => Promise<SyncCommand>
  /** Per-repo helper queue. Main owns it; remote-sync focus and push call it too. */
  runHelperSyncSerialized: (command: SyncCommand) => void
  /** In-flight command replies. Main owns the map. */
  pendingCommands: Map<string, (event: SyncEvent) => void>
  pairingWaiters: Map<string, (invitation: HelperPairingInvitation) => void>
  remoteSyncConfig: { set: (command: SyncCommand, repoPath: string) => void }
  lastRemoteSyncStartedAt: BoundedCache<string, number>
  /** Until sync is set up nothing here asks the helper for a Keychain item (electron/lanSyncSetUp.ts). */
  syncSetUp: Pick<LanSyncSetUp, 'isSetUp' | 'noteCommand'>
}

// These three values become spawn argv for the LAN helper (--device-id/--device-name/
// --repo-path) and, for deviceId/repoPath, part of git branch names and on-disk paths.
// Sanitize before storing so they can never carry control/newline characters, become
// argv-flag-like (a leading '-' could be misparsed as a new flag and override another),
// or — for the id — contain filesystem/path-separator/traversal characters.
// eslint-disable-next-line no-control-regex
const LAN_SYNC_CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

function sanitizeLanSyncDeviceId(raw: string): string {
  // A single filesystem-safe token: no control chars, no path separators or reserved
  // filename characters, no leading '-'/'.', and never a bare traversal segment.
  const cleaned = raw
    .replace(LAN_SYNC_CONTROL_CHARS, '')
    .replace(/[/\\:*?"<>|]/g, '')
    .replace(/^[-.]+/, '')
  return cleaned === '..' ? '' : cleaned
}

function sanitizeLanSyncDeviceName(raw: string): string {
  // Display + Bonjour TXT name: strip control chars, never argv-flag-like, clamp to the
  // mDNS TXT budget (matches the Swift LanDiscovery.sanitizedDeviceName clamp).
  return raw.replace(LAN_SYNC_CONTROL_CHARS, '').replace(/^-+/, '').trim().slice(0, 63)
}

function sanitizeLanSyncRepoPath(raw: string): string {
  // Must be an absolute path with no control chars. A relative or '-'-prefixed value is
  // rejected (→ pairing-only mode) rather than passed as an argv flag.
  const cleaned = raw.replace(LAN_SYNC_CONTROL_CHARS, '')
  return isAbsolute(cleaned) ? cleaned : ''
}

/** A trusted vault root as the helper's repo path; a root that is not absolute cannot be trusted, so it throws. */
function lanSyncRepoPathOf(trustedRoot: string) {
  const repoPath = sanitizeLanSyncRepoPath(trustedRoot)
  if (!repoPath) throw new Error('Vault path is not absolute.')
  return repoPath
}

function withLanSyncRepoForWindow(deps: LanSyncIpcDeps, command: SyncCommand, windowId: number): SyncCommand {
  if (command.repoPath) return { ...command, repoPath: canonicalVaultRoot(command.repoPath) }
  const repoPath = deps.repos.repoForWindow(windowId)
  return repoPath ? { ...command, repoPath } : command
}

export function registerLanSyncIpc(ipc: IpcLike, deps: LanSyncIpcDeps): void {
  ipc.handle('app:lanSyncConfigure', async (event, config: unknown) => {
    const cfg = (config ?? {}) as { deviceId?: unknown; deviceName?: unknown; repoPath?: unknown }
    const deviceId = sanitizeLanSyncDeviceId(typeof cfg.deviceId === 'string' ? cfg.deviceId : '')
    const deviceName = sanitizeLanSyncDeviceName(typeof cfg.deviceName === 'string' ? cfg.deviceName : '')
    // The helper serves (reads, merges into, pushes) this repo: only a vault root main trusts.
    let requestedRepo = ''
    // A path main does not trust throws; a trusted vault this window has not mounted yet is the boot race
    // the renderer retries (src/app/lanSyncAdapter.ts).
    if (typeof cfg.repoPath === 'string' && cfg.repoPath.trim()) {
      requestedRepo = await deps.assertTrustedVaultRoot(cfg.repoPath)
      if (!deps.windowHasVault(event.sender.id, requestedRepo)) return { ok: false as const, reason: 'not-mounted' as const }
    }
    const repoPath = sanitizeLanSyncRepoPath(requestedRepo)
    // Only the device id is a launch arg that requires respawning the helper. A window's
    // vault (repoPath) is mounted beside the other windows' vaults via add_repo /
    // remove_repo — two windows on two vaults are both served, nothing is re-pointed.
    // A device-name change is pushed live via `set_local_device_name`.
    const changed = deps.adoptDeviceIdentity(deviceId, deviceName)
    const repoChange = deps.repos.setWindowPrimary(event.sender.id, repoPath)
    deps.markConfigured()
    deps.reconcileHelperRepos(repoChange.removed)
    deps.relaunchHelperForDeviceChange(changed)
    // Now that we're configured, flush any commands held before configure (e.g. the boot
    // start_sync_transport). The first one spawns the helper with the full, settled args.
    if (deps.preConfigureQueue.length > 0) {
      const queued = deps.preConfigureQueue.splice(0)
      for (const queuedCommand of queued) {
        try { deps.sendLanSyncCommand(queuedCommand) } catch {
          // best-effort: a command queued before configure is dropped when the helper is unavailable
        }
      }
    }
    return { ok: true }
  })

  // The helper owns this device's signing + key-agreement private keys in its
  // keychain. The renderer needs the PUBLIC halves (publicKey + syncKeyAgreementPublicKey)
  // for a pairing — there is no other desktop source. Ask the helper (get_identity) and map
  // its reply. The ask loads or makes the keys, so the Sync panel makes it only when a
  // pairing starts, never when it opens.
  ipc.handle('app:lanSyncGetIdentity', async () =>
    deps.requestLanSyncResponse(
      'get_identity',
      (event) => event.kind === 'identity'
        ? { value: {
            publicKey: typeof event.device?.publicKey === 'string' ? event.device.publicKey : '',
            syncKeyAgreementPublicKey: typeof event.device?.keyAgreementPublicKey === 'string' ? event.device.keyAgreementPublicKey : '',
          } }
        : undefined,
      { timeoutMs: 10_000, timeoutMessage: 'LAN sync helper did not return its device identity in time.' },
    ))

  // Sync-conflict inbox surface, mirroring the iOS PoutineSync plugin. The helper holds
  // the conflict inbox + the repo, and resolves via the shared ConflictResolutionService
  // (same code as iOS). list is read-only; resolve/promote/discard commit, so they run
  // through the per-repo git queue (like `sync`) and the helper also takes the .git lock.
  // The helper persists the trust store (paired devices). The desktop UI needs them to
  // show paired devices + attach connection state — without this the Mac shows "No paired
  // devices" after a restart even though sync still works. Mirrors iOS listPairedDevices.
  // A Mac that has not set up sync has paired nothing, and the helper's trust store is a
  // Keychain item: the list is empty without asking (the status indicator asks at every boot).
  ipc.handle('app:lanSyncListPairedDevices', async () =>
    deps.syncSetUp.isSetUp()
      ? deps.requestLanSyncResponse(
        'list_paired_devices',
        (event) => event.kind === 'paired_devices' ? { value: pairedDevicesForRenderer(event.pairedDevices ?? []) } : undefined,
        { timeoutMs: 20_000, timeoutMessage: 'LAN sync helper did not return paired devices in time.' },
      )
      : [])

  // "Clear LAN data" — drop the helper's whole trust store (parity with iOS
  // clearPairedDevices). Returns the count of active devices removed.
  ipc.handle('app:lanSyncClearPairedDevices', async () =>
    deps.requestLanSyncResponse(
      'clear_paired_devices',
      (event) => event.kind === 'paired_devices_cleared' ? { value: { ok: true as const, count: Number(event.message) || 0 } } : undefined,
      { timeoutMs: 10_000, timeoutMessage: 'LAN sync helper did not clear paired devices in time.' },
    ))

  ipc.handle('app:lanSyncCommand', async (event, rawCommand: unknown) => {
    // The row's validator admits only a SyncCommand; a page that sends another, or mounts through here, is a bug.
    if (!isSyncCommand(rawCommand)) throw new Error('Invalid LAN sync command.')
    if (rawCommand.command === 'add_repo' || rawCommand.command === 'remove_repo') {
      throw new Error('Vault repos are mounted through app:lanSyncMountRepo.')
    }
    if (rawCommand.command === 'remote_clone') throw new Error('A shared vault is opened through vault:openShared.')
    // A renderer-named repo must be a vault root main trusts.
    if (typeof rawCommand.repoPath === 'string' && rawCommand.repoPath) await deps.assertSenderVaultRoot(event.sender.id, rawCommand.repoPath)
    // A stored remote sync token is referenced by vault key and filled in here.
    // A command that names no vault addresses the sending window's open vault.
    const command = withLanSyncRepoForWindow(deps, await deps.fillStoredRemoteSyncToken(rawCommand), event.sender.id)
    // A pairing, a scan or a manual sync sets sync up: from here on the helper may read its Keychain.
    deps.syncSetUp.noteCommand(command)
    if (command.command === 'advertise') {
      // Wait for the helper's reply: its QR invitation goes back to this window only.
      // Electron IPC drops custom Error properties, so a failure travels as a result that names its class.
      const pairingInvitation = await awaitPairingInvitation({
        register: ({ resolve, fail }) => {
          deps.pairingWaiters.set(command.id, resolve)
          deps.pendingCommands.set(command.id, (reply) => { if (reply.kind === 'error') fail(reply.message ?? 'The pairing code could not be created.', syncErrorClass(reply)) })
          return () => { deps.pairingWaiters.delete(command.id); deps.pendingCommands.delete(command.id) }
        },
        send: () => deps.sendLanSyncCommand(command),
      }).catch((error: unknown) => ({
        ok: false as const,
        ...(syncErrorClass(error) ? { errorClass: syncErrorClass(error) } : {}),
        message: error instanceof Error && error.message ? error.message : 'The pairing code could not be created.',
      }))
      if ('ok' in pairingInvitation) return pairingInvitation
      return { ok: true as const, commandId: command.id, pairingInvitation }
    }
    if (command.command === 'sync' || command.command === 'remote_sync_now' || command.command === 'remote_sync_push' || command.command === 'erase_remote_note_history') {
      // Remote rounds and a history erase write the vault .git, so they serialize
      // behind the same per-repo queue as LAN syncs and Electron's own git CLI operations.
      if (command.command !== 'sync' && command.repoPath) deps.lastRemoteSyncStartedAt.set(command.repoPath, nowMs())
      deps.runHelperSyncSerialized(command)
    } else {
      if (command.command === 'set_remote_sync_config' && command.repoPath) {
        // Remember the vault's config (token included, memory-only) so it can be
        // replayed into a respawned helper; an empty URL disables remote sync.
        deps.remoteSyncConfig.set(command, command.repoPath)
      }
      deps.sendLanSyncCommand(command)
    }
    return { ok: true as const, commandId: command.id }
  })

  // The mounted-vault session of a window mounts/unmounts vaults beside its open one
  // (src/app/mountedVaultSession.ts): the helper gets a sync context per vault.
  ipc.handle('app:lanSyncMountRepo', async (event, root: string) => {
    const repoPath = lanSyncRepoPathOf(await deps.assertSenderVaultRoot(event.sender.id, root))
    deps.repos.mount(event.sender.id, repoPath)
    deps.reconcileHelperRepos()
    return { ok: true as const }
  })

  ipc.handle('app:lanSyncUnmountRepo', async (event, root: string) => {
    const repoPath = lanSyncRepoPathOf(await deps.assertSenderVaultRoot(event.sender.id, root))
    const removed = deps.repos.unmount(event.sender.id, repoPath)
    deps.reconcileHelperRepos(removed ? [canonicalVaultRoot(repoPath)] : [])
    return { ok: true as const }
  })

  // The user removed the vault from the device's list: the helper unmounts it and VaultIdentity.forget
  // removes its device-local vault-id.yaml. Only a vault root main trusts: the path names a file to delete.
  ipc.handle('app:lanSyncForgetRepo', async (_event, root: string) => {
    const repoPath = lanSyncRepoPathOf(await deps.assertTrustedVaultRoot(root))
    await deps.requestLanSyncResponse(
      'forget_repo',
      (reply) => reply.kind === 'repo_forgotten' ? { value: true } : undefined,
      { timeoutMs: 10_000, timeoutMessage: 'LAN sync helper did not forget the vault in time.', fields: { repoPath: canonicalVaultRoot(repoPath) } },
    )
    return { ok: true as const }
  })
}
