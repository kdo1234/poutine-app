/**
 * Wording for the "Syncing While Devices Sleep" settings section (L2). Pure: the
 * section (src/components/BackgroundSyncSettings.tsx) only renders these lines.
 */
import { formatRelative } from '../domain/appLocale'
import type { ApnsPushResult, LanSyncPowerState, SleepProxyStatus } from '../platform/lanBackgroundSyncTypes'
import { nowMs } from '../domain/dateKeys'

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Why the Mac is (or is not) being kept awake right now. */
export function powerStatusLine(power: LanSyncPowerState, nameFor: (deviceId: string) => string, now = nowMs()): string {
  const pending = joinNames(power.pendingPeerIds.map(nameFor))
  const reasons = new Set(power.reasons)
  if (reasons.has('stay-awake-on-power')) return 'Staying awake while on power (the display can still sleep).'
  if (reasons.has('unacked-commits') && power.unackedHoldUntil) {
    const minutes = Math.max(1, Math.ceil((power.unackedHoldUntil - now) / 60_000))
    return `Holding off sleep for up to ${minutes} min so ${pending || 'your devices'} can catch up.`
  }
  if (reasons.has('sync-activity')) return 'Syncing now — sleep waits until it finishes.'
  const settled = pending
    ? `${pending} will catch up the next time ${power.pendingPeerIds.length === 1 ? 'it' : 'they'} can reach this Mac.`
    : 'Everything is synced. This Mac sleeps normally.'
  return power.stayAwakeOnPower && power.onBattery ? `On battery — stay awake is paused. ${settled}` : settled
}

/** The last silent push to one device. */
export function pushResultLabel(result: ApnsPushResult | undefined, now = nowMs()): string {
  if (!result) return 'No push sent yet'
  switch (result.status) {
    case 'sent':
      return `Last push delivered to Apple ${formatRelative(Date.parse(result.at), now)}`
    case 'unregistered':
      return 'Apple no longer accepts this device’s token — open Poutine on it to refresh it'
    case 'not-configured':
      return 'Import your push key first'
    case 'coalesced':
      return 'A push was sent in the last few minutes'
    default:
      return `Last push failed (${result.reason ?? (result.httpStatus ? `HTTP ${result.httpStatus}` : 'unknown error')})`
  }
}

/** The last "Check" for a Bonjour sleep proxy. */
export function sleepProxyLine(status: SleepProxyStatus | undefined): string {
  if (!status) return 'Not checked yet.'
  const proxies = joinNames(status.proxies)
  if (status.wakeable) return `Wakeable via sleep proxy: ${proxies} keeps this Mac reachable while it sleeps.`
  if (status.proxies.length > 0) return `Turn on “Wake for network access” so ${proxies} can wake this Mac.`
  return 'No sleep proxy found on this network (an Apple TV, HomePod, or a Raspberry Pi running one).'
}
