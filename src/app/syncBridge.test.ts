// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { syncCommand, isSyncCommand, isSyncEvent } from './syncBridge'

describe('bluetooth sync bridge metadata', () => {
  it('creates structured commands with stable command names', () => {
    const command = syncCommand({ command: 'exchange_heads', deviceId: 'ipad_alex' })

    expect(command.id).toBeTruthy()
    expect(command.command).toBe('exchange_heads')
    expect(command.deviceId).toBe('ipad_alex')
    expect(isSyncCommand(command)).toBe(true)
    expect(isSyncCommand(syncCommand({ command: 'start_sync_transport' }))).toBe(true)
    expect(isSyncCommand(syncCommand({
      command: 'advertise',
      localDeviceId: 'macbook_alex',
      localDeviceName: "Alex's MacBook",
      pairingSessionId: 'session_1',
      nonce: 'nonce',
      publicKey: 'key',
    }))).toBe(true)
    expect(isSyncCommand(syncCommand({
      command: 'pair',
      deviceId: 'ipad_alex',
      deviceName: "Alex's iPad",
      localDeviceId: 'macbook_alex',
      pairingCode: 'poutine-pair:v2?c=8BEEV8M2VYHJJ02TWJGM89DHSHHBAK&sid=session_1&n=nonce&d=ipad_alex&dn=iPad&fp=fp',
    }))).toBe(true)
    expect(isSyncCommand(syncCommand({ command: 'rotate_key', deviceId: 'ipad_alex', newPublicKey: 'key' }))).toBe(true)
    expect(isSyncCommand(syncCommand({ command: 'notify_unpair', deviceId: 'ipad_alex', reason: 'revoked' }))).toBe(true)
    expect(isSyncCommand(syncCommand({ command: 'start_sync_transport' }))).toBe(true)
  })

  it('rejects malformed commands and events', () => {
    expect(isSyncCommand({ id: '1', command: 'unknown' })).toBe(false)
    expect(isSyncCommand({ command: 'scan' })).toBe(false)
    expect(isSyncEvent({ kind: 'ready' })).toBe(true)
    expect(isSyncEvent({ kind: 'sync_transport_started' })).toBe(true)
    expect(isSyncEvent({ kind: 'sync_peer_found' })).toBe(true)
    expect(isSyncEvent({ kind: 'sync_peer_connected' })).toBe(true)
    expect(isSyncEvent({ kind: 'sync_peer_disconnected' })).toBe(true)
    expect(isSyncEvent({ kind: 'sync_transport_error' })).toBe(true)
    expect(isSyncEvent({ kind: 'key_rotated' })).toBe(true)
    expect(isSyncEvent({ kind: 'pairing_expired' })).toBe(true)
    expect(isSyncEvent({ kind: 'pairing_locked' })).toBe(true)
    expect(isSyncEvent({ kind: 'sync_peer_found' })).toBe(true)
    expect(isSyncEvent({ kind: 'sync_peer_connected' })).toBe(true)
    expect(isSyncEvent({ kind: 'unpair_notice' })).toBe(true)
    expect(isSyncEvent({ kind: 'nope' })).toBe(false)
  })
})
