/**
 * L2 "Syncing while devices sleep" — the Mac main-process owner (docs/technical-guide.md).
 * Wires the power policy (electron/lanSyncPowerPolicy.ts) and the silent-push waker
 * (electron/apnsWakeDispatcher.ts + apnsSender.ts) to the helper's event stream, keeps
 * the device-local setting `stayAwakeOnPower` in the app settings file (never in a vault,
 * never synced) and the APNs `.p8` key + key id + team id in the main-process secret
 * store, and serves the Settings section over purpose-scoped IPC. No channel ever
 * returns the key or a device token.
 */
import type { LanBackgroundPushStatus, LanBackgroundSyncStatus, LanSyncPowerState } from '../src/platform/lanBackgroundSyncTypes'
import type { SyncEvent } from '../src/app/syncBridge'
import {
  createApnsSender,
  createHttp2ApnsTransport,
  parseApnsAuthKey,
  parseApnsIds,
  type ApnsCredentials,
  type ApnsPushResult,
  type ApnsTransport,
} from './apnsSender'
import { createApnsWakeDispatcher, type ApnsPeer } from './apnsWakeDispatcher'
import type { SecretStore } from './secretStore'
import { checkSleepProxy, type SleepProxyStatus } from './sleepProxyStatus'
import { createLanSyncPowerPolicy, type BatteryPowerSource, type PowerSaveBlockerLike } from './lanSyncPowerPolicy'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { decodeJsonOrThrow, isShape, isString } from '../src/domain/jsonDecode'

export type {  LanBackgroundSyncStatus }

export type LanBackgroundSyncHostOptions = {
  blocker: PowerSaveBlockerLike
  monitor: BatteryPowerSource
  stayAwake: { read(): Promise<boolean>; write(enabled: boolean): Promise<void> }
  publish?: (status: LanBackgroundSyncStatus) => void
  /** Main-process secret store holding the APNs auth key (absent: push unavailable). `has`
   *  answers without decrypting; `get` decrypts, so it runs only when a push is sent or the
   *  Settings section reads the key's ids, never at launch. */
  secrets?: Pick<SecretStore, 'get' | 'set' | 'delete' | 'has'>
  /** Let the owner pick the `.p8` file; resolves its contents (null = cancelled). */
  chooseApnsKeyFile?: () => Promise<string | null>
  /** The helper's paired devices with their stored wake info. */
  loadPeers?: () => Promise<ApnsPeer[]>
  /** HTTP/2 transport to APNs (tests inject a local mock). */
  apnsTransport?: ApnsTransport
  checkSleepProxy?: () => Promise<SleepProxyStatus>
  /** The OS login item ("open at login"); absent in throwaway profiles. */
  loginItem?: { get(): boolean; set(enabled: boolean): void }
}

export type LanBackgroundSyncHost = {
  /** Resolves once the stored settings are loaded and applied. */
  ready: Promise<void>
  /** Every window's read (the power bridge at launch): reads no saved secret. */
  status(): Promise<LanBackgroundSyncStatus>
  /** The Settings section's read: also decrypts a saved APNs key to show its key and team ids. */
  settingsStatus(): Promise<LanBackgroundSyncStatus>
  setStayAwakeOnPower(enabled: boolean): Promise<LanBackgroundSyncStatus>
  importApnsKey(ids: { keyId: unknown; teamId: unknown }): Promise<LanBackgroundSyncStatus>
  removeApnsKey(): Promise<LanBackgroundSyncStatus>
  testPush(deviceId: string): Promise<ApnsPushResult>
  checkSleepProxy(): Promise<LanBackgroundSyncStatus>
  setOpenAtLogin(enabled: boolean): Promise<LanBackgroundSyncStatus>
  /** Every helper event, before the renderer filter (peers_pending, sync progress). */
  noteHelperEvent(event: SyncEvent): void
  dispose(): void
}

const apnsAuthKeySecretName = 'apnsAuthKey'

