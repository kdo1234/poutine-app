/**
 * Main's reachability (D2, V9): Electron's `net.isOnline()`, the same OS network notifier the
 * renderer's navigator.onLine reads (src/platform/networkReachabilityFeed.ts), so main and the
 * renderer agree. Main's own network callers (the tracker relay) ask this before a request; it
 * is the one place main reads `net.isOnline` (concern check `network-error-owner`).
 */
import { net } from 'electron'

/** False only when the OS has no network at all; a captive portal or a dead VPN still reads true. */
export function mainNetworkOnline(): boolean {
  return net.isOnline()
}
