/**
 * The renderer's OS reachability feed (D2, V9) into src/domain/networkReachability.ts: on
 * iOS NWPathMonitor through the native contract (`onNetworkReachability`, PoutineDiagnostics),
 * elsewhere navigator.onLine and the window's online/offline events. In Electron those come from
 * the same OS network notifier as main's `net.isOnline()` (electron/networkReachability.ts), so
 * the two agree. Nothing else reads navigator.onLine (concern check `network-error-owner`).
 */
import { reportOsReachability } from '../domain/networkReachability'
import { platformApi } from './platformApi'
import type { PlatformApi } from './platformApiTypes'

let stopFeed: (() => void) | undefined

/** Starts the one feed (a second call returns the running one's stop). */
export function startNetworkReachabilityFeed(
  api: Pick<PlatformApi, 'onNetworkReachability'> | null = platformApi(),
  target: Pick<Window, 'navigator' | 'addEventListener' | 'removeEventListener'> | undefined = typeof window === 'undefined' ? undefined : window,
): () => void {
  if (stopFeed) return stopFeed
  let stop: () => void
  if (api?.onNetworkReachability) {
    stop = api.onNetworkReachability(reportOsReachability)
  } else if (target) {
    const read = () => reportOsReachability(target.navigator.onLine ? 'online' : 'offline')
    read()
    target.addEventListener('online', read)
    target.addEventListener('offline', read)
    stop = () => {
      target.removeEventListener('online', read)
      target.removeEventListener('offline', read)
    }
  } else {
    return () => undefined
  }
  stopFeed = () => {
    stop()
    stopFeed = undefined
  }
  return stopFeed
}
