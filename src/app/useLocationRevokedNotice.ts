/**
 * "Sync when I get home" turns itself off when Location is turned off for Poutine in Settings
 * (the native controller notices on foreground, HomeArrivalController.reconcileAuthorization).
 * This asks once the app is up and again on every foreground, and shows the Location notice
 * (Open Settings) while the native side says that is why the option is off (Z13).
 */
import { useEffect } from 'react'
import type { HomeArrivalState } from '../platform/lanBackgroundSyncTypes'
import { platformApi } from '../platform/platformApi'
import { locationAlwaysNeededNotice } from '../domain/appNotices'
import { publishAppNotice, publishPermissionDenied, resolvePermissionDenied } from './appNoticeStore'

/**
 * The Location notice for `state`: shown while location is revoked, gone once the option is on or
 * answered again. Location that is on but below Always (while using the app) says Always is needed;
 * one that is off says it is off.
 */
export function showLocationRevokedNotice(state: Pick<HomeArrivalState, 'enabled' | 'locationRevoked' | 'authorization'>) {
  if (!state.locationRevoked) resolvePermissionDenied('location')
  else if (state.authorization === 'whenInUse') publishAppNotice(locationAlwaysNeededNotice())
  else publishPermissionDenied('location')
}

export function useLocationRevokedNotice() {
  useEffect(() => {
    const check = () => {
      const api = platformApi()
      if (!api?.homeArrivalState) return
      const pending = api.homeArrivalState()
      void (async () => {
        try {
          return showLocationRevokedNotice(await pending)
        } catch {
          // best-effort: a missing location reading leaves the current notice
        }
      })()
    }
    check()
    window.addEventListener('poutineAppForeground', check)
    return () => window.removeEventListener('poutineAppForeground', check)
  }, [])
}
