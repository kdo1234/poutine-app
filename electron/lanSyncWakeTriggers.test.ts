import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { wireLanSyncWakeTriggers } from './lanSyncWakeTriggers'

function harness() {
  const monitor = new EventEmitter()
  let clock = 1_000
  const wakes: string[] = []
  const suspends: string[] = []
  const dispose = wireLanSyncWakeTriggers(monitor, {
    onWake: (reason) => wakes.push(reason),
    onSuspend: (reason) => suspends.push(reason),
    now: () => clock,
  })
  return { monitor, wakes, suspends, dispose, advance: (ms: number) => { clock += ms } }
}

describe('wireLanSyncWakeTriggers (L2 sync on wake)', () => {
  it('syncs at once on system resume, screen unlock and the user becoming active', () => {
    const h = harness()
    h.monitor.emit('resume')
    h.advance(10_000)
    h.monitor.emit('unlock-screen')
    h.advance(10_000)
    h.monitor.emit('user-did-become-active')
    expect(h.wakes).toEqual(['system_resume', 'screen_unlock', 'user_active'])
  })

  it('coalesces the burst macOS sends on one wake (resume + unlock + active) into one sync', () => {
    const h = harness()
    h.monitor.emit('resume')
    h.advance(400)
    h.monitor.emit('unlock-screen')
    h.advance(400)
    h.monitor.emit('user-did-become-active')
    expect(h.wakes).toEqual(['system_resume'])
  })

  it('reports suspend and stops listening once disposed', () => {
    const h = harness()
    h.monitor.emit('suspend')
    expect(h.suspends).toEqual(['system_suspend'])
    h.dispose()
    h.monitor.emit('resume')
    expect(h.wakes).toEqual([])
  })
})
