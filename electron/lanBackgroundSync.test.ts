import { generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { createLanBackgroundSyncHost, registerLanBackgroundSyncIpc, type LanBackgroundSyncStatus } from './lanBackgroundSync'

function memoryStayAwake(initial = false) {
  const state = { value: initial }
  return { state, read: async () => state.value, write: async (enabled: boolean) => { state.value = enabled } }
}

class FakeMonitor extends EventEmitter {
  isOnBatteryPower() { return false }
}

function fakeBlocker() {
  const active = new Set<number>()
  let next = 1
  return { active, start: () => { const id = next++; active.add(id); return id }, stop: (id: number) => { active.delete(id) } }
}

describe('LAN background sync host (L2)', () => {
  it('persists the stay-awake-on-power opt-in and applies it on the next launch', async () => {
    const blocker = fakeBlocker()
    const store = memoryStayAwake()
    const host = createLanBackgroundSyncHost({ blocker, monitor: new FakeMonitor(), stayAwake: store })
    await host.ready
    expect(await host.status()).toMatchObject({ stayAwakeOnPower: false, openAtLoginAvailable: false })
    await expect(host.setOpenAtLogin(true)).rejects.toThrow(/not available/)
    await host.setStayAwakeOnPower(true)
    expect(blocker.active.size).toBe(1)
    expect(store.state.value).toBe(true)
    host.dispose()
    expect(blocker.active.size).toBe(0)

    const relaunched = createLanBackgroundSyncHost({ blocker, monitor: new FakeMonitor(), stayAwake: store })
    await relaunched.ready
    expect((await relaunched.status()).stayAwakeOnPower).toBe(true)
    expect(blocker.active.size).toBe(1)
    relaunched.dispose()
  })

  it('feeds helper events to the power policy and publishes status changes', async () => {
    const blocker = fakeBlocker()
    const published: LanBackgroundSyncStatus[] = []
    const host = createLanBackgroundSyncHost({
      blocker, monitor: new FakeMonitor(), stayAwake: memoryStayAwake(),
      publish: (status) => published.push(status),
    })
    await host.ready
    host.noteHelperEvent({ kind: 'peers_pending', repoPath: '/vaults/A', deviceIds: ['iphone'] })
    expect(blocker.active.size).toBe(1)
    expect(published.at(-1)?.power.reasons).toEqual(['unacked-commits'])
    expect(published.at(-1)?.power.pendingPeerIds).toEqual(['iphone'])
    host.noteHelperEvent({ kind: 'peers_pending', repoPath: '/vaults/A', deviceIds: [] })
    expect(blocker.active.size).toBe(0)
    host.dispose()
  })

  it('exposes status and the opt-in over purpose-scoped IPC', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const host = createLanBackgroundSyncHost({ blocker: fakeBlocker(), monitor: new FakeMonitor(), stayAwake: memoryStayAwake() })
    registerLanBackgroundSyncIpc({ handle: (channel, listener) => { handlers.set(channel, listener as never) } }, host)
    const status = await handlers.get('lanBackgroundSync:setStayAwakeOnPower')?.({}, true) as LanBackgroundSyncStatus
    expect(status.stayAwakeOnPower).toBe(true)
    await expect(Promise.resolve(handlers.get('lanBackgroundSync:setStayAwakeOnPower')?.({}, 'yes'))).rejects.toThrow()
    expect(((await handlers.get('lanBackgroundSync:status')?.({})) as LanBackgroundSyncStatus).power.holding).toBe(true)
    expect(((await handlers.get('lanBackgroundSync:settingsStatus')?.({})) as LanBackgroundSyncStatus).push.configured).toBe(false)
    host.dispose()
  })
})

