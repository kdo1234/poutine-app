import { describe, expect, it } from 'vitest'
import type { ApnsPushResult, ApnsSender, ApnsTarget } from './apnsSender'
import { createApnsWakeDispatcher } from './apnsWakeDispatcher'

const phoneWake = { apnsToken: 'ab'.repeat(32), apnsTopic: 'app.poutine.ios', apnsEnvironment: 'development', ethernetMACs: [] }

function fakeSender(status: ApnsPushResult['status'] = 'sent') {
  const pushes: Array<{ deviceId: string; target: ApnsTarget; force: boolean }> = []
  const sender: ApnsSender = {
    async sendBackgroundPush(deviceId, target, options) {
      pushes.push({ deviceId, target, force: options?.force === true })
      return { status, at: '2026-09-27T00:00:00.000Z' }
    },
    lastResult: () => undefined,
    reset: () => {},
  }
  return { sender, pushes }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('APNs wake dispatcher (L2)', () => {
  it('pushes a pending iPhone that is not connected, using the token it shared over the paired channel', async () => {
    const { sender, pushes } = fakeSender()
    const dispatcher = createApnsWakeDispatcher({ sender, loadPeers: async () => [{ deviceId: 'iphone', deviceName: 'iPhone', wake: phoneWake }] })
    dispatcher.noteHelperEvent({ kind: 'peers_pending', repoPath: '/v/A', deviceIds: ['iphone', 'mac-mini'] })
    await flush()
    expect(pushes).toEqual([{ deviceId: 'iphone', force: false, target: { deviceToken: phoneWake.apnsToken, topic: 'app.poutine.ios', environment: 'development' } }])
  })

  it('does not push a connected device (the helper pushes the commit itself), but does once it drops', async () => {
    const { sender, pushes } = fakeSender()
    const dispatcher = createApnsWakeDispatcher({ sender, loadPeers: async () => [] })
    dispatcher.noteHelperEvent({ kind: 'peer_wake_info', device: { id: 'iphone', name: 'iphone' }, wake: phoneWake })
    dispatcher.noteHelperEvent({ kind: 'sync_peer_connected', device: { id: 'iphone', name: 'iphone' } })
    dispatcher.noteHelperEvent({ kind: 'peers_pending', repoPath: '/v/A', deviceIds: ['iphone'] })
    await flush()
    expect(pushes).toHaveLength(0)
    dispatcher.noteHelperEvent({ kind: 'sync_peer_disconnected', device: { id: 'iphone', name: 'iphone' } })
    await flush()
    expect(pushes.map((push) => push.deviceId)).toEqual(['iphone'])
    dispatcher.noteHelperEvent({ kind: 'peers_pending', repoPath: '/v/A', deviceIds: [] })
    dispatcher.noteHelperEvent({ kind: 'sync_peer_disconnected', device: { id: 'iphone', name: 'iphone' } })
    await flush()
    expect(pushes).toHaveLength(1) // caught up: nothing to wake it for
  })

  it('forgets a token APNs reports as unregistered', async () => {
    const { sender, pushes } = fakeSender('unregistered')
    const dispatcher = createApnsWakeDispatcher({ sender, loadPeers: async () => [] })
    dispatcher.noteHelperEvent({ kind: 'peer_wake_info', device: { id: 'iphone', name: 'iphone' }, wake: phoneWake })
    dispatcher.noteHelperEvent({ kind: 'peers_pending', repoPath: '/v/A', deviceIds: ['iphone'] })
    await flush()
    dispatcher.noteHelperEvent({ kind: 'peers_pending', repoPath: '/v/A', deviceIds: ['iphone'] })
    await flush()
    expect(pushes).toHaveLength(1)
    expect(dispatcher.devices()).toEqual([])
  })

  it('sends a test push on request and lists push-capable devices without exposing tokens', async () => {
    const { sender, pushes } = fakeSender()
    const dispatcher = createApnsWakeDispatcher({
      sender,
      loadPeers: async () => [
        { deviceId: 'iphone', deviceName: 'Alex’s iPhone', wake: phoneWake },
        { deviceId: 'mac', deviceName: 'Mac mini', wake: { ethernetMACs: ['aa:bb:cc:dd:ee:ff'] } },
      ],
    })
    expect(await dispatcher.testPush('mac')).toMatchObject({ status: 'failed', reason: expect.stringMatching(/hasn't shared a push token/) })
    expect(await dispatcher.testPush('iphone')).toMatchObject({ status: 'sent' })
    expect(pushes.at(-1)?.force).toBe(true)
    const devices = dispatcher.devices()
    expect(devices).toEqual([{ deviceId: 'iphone', deviceName: 'Alex’s iPhone', environment: 'development', lastPush: { status: 'sent', at: '2026-09-27T00:00:00.000Z' } }])
    expect(JSON.stringify(devices)).not.toContain(phoneWake.apnsToken)
  })
})
