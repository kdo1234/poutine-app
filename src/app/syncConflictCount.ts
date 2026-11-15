import { useEffect, useSyncExternalStore } from 'react'
import { listMountedVaultConflicts, syncConflictStore } from './syncAdapter'
import { onUnrelatedHistoryAnswered, showUnrelatedHistoryQuestions } from './appNoticeStore'
import { subscribeLanSyncEvents } from './lanSyncAdapter'
import { logRuntimeError } from '../services/logger'
import { createExternalStore } from '../domain/externalStore'
import { markdownTextLines } from '../domain/markdownLineEndings'

// A4: a single shared, live count of objects with pending sync conflicts, so the
// awareness badge can render at the navigation level (desktop sidebar + phone nav)
// WITHOUT opening the Sync panel. The Sync panel keeps its own detailed list; this
// store only tracks the headline count — over every vault the window mounted, each
// read from its own inbox — and stays in sync via the same onSyncConflictEvent stream
// the panel listens to.
const countStore = createExternalStore(0)
let started = false
/** The window's mounted vault roots (primary first), set by the badge hooks. */
let countRoots: string[] = []
/** Last count read per vault root, kept for a vault whose inbox read fails transiently. */
const countByRoot = new Map<string, number>()

async function refresh() {
  try {
    if (!syncConflictStore().list) {
      countStore.set(0)
      return
    }
    const roots = countRoots
    const inboxes = await listMountedVaultConflicts(roots.map((path) => ({ vaultId: '', name: '', path })))
    // Count distinct objects in conflict (matching the in-panel badge), not raw
    // per-field entries, so "3" means three objects need attention.
    // The Sync panel's model module loads with the first count, not at startup.
    const { groupSyncConflictsByObject } = await import('./syncPanelModels')
    for (const inbox of inboxes) {
      // Leave a vault's prior count in place on a transient read failure.
      // A held mass deletion (Y2) and an open restored-history question (SY6) wait on the user too:
      // one per peer. A declined one waits on nothing (the user chose to keep sync paused).
      if (inbox.error) continue
      const openQuestions = inbox.unrelatedHistories.filter((history) => !history.declined).length
      countByRoot.set(inbox.vault.path, groupSyncConflictsByObject(inbox.conflicts, inbox.vault.path).length + inbox.heldDeletions.length + openQuestions)
      // SY6: each question, open or declined, is a notice (the notify owner), resolved once it is answered.
      showUnrelatedHistoryQuestions(inbox.vault.path, inbox.unrelatedHistories)
    }
    for (const root of [...countByRoot.keys()]) if (!roots.includes(root)) countByRoot.delete(root)
    const next = [...countByRoot.values()].reduce((sum, count) => sum + count, 0)
    countStore.set(next)
  } catch (error) {
    logRuntimeError('sync.conflict_count_failed', error)
  }
}

function ensureStarted() {
  if (started) return
  started = true
  syncConflictStore().subscribe?.(() => {
    void refresh()
  })
  // A sync round that ended (a refused restored history, SY6, records its question then) re-reads too.
  subscribeLanSyncEvents((event) => {
    if (event.kind === 'sync_complete' || event.kind === 'error') void refresh()
  })
  onUnrelatedHistoryAnswered(() => { void refresh() })
}

function setCountRoots(roots: string[]) {
  if (roots.length === countRoots.length && roots.every((root, index) => root === countRoots[index])) return
  countRoots = roots
  void refresh()
}

/** Imperatively re-read the count (e.g. after a sync completes). */
export function refreshSyncConflictCount() {
  ensureStarted()
  void refresh()
}

/** Live count of objects with pending sync conflicts in the window's mounted vaults (`vaultRoots`, primary first). 0 when none / unsupported. */
export function useSyncConflictCount(vaultRoots: readonly string[]): number {
  const rootsKey = vaultRoots.filter(Boolean).join('\n')
  useEffect(() => {
    ensureStarted()
    setCountRoots(rootsKey ? markdownTextLines(rootsKey) : [])
  }, [rootsKey])
  return useSyncExternalStore(countStore.subscribe, countStore.get)
}