describe('LAN background sync host — silent push setup (L2)', () => {
  function memorySecrets() {
    const values = new Map<string, string>()
    return {
      values,
      has: async (name: string) => values.has(name),
      get: async (name: string) => values.get(name) ?? null,
      set: async (name: string, value: string) => { values.set(name, value) },
      delete: async (name: string) => { values.delete(name) },
    }
  }

  const pem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  const phoneWake = { apnsToken: 'ab'.repeat(32), apnsTopic: 'app.poutine.ios', apnsEnvironment: 'development', ethernetMACs: [] }

  function makeHost(secrets = memorySecrets(), transportPosts: unknown[] = []) {
    const host = createLanBackgroundSyncHost({
      blocker: fakeBlocker(), monitor: new FakeMonitor(), stayAwake: memoryStayAwake(),
      secrets,
      chooseApnsKeyFile: async () => pem,
      loadPeers: async () => [{ deviceId: 'iphone', deviceName: 'iPhone', wake: phoneWake }],
      apnsTransport: { post: async (request) => { transportPosts.push(request); return { status: 200, body: '' } }, close: () => {} },
    })
    return { host, secrets, transportPosts }
  }

  it('imports the .p8 into the secret store and never returns the key', async () => {
    const { host, secrets } = makeHost()
    expect((await host.status()).push).toMatchObject({ configured: false })
    const status = await host.importApnsKey({ keyId: 'abc123defg', teamId: 'TEAM123456' })
    expect(status.push).toMatchObject({ configured: true, keyId: 'ABC123DEFG', teamId: 'TEAM123456' })
    expect(JSON.stringify(status)).not.toContain('PRIVATE KEY')
    expect(JSON.parse(secrets.values.get('apnsAuthKey') ?? '{}')).toMatchObject({ keyId: 'ABC123DEFG', privateKeyPem: pem.trim() })
    await expect(host.importApnsKey({ keyId: 'bad', teamId: 'TEAM123456' })).rejects.toThrow(/Key ID/)
    expect((await host.removeApnsKey()).push.configured).toBe(false)
    expect(secrets.values.has('apnsAuthKey')).toBe(false)
    host.dispose()
  })

  // LAN-TRUST-RECOVER: decrypting the saved key reads the Keychain ("Poutine Safe Storage"), so
  // launch and every window's status read know only that a key is saved.
  it('reads a saved APNs key only for the Settings section or a sent wake push, never at launch', async () => {
    const { host: first, secrets } = makeHost()
    await first.importApnsKey({ keyId: 'ABC123DEFG', teamId: 'TEAM123456' })
    first.dispose()
    const get = vi.spyOn(secrets, 'get')

    const { host: relaunched } = makeHost(secrets)
    await relaunched.ready
    const launch = await relaunched.status()
    expect(launch.push).toMatchObject({ configured: true })
    expect(launch.push.keyId).toBeUndefined()
    expect(get).not.toHaveBeenCalled()
    expect((await relaunched.settingsStatus()).push).toMatchObject({ configured: true, keyId: 'ABC123DEFG', teamId: 'TEAM123456' })
    expect(get).toHaveBeenCalledTimes(1)
    relaunched.dispose()

    get.mockClear()
    const { host: woken, transportPosts } = makeHost(secrets)
    await woken.status()
    expect(get).not.toHaveBeenCalled()
    woken.noteHelperEvent({ kind: 'peers_pending', repoPath: '/v/A', deviceIds: ['iphone'] })
    await vi.waitFor(() => expect(transportPosts).toHaveLength(1))
    expect(get).toHaveBeenCalledTimes(1)
    woken.dispose()
  })

  it('sends a test push through the injected transport and reports the result per device', async () => {
    const { host, transportPosts } = makeHost()
    expect((await host.testPush('iphone')).status).toBe('not-configured')
    await host.importApnsKey({ keyId: 'ABC123DEFG', teamId: 'TEAM123456' })
    expect((await host.testPush('iphone')).status).toBe('sent')
    expect(transportPosts).toHaveLength(1)
    expect((await host.status()).push.devices).toEqual([
      expect.objectContaining({ deviceId: 'iphone', deviceName: 'iPhone', environment: 'development', lastPush: expect.objectContaining({ status: 'sent' }) }),
    ])
    host.dispose()
  })

  it('wakes a pending, disconnected iPhone from the helper event stream', async () => {
    const { host, transportPosts } = makeHost()
    await host.importApnsKey({ keyId: 'ABC123DEFG', teamId: 'TEAM123456' })
    host.noteHelperEvent({ kind: 'peers_pending', repoPath: '/v/A', deviceIds: ['iphone'] })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(transportPosts).toHaveLength(1)
    host.dispose()
  })
})

describe('LAN background sync host — sleep proxy (L2)', () => {
  it('checks for a sleep proxy only when asked and keeps the last result in the status', async () => {
    let checks = 0
    const host = createLanBackgroundSyncHost({
      blocker: fakeBlocker(), monitor: new FakeMonitor(), stayAwake: memoryStayAwake(),
      checkSleepProxy: async () => { checks += 1; return { wakeForNetworkAccess: true, proxies: ['Living Room'], wakeable: true, checkedAt: '2026-09-27T00:00:00.000Z' } },
    })
    expect((await host.status()).sleepProxy).toBeUndefined()
    expect(checks).toBe(0)
    expect((await host.checkSleepProxy()).sleepProxy).toMatchObject({ wakeable: true, proxies: ['Living Room'] })
    expect((await host.status()).sleepProxy?.wakeable).toBe(true)
    host.dispose()
  })
})

describe('LAN background sync host — open at login (L2)', () => {
  it('reads and sets the OS login item (Poutine keeps syncing from the menu bar)', async () => {
    let openAtLogin = false
    const host = createLanBackgroundSyncHost({
      blocker: fakeBlocker(), monitor: new FakeMonitor(), stayAwake: memoryStayAwake(),
      loginItem: { get: () => openAtLogin, set: (enabled) => { openAtLogin = enabled } },
    })
    expect(await host.status()).toMatchObject({ openAtLogin: false, openAtLoginAvailable: true })
    expect((await host.setOpenAtLogin(true)).openAtLogin).toBe(true)
    expect(openAtLogin).toBe(true)
    host.dispose()
  })
})
