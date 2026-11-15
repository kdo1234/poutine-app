import type { VaultWriteQueue } from './vaultWriteQueue'
import { errorMessage } from '../src/domain/errors.ts'

/**
 * The Mac sync helper's write sections as vault write-queue jobs (STORE-9, SYNC-3, SYNC-4).
 *
 * The helper (`mac/BluetoothSyncHelper`, another process) writes a vault's files and `.git`
 * when it commits local changes, imports and merges a peer's bundle, runs a Remote Sync round
 * or resolves a conflict. It does each of those sections only inside a hold main grants it:
 *   helper → `queue_hold_request` (commandId = hold id, repoPath)
 *   main   → submits the vault queue's exclusive `sync` job; when the job starts,
 *            `queue_hold_granted` (id = hold id)
 *   helper → takes the repo write lock, writes, sends `queue_hold_heartbeat` every 2 s,
 *            then `queue_hold_release`
 *   main   → ends the job; writes queued behind it run.
 * So a window's save submitted during a sync waits for the section and never lands mid-merge,
 * and never waits for the sync's network exchange (shared/contracts/vault-write-queue/protocol.json `sync`).
 *
 * A dead or hung helper never wedges the queue: a hold ends when the helper exits, when its
 * heartbeat lapses (`heartbeatTimeoutMs`) or when it outlives `maxHoldMs`; on a timeout main
 * stops the helper (`stopHelper`), so a hung one can't keep writing after its hold ended.
 */

const syncHelperHoldHeartbeatTimeoutMs = 15_000
const syncHelperHoldMaxMs = 15 * 60_000

type SyncHelperHoldEvent = { kind?: string; commandId?: string; repoPath?: string }

export type SyncHelperHoldDeps = {
  /** The vault's write queue, or null when main serves no such vault (the hold is granted at once). */
  queueFor(repoPath: string): VaultWriteQueue | null
  /** Writes one command line to the helper. */
  send(command: { id: string; command: 'queue_hold_granted'; repoPath?: string }): void
  /** A hold timed out: the helper is hung (or gone); stop it. */
  stopHelper(reason: string): void
  log?(message: string, fields: Record<string, unknown>): void
  heartbeatTimeoutMs?: number
  maxHoldMs?: number
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

type Hold = {
  id: string
  repoPath: string
  granted: boolean
  release: () => void
  released: boolean
  heartbeat: unknown
  cap: unknown
}

export type SyncHelperQueueHolds = {
  /** Consumes the hold events; false for every other event. */
  handleEvent(event: SyncHelperHoldEvent): boolean
  /** The helper exited: every hold ends (its queue jobs settle). */
  helperExited(): void
  /** The hold ids currently granted or waiting (tests, diagnostics). */
  active(): string[]
}

const syncHelperHoldEventKinds: ReadonlySet<string> = new Set(['queue_hold_request', 'queue_hold_heartbeat', 'queue_hold_release'])

export function createSyncHelperQueueHolds(deps: SyncHelperHoldDeps): SyncHelperQueueHolds {
  const heartbeatTimeoutMs = deps.heartbeatTimeoutMs ?? syncHelperHoldHeartbeatTimeoutMs
  const maxHoldMs = deps.maxHoldMs ?? syncHelperHoldMaxMs
  const setTimer = deps.setTimer ?? ((callback: () => void, ms: number) => {
    const timer = setTimeout(callback, ms)
    ;(timer as { unref?: () => void }).unref?.()
    return timer
  })
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const holds = new Map<string, Hold>()

  function end(hold: Hold) {
    if (hold.released) return
    hold.released = true
    if (hold.heartbeat !== null) clearTimer(hold.heartbeat)
    if (hold.cap !== null) clearTimer(hold.cap)
    holds.delete(hold.id)
    hold.release()
  }

  function timedOut(hold: Hold, reason: string) {
    if (hold.released) return
    deps.log?.('lan_helper.queue_hold_timeout', { holdId: hold.id, reason })
    end(hold)
    deps.stopHelper(`LAN sync helper stopped: its vault write hold ${reason}.`)
  }

  function armHeartbeat(hold: Hold) {
    if (hold.heartbeat !== null) clearTimer(hold.heartbeat)
    hold.heartbeat = setTimer(() => timedOut(hold, 'missed its heartbeat'), heartbeatTimeoutMs)
  }

  function request(id: string, repoPath: string) {
    if (holds.has(id)) return
    let releaseJob: () => void = () => {}
    const jobDone = new Promise<void>((resolve) => { releaseJob = resolve })
    const hold: Hold = { id, repoPath, granted: false, release: releaseJob, released: false, heartbeat: null, cap: null }
    holds.set(id, hold)
    const grant = () => {
      if (hold.released) return
      hold.granted = true
      armHeartbeat(hold)
      hold.cap = setTimer(() => timedOut(hold, 'ran past its limit'), maxHoldMs)
      deps.send({ id, command: 'queue_hold_granted', ...(repoPath ? { repoPath } : {}) })
    }
    const queue = repoPath ? deps.queueFor(repoPath) : null
    if (!queue) {
      // No vault of ours: nothing to serialize with, but the helper still gets its answer.
      grant()
      void jobDone
      return
    }
    void queue.exclusive('sync', async () => {
      grant()
      await jobDone
      return { ok: true as const }
    }, `sync-hold:${id}`).catch((error: unknown) => {
      deps.log?.('lan_helper.queue_hold_failed', { holdId: id, error: errorMessage(error) })
      end(hold)
    })
  }

  return {
    handleEvent(event) {
      if (!event.kind || !syncHelperHoldEventKinds.has(event.kind)) return false
      const id = event.commandId
      if (!id) return true
      if (event.kind === 'queue_hold_request') {
        request(id, event.repoPath ?? '')
      } else if (event.kind === 'queue_hold_heartbeat') {
        const hold = holds.get(id)
        if (hold?.granted) armHeartbeat(hold)
      } else {
        const hold = holds.get(id)
        if (hold) end(hold)
      }
      return true
    },
    helperExited() {
      for (const hold of [...holds.values()]) end(hold)
    },
    active: () => [...holds.keys()],
  }
}