export function createLanBackgroundSyncHost(options: LanBackgroundSyncHostOptions): LanBackgroundSyncHost {
  let config: { stayAwakeOnPower: boolean } = { stayAwakeOnPower: false }
  let loaded = false
  let credentialsCache: ApnsCredentials | null | undefined
  /** Whether an APNs key is saved, known without decrypting it (until `credentials()` has run). */
  let apnsKeySaved = false
  let sleepProxy: SleepProxyStatus | undefined

  async function credentials(): Promise<ApnsCredentials | null> {
    if (credentialsCache !== undefined) return credentialsCache
    try {
      const raw = await options.secrets?.get(apnsAuthKeySecretName)
      credentialsCache = raw ? parseApnsAuthKey(decodeJsonOrThrow(raw, isShape<ApnsCredentials>({ keyId: isString, teamId: isString, privateKeyPem: isString }))) : null
    } catch {
      credentialsCache = null
    }
    return credentialsCache
  }

  const transport = options.apnsTransport ?? createHttp2ApnsTransport()
  const sender = createApnsSender({ credentials, transport })
  const dispatcher = createApnsWakeDispatcher({
    sender,
    loadPeers: options.loadPeers ?? (() => Promise.resolve([])),
    onPush: () => { void publishNow() },
  })

  function pushStatus(): LanBackgroundPushStatus {
    const creds = credentialsCache
    return {
      configured: creds === undefined ? apnsKeySaved : Boolean(creds),
      ...(creds ? { keyId: creds.keyId, teamId: creds.teamId } : {}),
      devices: dispatcher.devices(),
    }
  }
  function openAtLogin() {
    try {
      return options.loginItem?.get() ?? false
    } catch {
      // best-effort: a login-item setting that cannot be read stays off
      return false
    }
  }
  const snapshot = (power: LanSyncPowerState): LanBackgroundSyncStatus => ({
    ...config, openAtLogin: openAtLogin(), openAtLoginAvailable: Boolean(options.loginItem), power, push: pushStatus(), ...(sleepProxy ? { sleepProxy } : {}),
  })
  const policy = createLanSyncPowerPolicy({
    blocker: options.blocker,
    monitor: options.monitor,
    onChange: (power) => { if (loaded) options.publish?.(snapshot(power)) },
  })

  async function publishNow() {
    await credentials()
    if (loaded) options.publish?.(snapshot(policy.state()))
  }

  const ready = (async () => {
    const [stayAwakeOnPower, keySaved] = await Promise.all([options.stayAwake.read(), options.secrets?.has(apnsAuthKeySecretName) ?? false])
    apnsKeySaved = keySaved
    config = { stayAwakeOnPower }
    loaded = true
    policy.setStayAwakeOnPower(config.stayAwakeOnPower)
  })()

  return {
    ready,
    async status() {
      await ready
      return snapshot(policy.state())
    },
    async settingsStatus() {
      await ready
      await credentials()
      return snapshot(policy.state())
    },
    async setStayAwakeOnPower(enabled) {
      await ready
      config = { ...config, stayAwakeOnPower: enabled }
      await options.stayAwake.write(enabled)
      policy.setStayAwakeOnPower(enabled)
      return snapshot(policy.state())
    },
    async importApnsKey(ids) {
      await ready
      if (!options.secrets || !options.chooseApnsKeyFile) throw new Error('Silent push is not available in this build.')
      // Validate the ids before asking for the file, then the key itself.
      parseApnsIds(ids)
      const pem = await options.chooseApnsKeyFile()
      if (pem === null) return snapshot(policy.state())
      const parsed = parseApnsAuthKey({ ...ids, privateKeyPem: pem })
      await options.secrets.set(apnsAuthKeySecretName, JSON.stringify(parsed))
      credentialsCache = parsed
      apnsKeySaved = true
      sender.reset()
      await dispatcher.refreshPeers()
      return snapshot(policy.state())
    },
    async removeApnsKey() {
      await ready
      await options.secrets?.delete(apnsAuthKeySecretName)
      credentialsCache = null
      apnsKeySaved = false
      sender.reset()
      return snapshot(policy.state())
    },
    async testPush(deviceId) {
      await ready
      return dispatcher.testPush(deviceId)
    },
    async setOpenAtLogin(enabled) {
      await ready
      if (!options.loginItem) throw new Error('Open at login is not available for this profile.')
      options.loginItem.set(enabled)
      return snapshot(policy.state())
    },
    async checkSleepProxy() {
      await ready
      sleepProxy = await (options.checkSleepProxy ?? checkSleepProxy)()
      return snapshot(policy.state())
    },
    noteHelperEvent(event) {
      dispatcher.noteHelperEvent(event)
      if (event.kind === 'peers_pending') policy.setPendingPeers(event.repoPath ?? '', event.deviceIds ?? [])
      else policy.noteHelperEvent(event)
    },
    dispose() {
      policy.dispose()
      transport.close()
    },
  }
}

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export const lanBackgroundSyncStatusChannel = 'lanBackgroundSync:status-changed'

export function registerLanBackgroundSyncIpc(ipc: IpcLike, host: LanBackgroundSyncHost) {
  ipc.handle('lanBackgroundSync:status', () => host.status())
  ipc.handle('lanBackgroundSync:settingsStatus', () => host.settingsStatus())
  ipc.handle('lanBackgroundSync:setStayAwakeOnPower', async (_event, enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('Expected a boolean.')
    return host.setStayAwakeOnPower(enabled)
  })
  ipc.handle('lanBackgroundSync:importApnsKey', async (_event, ids) => {
    const { keyId, teamId } = (ids ?? {}) as { keyId?: unknown; teamId?: unknown }
    return host.importApnsKey({ keyId, teamId })
  })
  ipc.handle('lanBackgroundSync:removeApnsKey', () => host.removeApnsKey())
  ipc.handle('lanBackgroundSync:checkSleepProxy', () => host.checkSleepProxy())
  ipc.handle('lanBackgroundSync:setOpenAtLogin', async (_event, enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('Expected a boolean.')
    return host.setOpenAtLogin(enabled)
  })
  ipc.handle('lanBackgroundSync:testPush', async (_event, deviceId) => {
    if (typeof deviceId !== 'string' || !deviceId) throw new Error('Choose a device.')
    return host.testPush(deviceId)
  })
}
