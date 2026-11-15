import { describe, expect, it } from 'vitest'
import { createSyncHelperQueueHolds, type SyncHelperHoldDeps } from './syncHelperQueueHold'
import { createVaultWriteQueue, type VaultFileOp } from './vaultWriteQueue'

// STORE-9 on the Mac: the sync helper writes the vault only inside an exclusive `sync` job of
// the vault's write queue, which main holds for it over the helper's stdio channel. A fake
// helper drives the protocol (request → grant → heartbeat → release) against the real queue.

async function quiesce() {
  for (let turn = 0; turn < 40; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve) })
}

type ManualTimer = { callback: () => void; ms: number; cancelled: boolean }

function harness(overrides: Partial<SyncHelperHoldDeps> = {}) {
  const tree = new Map<string, string>()
  const log: string[] = []
  const queue = createVaultWriteQueue({
    onCommitHealth: () => undefined,
    readText: async (path) => tree.get(path) ?? null,
    readBytes: async () => null,
    async apply(op: VaultFileOp) {
      if (op.type === 'write') {
        tree.set(op.path, op.content)
        log.push(`window wrote ${op.path}`)
      }
    },
    commit: async () => ({ committed: false }),
  }, { autoCommit: false })
  const granted: string[] = []
  const stopped: string[] = []
  const timers: ManualTimer[] = []
  const holds = createSyncHelperQueueHolds({
    queueFor: (repoPath) => repoPath === '/vaults/work' ? queue : null,
    send: (command) => { granted.push(command.id); log.push(`granted ${command.id}`) },
    stopHelper: (reason) => { stopped.push(reason) },
    setTimer(callback, ms) {
      const timer: ManualTimer = { callback, ms, cancelled: false }
      timers.push(timer)
      return timer
    },
    clearTimer(handle) { (handle as ManualTimer).cancelled = true },
    ...overrides,
  })
  /** The fake helper's merge: it writes the tree only once main granted its hold. */
  const helperWrites = (path: string, content: string) => {
    tree.set(path, content)
    log.push(`helper wrote ${path}`)
  }
  const fire = (ms: number) => {
    for (const timer of timers.filter((candidate) => !candidate.cancelled && candidate.ms === ms)) {
      timer.cancelled = true
      timer.callback()
    }
  }
  return { tree, log, queue, granted, stopped, holds, helperWrites, fire }
}

describe('sync helper queue holds (STORE-9)', () => {
  it('makes a window write issued during a helper sync section wait for the section', async () => {
    const h = harness()
    expect(h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-1', repoPath: '/vaults/work' })).toBe(true)
    await quiesce()
    expect(h.granted).toEqual(['hold-1'])
    h.helperWrites('note/a.md', 'merged base')
    // A renderer save arrives mid-merge: it must not land until the helper releases.
    const save = h.queue.write({ path: 'note/a.md', content: 'window edit' }, 7)
    await quiesce()
    expect(h.tree.get('note/a.md')).toBe('merged base')
    h.helperWrites('note/b.md', 'from peer')
    h.holds.handleEvent({ kind: 'queue_hold_heartbeat', commandId: 'hold-1', repoPath: '/vaults/work' })
    h.holds.handleEvent({ kind: 'queue_hold_release', commandId: 'hold-1', repoPath: '/vaults/work' })
    await save
    expect(h.log).toEqual(['granted hold-1', 'helper wrote note/a.md', 'helper wrote note/b.md', 'window wrote note/a.md'])
    expect(h.tree.get('note/a.md')).toBe('window edit')
    expect(h.holds.active()).toEqual([])
  })

  it('grants a hold only after the writes queued before it ran', async () => {
    const h = harness()
    const before = h.queue.write({ path: 'note/a.md', content: 'first' }, 7)
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-1', repoPath: '/vaults/work' })
    await before
    await quiesce()
    expect(h.log).toEqual(['window wrote note/a.md', 'granted hold-1'])
    h.holds.handleEvent({ kind: 'queue_hold_release', commandId: 'hold-1' })
  })

  it('serializes two holds of one vault', async () => {
    const h = harness()
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-1', repoPath: '/vaults/work' })
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-2', repoPath: '/vaults/work' })
    await quiesce()
    expect(h.granted).toEqual(['hold-1'])
    h.holds.handleEvent({ kind: 'queue_hold_release', commandId: 'hold-1' })
    await quiesce()
    expect(h.granted).toEqual(['hold-1', 'hold-2'])
    h.holds.handleEvent({ kind: 'queue_hold_release', commandId: 'hold-2' })
  })

  it('answers a hold for a vault main does not serve at once', async () => {
    const h = harness()
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-x', repoPath: '/elsewhere' })
    expect(h.granted).toEqual(['hold-x'])
    h.holds.handleEvent({ kind: 'queue_hold_release', commandId: 'hold-x' })
    expect(h.holds.active()).toEqual([])
  })

  it('ends every hold when the helper exits, so the queue never wedges (SYNC-4)', async () => {
    const h = harness()
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-1', repoPath: '/vaults/work' })
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-2', repoPath: '/vaults/work' })
    await quiesce()
    const save = h.queue.write({ path: 'note/a.md', content: 'window edit' }, 7)
    h.holds.helperExited()
    await save
    expect(h.tree.get('note/a.md')).toBe('window edit')
    expect(h.granted).toEqual(['hold-1'])
    expect(h.holds.active()).toEqual([])
  })

  it('ends a hold whose heartbeat lapsed and stops the hung helper (SYNC-4)', async () => {
    const h = harness({ heartbeatTimeoutMs: 15_000 })
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-1', repoPath: '/vaults/work' })
    await quiesce()
    const save = h.queue.write({ path: 'note/a.md', content: 'window edit' }, 7)
    h.fire(15_000)
    await save
    expect(h.stopped).toHaveLength(1)
    expect(h.holds.active()).toEqual([])
  })

  it('ends a hold that outlived its limit even while the heartbeat continues', async () => {
    const h = harness({ heartbeatTimeoutMs: 15_000, maxHoldMs: 60_000 })
    h.holds.handleEvent({ kind: 'queue_hold_request', commandId: 'hold-1', repoPath: '/vaults/work' })
    await quiesce()
    h.holds.handleEvent({ kind: 'queue_hold_heartbeat', commandId: 'hold-1' })
    const save = h.queue.write({ path: 'note/a.md', content: 'window edit' }, 7)
    h.fire(60_000)
    await save
    expect(h.stopped).toEqual(['LAN sync helper stopped: its vault write hold ran past its limit.'])
  })

  it('ignores the events of other kinds', () => {
    const h = harness()
    expect(h.holds.handleEvent({ kind: 'sync_complete', commandId: 'x' })).toBe(false)
  })
})
