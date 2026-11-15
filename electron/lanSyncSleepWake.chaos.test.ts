/**
 * Sleep/wake chaos for the Mac's LAN sync (L2): seeded sequences of helper sync
 * events (a round's progress, completion, errors — or nothing, when the round died
 * with the connection), powerMonitor suspend/resume/unlock/user-active bursts,
 * battery changes and pending-peer updates, with time passing awake (timers run)
 * and asleep (the wall clock moves, timers do not — as on macOS).
 *
 * Invariants after every step: at most one power assertion, held exactly while a
 * reason exists; a round that died mid-sync (suspended mid-transfer, no completion
 * ever arrives) never keeps the Mac awake longer than the quiet window of awake
 * time; every wake that is not part of the previous wake's burst triggers exactly
 * one sync of every peer; dispose releases everything.
 */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chaosTestTimeout, forEachChaosSeed } from '../src/test/chaosTesting'
import { createLanSyncPowerPolicy, type PowerSaveBlockerLike } from './lanSyncPowerPolicy'
import { wireLanSyncWakeTriggers } from './lanSyncWakeTriggers'

class FakeBlocker implements PowerSaveBlockerLike {
  next = 1
  active = new Set<number>()
  start() { const id = this.next++; this.active.add(id); return id }
  stop(id: number) { this.active.delete(id) }
}

class FakeMonitor extends EventEmitter {
  onBattery = false
  isOnBatteryPower() { return this.onBattery }
}

const activeStatuses = ['committing', 'exchanging_heads', 'sending', 'receiving', 'importing', 'merging', 'indexed']
const syncQuietMs = 60_000
const coalesceMs = 2_000

describe('LAN sync across sleep and wake (chaos)', () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-09-29T10:00:00Z') }) })
  afterEach(() => { vi.useRealTimers() })

  it('never leaks or double-takes the power assertion, never pins the Mac on a dead round, and syncs once per wake', async () => {
    await forEachChaosSeed('lanSync.sleepWake', { seeds: [1, 2, 3, 4, 5, 6, 7, 8], deepSeeds: 400 }, async (random) => {
      const blocker = new FakeBlocker()
      const monitor = new FakeMonitor()
      const policy = createLanSyncPowerPolicy({ blocker, monitor, syncQuietMs })
      const wakes: string[] = []
      const unwire = wireLanSyncWakeTriggers(monitor, { onWake: (reason) => wakes.push(reason), coalesceMs })
      let awakeMs = 0
      let lastActiveEventAwakeMs: number | null = null
      let lastWakeAt = Number.NEGATIVE_INFINITY
      let expectedWakes = 0
      const log: string[] = []
      const steps = random.int(20, 120)
      for (let step = 0; step < steps; step += 1) {
        const action = random.pick(['progress', 'progress', 'complete', 'error', 'suspend-resume', 'burst', 'battery', 'pending', 'awake', 'awake'] as const)
        if (action === 'progress') {
          const status = random.pick([...activeStatuses, 'idle', 'waiting_for_agent_run'])
          policy.noteHelperEvent({ kind: 'progress', status, message: '' })
          lastActiveEventAwakeMs = activeStatuses.includes(status) ? awakeMs : null
          log.push(`progress ${status}`)
        } else if (action === 'complete' || action === 'error') {
          policy.noteHelperEvent({ kind: action === 'complete' ? 'sync_complete' : 'error', message: '' })
          lastActiveEventAwakeMs = null
          log.push(action)
        } else if (action === 'suspend-resume') {
          // The lid closes mid-round: the round dies with the connection, no completion comes.
          monitor.emit('suspend')
          const asleep = random.int(1, 600) * 60_000
          vi.setSystemTime(Date.now() + asleep)
          monitor.emit('resume')
          if (Date.now() - lastWakeAt >= coalesceMs) expectedWakes += 1
          lastWakeAt = Date.now()
          log.push(`sleep ${asleep / 60_000} min`)
        } else if (action === 'burst') {
          for (const event of ['resume', 'unlock-screen', 'user-did-become-active'].slice(0, random.int(1, 3))) {
            monitor.emit(event)
            if (Date.now() - lastWakeAt >= coalesceMs) expectedWakes += 1
            lastWakeAt = Date.now()
            const gap = random.int(0, 3_000)
            vi.advanceTimersByTime(gap)
            awakeMs += gap
          }
          log.push('wake burst')
        } else if (action === 'battery') {
          monitor.onBattery = !monitor.onBattery
          monitor.emit(monitor.onBattery ? 'on-battery' : 'on-ac')
          if (random.chance(0.3)) policy.setStayAwakeOnPower(random.chance(0.5))
          log.push(`battery ${monitor.onBattery}`)
        } else if (action === 'pending') {
          policy.setPendingPeers(random.pick(['/vaults/A', '/vaults/B']), random.chance(0.5) ? ['iphone'] : [])
          log.push('pending')
        } else {
          const ms = random.int(1, 400) * 1_000
          vi.advanceTimersByTime(ms)
          awakeMs += ms
          log.push(`awake ${ms / 1000} s`)
        }

        const context = `step ${step}: ${log.slice(-6).join(' → ')}`
        const state = policy.state()
        expect(blocker.active.size, context).toBeLessThanOrEqual(1)
        expect(state.holding, context).toBe(blocker.active.size === 1)
        expect(state.holding, context).toBe(state.reasons.length > 0)
        if (state.reasons.includes('sync-activity')) {
          expect(lastActiveEventAwakeMs, `sync-activity without an active round (${context})`).not.toBeNull()
          expect(awakeMs - (lastActiveEventAwakeMs as number), `a dead round kept the Mac awake (${context})`).toBeLessThan(syncQuietMs)
        }
        expect(wakes.length, `one sync per wake (${context})`).toBe(expectedWakes)
      }
      policy.dispose()
      unwire()
      expect(blocker.active.size).toBe(0)
    })
  }, chaosTestTimeout(60_000))
})
