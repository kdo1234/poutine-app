import type { MirrorRunSummary } from '../domain/trackerMirror/mirrorTypes'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'

/**
 * The Tracker mirror settings section's handle on this window's mirror
 * runtime (like routineRunNow.ts): the runtime registers "Sync Now" for
 * its vault and announces finished runs, so the section needs no prop
 * threading through the app shell.
 */
const trackerMirrorRunEvent = 'poutine:tracker-mirror-run'

export type TrackerMirrorRunEventDetail = { root: string; linkId: string }

type SyncNow = (linkId?: string) => Promise<MirrorRunSummary[]>

const syncNowByVault = new Map<string, SyncNow>()

export function registerTrackerMirrorSyncNow(vaultPath: string, syncNow: SyncNow): () => void {
  syncNowByVault.set(vaultPath, syncNow)
  return () => {
    if (syncNowByVault.get(vaultPath) === syncNow) syncNowByVault.delete(vaultPath)
  }
}

export async function syncTrackerMirrorNow(vaultPath: string, linkId?: string): Promise<MirrorRunSummary[]> {
  const syncNow = syncNowByVault.get(vaultPath)
  if (!syncNow) throw new Error('The tracker mirror is not running in this window yet.')
  return syncNow(linkId)
}

export function announceTrackerMirrorRun(detail: TrackerMirrorRunEventDetail) {
  if (typeof window === 'undefined') return
  dispatchTypedEvent(trackerMirrorRunEvent, window, { detail })
}

export function subscribeTrackerMirrorRuns(listener: (detail: TrackerMirrorRunEventDetail) => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const handler = (event: Event) => listener((event as CustomEvent<TrackerMirrorRunEventDetail>).detail)
  window.addEventListener(trackerMirrorRunEvent, handler)
  return () => window.removeEventListener(trackerMirrorRunEvent, handler)
}
