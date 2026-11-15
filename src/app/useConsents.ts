/**
 * R21: the consent store's React view (src/services/consentStore.ts). Every hook instance shares
 * one snapshot, so the Settings toggle and the tool wiring, independent trees with no shared
 * props, see a change at once. The first mount reads the device-local settings.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { consentSnapshot, loadConsents, subscribeConsents, type ConsentSnapshot } from '../services/consentStore'

export function useConsents(): ConsentSnapshot {
  const snapshot = useSyncExternalStore(subscribeConsents, consentSnapshot)
  useEffect(() => { void loadConsents() }, [])
  return snapshot
}
