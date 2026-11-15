import { useEffect } from 'react'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { nowMs } from '../domain/dateKeys'

/**
 * Local edits typed into an editor but not yet committed to the draft store
 * (MarkdownBodyEditor delays its onChange commit; see markdownCommitDelayMs). Tracked synchronously
 * from the first keystroke so an object counts as dirty before any debounce: a
 * watcher reload must never adopt the disk version as the save base while such
 * keystrokes exist — their save is then compare-before-write merged against the
 * base they were typed on (merge or conflict, never overwrite).
 *
 * The flag clears when the editor commits (the draft then carries the edit) or,
 * as a safety net for input that produced no change, after an idle timeout.
 *
 * Keyed by vault and object id (APP-2): typing in one vault's note never makes the
 * object of the same id in another vault count as dirty.
 */
const pendingSince = new Map<string, number>()
const idleClearTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pendingLocalEditIdleMs = 3_000

function editKey(vaultPath: string, objectId: string) {
  return `${trimTrailingSlashes(vaultPath)}\u0000${objectId}`
}

export function markPendingLocalEdit(vaultPath: string, objectId: string) {
  if (!objectId) return
  const key = editKey(vaultPath, objectId)
  pendingSince.set(key, nowMs())
  const previous = idleClearTimers.get(key)
  if (previous !== undefined) clearTimeout(previous)
  idleClearTimers.set(key, setTimeout(() => clearPendingKey(key), pendingLocalEditIdleMs))
}

function clearPendingKey(key: string) {
  pendingSince.delete(key)
  const timer = idleClearTimers.get(key)
  if (timer !== undefined) clearTimeout(timer)
  idleClearTimers.delete(key)
}

export function clearPendingLocalEdit(vaultPath: string, objectId: string) {
  clearPendingKey(editKey(vaultPath, objectId))
}

export function hasPendingLocalEdit(vaultPath: string, objectId: string) {
  return pendingSince.has(editKey(vaultPath, objectId))
}

export function clearAllPendingLocalEdits() {
  for (const key of [...pendingSince.keys()]) clearPendingKey(key)
}

/** Marks `objectId` (of the vault at `vaultPath`) dirty on every content-changing input
 *  inside `ref` (`beforeinput` covers typing, paste, cut, drop, IME) and on checklist
 *  checkbox toggles, synchronously and before the editor's debounce. */
export function usePendingLocalEditTracking(element: HTMLElement | null, vaultPath: string, objectId: string) {
  useEffect(() => {
    if (!element || !objectId) return
    const onBeforeInput = () => markPendingLocalEdit(vaultPath, objectId)
    const onPointerDown = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('li[role="checkbox"]')) markPendingLocalEdit(vaultPath, objectId)
    }
    element.addEventListener('beforeinput', onBeforeInput, true)
    element.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      element.removeEventListener('beforeinput', onBeforeInput, true)
      element.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [element, objectId, vaultPath])
}
