import { useSyncExternalStore } from 'react'
import { offlineIndicatorDetail, offlineIndicatorLabel } from '../domain/appNotices'
import { currentReachability, subscribeReachability } from '../domain/networkReachability'
import { InlineNotice } from './InlineNotice'

/**
 * The app chrome's one offline indicator (D2, V9): "Offline" in the desktop sidebar footer and the
 * iPhone slide-menu footer while the reachability owner (src/domain/networkReachability.ts) says
 * offline; nothing otherwise. `unknown` is not offline, so a failed request alone never shows it.
 */
export function OfflineIndicator() {
  const state = useSyncExternalStore(subscribeReachability, currentReachability)
  if (state !== 'offline') return null
  return (
    <InlineNotice live className="offline-indicator" tooltip={offlineIndicatorDetail}>
      {offlineIndicatorLabel}
    </InlineNotice>
  )
}
