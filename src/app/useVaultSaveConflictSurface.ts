import { useEffect, useRef } from 'react'
import { vaultSaveConflictEvent, type VaultSaveConflictEventDetail } from '../services/localSaveConflictInbox'
import { refreshSyncConflictCount } from './syncConflictCount'

/**
 * Surfaces save-boundary conflicts (an in-app save that could not be merged with
 * an external change) through the existing UI: the sync conflict inbox badge is
 * refreshed, and the object's panel is flagged "changed on disk" so it offers
 * Discard Changes / Save Draft Over Latest Base.
 */
export function useVaultSaveConflictSurface(vaultPath: string, onConflict: (detail: VaultSaveConflictEventDetail) => void) {
  const onConflictRef = useRef(onConflict)
  useEffect(() => {
    onConflictRef.current = onConflict
  })
  useEffect(() => {
    function handle(event: Event) {
      const detail = (event as CustomEvent<VaultSaveConflictEventDetail>).detail
      if (!detail || detail.root !== vaultPath) return
      refreshSyncConflictCount()
      onConflictRef.current(detail)
    }
    window.addEventListener(vaultSaveConflictEvent, handle)
    return () => window.removeEventListener(vaultSaveConflictEvent, handle)
  }, [vaultPath])
}

export function markSaveConflictsAsDirtyBaseChanged(current: Record<string, boolean>, objectId: string) {
  return current[objectId] ? current : { ...current, [objectId]: true }
}
