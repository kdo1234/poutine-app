/**
 * L2 "Syncing while devices sleep" — the status the Mac main process
 * (electron/lanBackgroundSync.ts) serves to the Settings section. Never carries an
 * APNs key or device token.
 */

export type LanSyncHoldReason = 'sync-activity' | 'unacked-commits' | 'stay-awake-on-power'

export type LanSyncPowerState = {
  /** Poutine currently holds an idle-sleep assertion. */
  holding: boolean
  reasons: LanSyncHoldReason[]
  onBattery: boolean
  stayAwakeOnPower: boolean
  /** Paired devices missing this Mac's latest commit. */
  pendingPeerIds: string[]
  /** Epoch ms when the current unacked-commits hold releases. */
  unackedHoldUntil?: number
}

export type ApnsEnvironment = 'development' | 'production'

type ApnsPushStatus = 'sent' | 'coalesced' | 'not-configured' | 'unregistered' | 'failed'

export type ApnsPushResult = {
  status: ApnsPushStatus
  at: string
  httpStatus?: number
  reason?: string
}

export type ApnsPushDevice = {
  deviceId: string
  deviceName?: string
  environment: ApnsEnvironment
  lastPush?: ApnsPushResult
}

export type LanBackgroundPushStatus = {
  configured: boolean
  keyId?: string
  teamId?: string
  /** Paired devices that shared a push token (never the token itself). */
  devices: ApnsPushDevice[]
}

export type SleepProxyStatus = {
  /** pmset `womp` ("Wake for network access"); null when it can't be read. */
  wakeForNetworkAccess: boolean | null
  /** Sleep proxies answering on the local network right now. */
  proxies: string[]
  wakeable: boolean
  checkedAt: string
}

export type LanBackgroundSyncStatus = {
  stayAwakeOnPower: boolean
  /** Poutine opens at login (menu bar + sync), per the OS login item. */
  openAtLogin: boolean
  /** False for throwaway profiles, which never touch the owner's login items. */
  openAtLoginAvailable: boolean
  power: LanSyncPowerState
  push: LanBackgroundPushStatus
  /** Last "Check" for a Bonjour sleep proxy (absent until the owner asks). */
  sleepProxy?: SleepProxyStatus
}

/** iPhone/iPad "Sync when I get home" (device-local; PoutineLanSync plugin). */
export type HomeArrivalState = {
  enabled: boolean
  homeSet: boolean
  authorization: 'notDetermined' | 'denied' | 'whenInUse' | 'always'
  /** Location was turned off in Settings while this was on, so it turned itself off (until the person turns it on or off again). */
  locationRevoked: boolean
}
