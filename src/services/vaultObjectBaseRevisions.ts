import { objectIdFromPath } from '../domain/objectStorage'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { slashPath } from '../domain/vaultPathIdentity'

/**
 * Base revisions for compare-before-write (vault save boundary).
 *
 * For each object file, the text the app's in-memory copy is based on: the file
 * as first read from disk, then whatever the app itself last wrote. A save whose
 * file no longer matches its base was changed outside this app session (external
 * editor, sync, another window) and is three-way merged instead of overwritten.
 *
 * Loads only record a base when none exists: a later disk read (watcher, reindex)
 * must never move the base under an in-app copy that may still hold stale edits.
 * The base moves only on this app's own writes, or on an explicit user choice to
 * adopt the disk version (save over / discard and reload).
 */
const baseTextByPath = new Map<string, string>()

export function objectBaseKey(path: string) {
  const collapsed = slashPath(path).replace(/\/{2,}/gu, '/')
  const keyed = /^[a-zA-Z]:/u.test(collapsed) ? `${collapsed.charAt(0).toUpperCase()}:${collapsed.slice(2)}` : collapsed
  return keyed.startsWith('/private/') ? keyed.slice('/private'.length) : keyed
}

export function objectBaseFor(path: string): string | undefined {
  return baseTextByPath.get(objectBaseKey(path))
}

export function recordObjectBase(path: string, text: string) {
  baseTextByPath.set(objectBaseKey(path), text)
}

export function recordObjectBaseIfAbsent(path: string, text: string) {
  const key = objectBaseKey(path)
  if (!baseTextByPath.has(key)) baseTextByPath.set(key, text)
}

export function forgetObjectBase(path: string) {
  baseTextByPath.delete(objectBaseKey(path))
}

export function clearObjectBases() {
  baseTextByPath.clear()
  // Stryker disable next-line CallExpression: equivalent — clearing the paths below already leaves nothing to adopt
  observedTextByPath.clear()
  // Stryker disable next-line CallExpression: equivalent — with the texts cleared above, the remaining paths adopt nothing
  observedPathsByObjectId.clear()
}

/**
 * A vault this window no longer holds (unmounted, not handed over): no in-app copy of
 * its objects is left, so a base recorded before would make the next mount's first
 * edit look like it raced a change made while the vault was away (a false conflict).
 * The next load records fresh bases.
 */
export function forgetObjectBasesUnder(root: string) {
  const prefix = rootPrefix(root)
  for (const map of [baseTextByPath, observedTextByPath]) {
    for (const key of [...map.keys()]) if (key.startsWith(prefix)) map.delete(key)
  }
  for (const [id, paths] of observedPathsByObjectId) {
    for (const key of [...paths]) if (key.startsWith(prefix)) paths.delete(key)
    if (paths.size === 0) observedPathsByObjectId.delete(id)
  }
}

function rootPrefix(root: string) {
  return `${trimTrailingSlashes(objectBaseKey(root))}/`
}

// Latest text read from disk per path (watcher / sync / reindex loads), so a panel
// that adopts that copy can adopt it as its save base too.
const observedTextByPath = new Map<string, string>()
const observedPathsByObjectId = new Map<string, Set<string>>()

export function recordObservedDiskText(path: string, text: string) {
  const key = objectBaseKey(path)
  observedTextByPath.set(key, text)
  // SD2: only an object's own file is that object's (a copy such as `task_a 2.toml` is not).
  const id = objectIdFromPath(key)?.id
  if (!id) return
  const paths = observedPathsByObjectId.get(id) ?? new Set<string>()
  paths.add(key)
  observedPathsByObjectId.set(id, paths)
}

/**
 * Open panels reload objects that changed on disk (watcher, sync, Rebuild
 * Index). For objects without a dirty draft the in-app copy now IS the disk
 * version, so the save base moves to it and the next edit saves normally instead
 * of being three-way merged against the pre-change base. Objects with a dirty
 * draft keep their old base (their draft may predate the change) and are flagged
 * "changed on disk" instead.
 */
export function adoptDiskBasesForCleanObjects<T extends { id: string }>(root: string, objects: readonly T[], isDirty: (object: T) => boolean) {
  const prefix = rootPrefix(root)
  for (const object of objects) {
    if (isDirty(object)) continue
    // Stryker disable next-line ArrayDeclaration: equivalent — a placeholder path has no observed text
    for (const key of observedPathsByObjectId.get(object.id) ?? []) {
      const text = observedTextByPath.get(key)
      if (text !== undefined && key.startsWith(prefix)) baseTextByPath.set(key, text)
    }
  }
}
