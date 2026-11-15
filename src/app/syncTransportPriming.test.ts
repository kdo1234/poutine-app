// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  commandPrimesSyncTransport,
  isAutomaticSyncTransportStart,
  isManualSyncTransportCommand,
} from './syncStateMachine'

// Gating helpers behind the deferred-permission design: automatic transport starts stay
// dormant until a user action "primes" the transport. These pure helpers decide both.
describe('sync transport priming helpers', () => {
  it('treats a plain or auto start as an automatic (deferrable) start', () => {
    expect(isAutomaticSyncTransportStart({ command: 'start_sync_transport' })).toBe(true)
    expect(isAutomaticSyncTransportStart({ command: 'start_sync_transport', reason: 'auto' })).toBe(true)
  })

  it('treats a manual start as NOT automatic (it is the user pressing a toggle)', () => {
    expect(isAutomaticSyncTransportStart({ command: 'start_sync_transport', reason: 'manual' })).toBe(false)
    expect(isManualSyncTransportCommand({ command: 'start_sync_transport', reason: 'manual' })).toBe(true)
  })

  it('non-start commands are never automatic starts', () => {
    for (const command of ['scan', 'advertise', 'pair', 'sync', 'cancel'] as const) {
      expect(isAutomaticSyncTransportStart({ command })).toBe(false)
    }
  })

  it('primes on explicit user button presses and manual starts', () => {
    for (const command of ['scan', 'advertise', 'pair', 'sync', 'exchange_heads', 'send_bundle', 'receive_bundle'] as const) {
      expect(commandPrimesSyncTransport({ command })).toBe(true)
    }
    expect(commandPrimesSyncTransport({ command: 'start_sync_transport', reason: 'manual' })).toBe(true)
  })

  it('does NOT prime on automatic starts or passive/maintenance commands', () => {
    expect(commandPrimesSyncTransport({ command: 'start_sync_transport' })).toBe(false)
    expect(commandPrimesSyncTransport({ command: 'start_sync_transport', reason: 'auto' })).toBe(false)
    for (const command of ['cancel', 'revoke', 'forget', 'notify_unpair', 'set_local_device_name'] as const) {
      expect(commandPrimesSyncTransport({ command })).toBe(false)
    }
  })
})
