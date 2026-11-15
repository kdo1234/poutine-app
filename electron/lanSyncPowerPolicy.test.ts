import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLanSyncPowerPolicy, type PowerSaveBlockerLike } from './lanSyncPowerPolicy'

class FakeBlocker implements PowerSaveBlockerLike {
  next = 1
  active = new Map<number, string>()
  starts = 0
  start(type: 'prevent-app-suspension') { this.starts += 1; const id = this.next++; this.active.set(id, type); return id }
  stop(id: number) { this.active.delete(id) }
  get holding() { return this.active.size > 0 }
}

class FakeMonitor extends EventEmitter {
  onBattery = false
  isOnBatteryPower() { return this.onBattery }
}

function setup(options: { onBattery?: boolean } = {}) {
  const blocker = new FakeBlocker()
  const monitor = new FakeMonitor()
  monitor.onBattery = options.onBattery ?? false
  const policy = createLanSyncPowerPolicy({ blocker, monitor })
  return { blocker, monitor, policy }
}

describe('Mac LAN sync power policy (L2)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('holds off idle sleep while a paired device lacks our commits, then releases after 5 minutes', () => {
    const { blocker, policy } = setup()
    policy.setPendingPeers('/vaults/A', ['iphone'])
    expect(blocker.holding).toBe(true)
    expect(policy.state().reasons).toEqual(['unacked-commits'])
    vi.advanceTimersByTime(5 * 60_000 - 1)
    expect(blocker.holding).toBe(true)
    vi.advanceTimersByTime(1)
    expect(blocker.holding).toBe(false)
    // Still pending: the bounded hold is not re-armed by the same episode.
    policy.setPendingPeers('/vaults/A', ['iphone', 'ipad'])
    expect(blocker.holding).toBe(false)
  })

  it('releases as soon as every device has acknowledged, and re-arms for the next episode', () => {
    const { blocker, policy } = setup()
    policy.setPendingPeers('/vaults/A', ['iphone'])
    policy.setPendingPeers('/vaults/B', ['ipad'])
    policy.setPendingPeers('/vaults/A', [])
    expect(blocker.holding).toBe(true) // vault B still waits on the iPad
    policy.setPendingPeers('/vaults/B', [])
    expect(blocker.holding).toBe(false)
    policy.setPendingPeers('/vaults/A', ['iphone'])
    expect(blocker.holding).toBe(true)
    expect(blocker.active.size).toBe(1) // never more than one assertion
  })

  it('re-arms a bounded hold after waking while devices are still behind', () => {
    const { blocker, monitor, policy } = setup()
    policy.setPendingPeers('/vaults/A', ['iphone'])
    vi.advanceTimersByTime(5 * 60_000)
    expect(blocker.holding).toBe(false)
    monitor.emit('resume')
    expect(blocker.holding).toBe(true)
    vi.advanceTimersByTime(5 * 60_000)
    expect(blocker.holding).toBe(false)
  })

  it('keeps the Mac awake on power only when opted in, and lets it sleep on battery', () => {
    const { blocker, monitor, policy } = setup()
    expect(blocker.holding).toBe(false)
    policy.setStayAwakeOnPower(true)
    expect(blocker.holding).toBe(true)
    expect(policy.state().reasons).toEqual(['stay-awake-on-power'])
    monitor.onBattery = true
    monitor.emit('on-battery')
    expect(blocker.holding).toBe(false)
    monitor.onBattery = false
    monitor.emit('on-ac')
    expect(blocker.holding).toBe(true)
    policy.setStayAwakeOnPower(false)
    expect(blocker.holding).toBe(false)
  })

  it('does not hold on battery at start-up even when opted in', () => {
    const { blocker, policy } = setup({ onBattery: true })
    policy.setStayAwakeOnPower(true)
    expect(blocker.holding).toBe(false)
    expect(policy.state()).toMatchObject({ onBattery: true, stayAwakeOnPower: true, holding: false })
  })

  it('holds while a sync is running and releases when it ends or goes quiet', () => {
    const { blocker, policy } = setup()
    policy.noteHelperEvent({ kind: 'progress', status: 'receiving' })
    expect(policy.state().reasons).toEqual(['sync-activity'])
    policy.noteHelperEvent({ kind: 'sync_complete', status: 'complete' })
    expect(blocker.holding).toBe(false)
    policy.noteHelperEvent({ kind: 'progress', status: 'sending' })
    expect(blocker.holding).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(blocker.holding).toBe(false) // a stuck sync never pins the Mac awake
    policy.noteHelperEvent({ kind: 'progress', message: 'Connecting to iphone…' })
    expect(blocker.holding).toBe(false) // diagnostics are not sync work
  })

  it('releases everything on dispose', () => {
    const { blocker, monitor, policy } = setup()
    policy.setStayAwakeOnPower(true)
    policy.setPendingPeers('/vaults/A', ['iphone'])
    policy.dispose()
    expect(blocker.holding).toBe(false)
    monitor.emit('on-ac')
    expect(blocker.holding).toBe(false)
  })
})
