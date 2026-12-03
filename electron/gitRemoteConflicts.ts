/**
 * The conflict inbox where no LAN sync helper runs (Linux, Windows; PORT-1). Each conflict command
 * the app would send the Mac helper is one `PoutineGitRemote` process instead
 * (swift/PoutineGitCore/Sources/PoutineGitRemote/ConflictCommands.swift: the same
 * ConflictResolutionService), and its answer becomes the events the helper would have sent, so
 * everything above (the IPC handlers, the renderer's inbox) is the same on every system.
 */
import type { SyncCommand, SyncEvent } from '../src/app/syncBridge'
import { errorMessageOr } from '../src/domain/errors.ts'
import { isRecord } from '../src/domain/unknownText'

const conflictCommands = [
  'list_conflicts', 'resolve_conflict', 'resolve_conflict_group', 'promote_conflict_copy',
  'discard_conflict_copy', 'resolve_held_deletion', 'resolve_unrelated_history',
] as const
export type GitRemoteConflictCommand = typeof conflictCommands[number]

export function isGitRemoteConflictCommand(command: SyncCommand['command']): command is GitRemoteConflictCommand {
  return (conflictCommands as readonly string[]).includes(command)
}

export type GitRemoteConflictRequest = {
  command: GitRemoteConflictCommand
  repoPath: string
  deviceId: string
  deviceName?: string
  conflictId?: string
  decision?: string
  resolutions?: SyncCommand['resolutions']
}

export type GitRemoteConflictDeps = {
  deviceId: () => string
  deviceName: () => string
  /** The repo write lock, held while the process reads or writes the vault (as the Mac engine holds it). */
  withRepoLock: <T>(repoPath: string, run: () => Promise<T>) => Promise<T>
  /** One `PoutineGitRemote` process: its result, with the command's answer in `payload`. */
  run: (request: GitRemoteConflictRequest) => Promise<{ status: string; message: string; payload?: unknown }>
}

const unreadable = 'The conflict inbox answered in a form this app cannot read.'

function list<T>(value: unknown): T[] {
  if (!Array.isArray(value)) throw new Error(unreadable)
  return value as T[]
}

/** The helper's events for one command's answer. */
function eventsFor(command: SyncCommand, payload: unknown): SyncEvent[] {
  if (!isRecord(payload)) throw new Error(unreadable)
  if (command.command === 'list_conflicts') {
    return [{
      kind: 'conflicts',
      conflictEntries: list<NonNullable<SyncEvent['conflictEntries']>[number]>(payload.conflicts),
      heldDeletions: list<NonNullable<SyncEvent['heldDeletions']>[number]>(payload.heldDeletions),
      unrelatedHistories: list<NonNullable<SyncEvent['unrelatedHistories']>[number]>(payload.unrelatedHistories),
    }]
  }
  if (command.command === 'resolve_held_deletion') {
    return [{
      kind: 'sync_conflict_resolved',
      changedPaths: list<unknown>(payload.removed).map((path) => ({ path: String(path), status: 'D' })),
      conflictId: command.conflictId,
      conflictDecision: command.decision,
    }]
  }
  const events = list<unknown>(payload.events).map((event): SyncEvent => {
    if (!isRecord(event) || typeof event.id !== 'string' || typeof event.decision !== 'string') throw new Error(unreadable)
    return {
      kind: event.kind === 'resolved' ? 'sync_conflict_resolved' : 'sync_conflict_updated',
      conflictId: event.id,
      conflictDecision: event.decision,
      ...(typeof event.objectPath === 'string' ? { objectPath: event.objectPath } : {}),
    }
  })
  // The caller waits for a terminal event: a command that changed nothing still ends.
  return events.length ? events : [{ kind: 'sync_conflict_updated', conflictId: command.conflictId, conflictDecision: command.decision }]
}

/** Runs one conflict command and answers the events to broadcast; a failure is one `error` event. */
export async function gitRemoteConflictEvents(command: SyncCommand, deps: GitRemoteConflictDeps): Promise<SyncEvent[]> {
  const repoPath = command.repoPath ?? ''
  const tag = (event: SyncEvent): SyncEvent => ({ ...event, commandId: command.id, ...(repoPath ? { repoPath } : {}) })
  try {
    if (!isGitRemoteConflictCommand(command.command)) throw new Error('Not a conflict command.')
    if (!repoPath) throw new Error('No vault is open.')
    const request: GitRemoteConflictRequest = {
      command: command.command,
      repoPath,
      deviceId: deps.deviceId(),
      ...(deps.deviceName() ? { deviceName: deps.deviceName() } : {}),
      ...(command.conflictId ? { conflictId: command.conflictId } : {}),
      ...(command.decision ? { decision: command.decision } : {}),
      ...(command.resolutions ? { resolutions: command.resolutions } : {}),
    }
    const result = await deps.withRepoLock(repoPath, () => deps.run(request))
    if (result.status !== 'complete') throw new Error(result.message || 'The conflict inbox command failed.')
    return eventsFor(command, result.payload).map(tag)
  } catch (error) {
    return [tag({ kind: 'error', message: errorMessageOr(error, 'The conflict inbox command failed.') })]
  }
}
