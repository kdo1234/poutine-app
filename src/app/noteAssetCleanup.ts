import type { ReadModelReader } from '../services/readModel/client/types'
import { logRuntimeError } from '../services/logger'
import { noteAssetFileExists } from './noteAssetCopy'
import { joinVaultPath, pathBaseName, pathParentDir } from '../domain/vaultPathIdentity'
import { pathCompareKey } from '../domain/textFold'
import { vaultPathForObject } from '../domain/objectSchemas'
import type { FileLinker } from '../services/readModel/fileLinks'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * Removing an image from a note does not delete its files at once. The editor
 * requests a cleanup; it runs only after the note's save has been written and
 * indexed, and deletes an image's files only when
 * - the note as saved no longer references the image, and
 * - no other note depends on this note's copy: one read lists the
 *   notes whose body links it (`fileLinkers`, the path-link index), and each
 *   of them has a copy in its own folder (a bare image source resolves there only).
 * When either answer is unknown (no index, a failed query) the files stay
 * (READ-2). The delete itself is a write-coordinator job (STORE-9).
 */
type PendingAssets = Set<string>

const pendingByNote = new Map<string, PendingAssets>()

function noteKey(root: string, noteId: string) {
  return `${trimTrailingSlashes(root)}\n${noteId}`
}

/** The image's asset stem: a full image and its thumbnail share it (`<id>-<name>`). */
export function noteAssetStem(path: string) {
  const fileName = pathBaseName(path)
  return fileName.replace(/(?:_thumb(?:-heic)?)?\.[^.]+$/u, '')
}

export function requestNoteAssetCleanup(root: string, noteId: string, paths: readonly string[]) {
  const key = noteKey(root, noteId)
  const pending = pendingByNote.get(key) ?? new Set<string>()
  for (const path of paths) if (path) pending.add(path)
  if (pending.size > 0) pendingByNote.set(key, pending)
}

export function hasPendingNoteAssetCleanup(root: string, noteId: string) {
  return pendingByNote.has(noteKey(root, noteId))
}

export function forgetNoteAssetCleanup(root: string, noteId: string) {
  pendingByNote.delete(noteKey(root, noteId))
}

/** Other notes looked at per image; more than this showing it and the files stay. */
const otherNoteCheckLimit = 10

/**
 * Does another note depend on this note's copy of the image at `path`? A note's bare image
 * source resolves in its own folder, so another note showing the image (a clone, a merge, a
 * paste) uses this file only while it has no copy of its own: it is copied from here when it is
 * next shown (noteAssetCopy.ts). True when one does, or when that can't be told (READ-2).
 */
async function otherNoteDependsOnImage(noteId: string, path: string, otherNoteIds: readonly string[]): Promise<boolean> {
  const folder = `/note/assets/${noteId}/`
  if (!path.includes(folder)) return otherNoteIds.length > 0
  const answers = await Promise.all(otherNoteIds.map((otherId) => noteAssetFileExists(path.replace(folder, `/note/assets/${otherId}/`))))
  return answers.some((exists) => exists !== true)
}

/** The vault-relative form of an absolute `path` under `root` (the form file_links keys are built from). */
function vaultRelativePath(root: string, path: string) {
  const prefix = `${trimTrailingSlashes(root)}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/**
 * Paths of the requested images that are safe to delete now that `savedContent` is on disk.
 * Another object depends on an image when the read model's file links (`fileLinkers`) show it
 * linking the file's own path, or, for a note, the bare file name resolved beside the note
 * (`note/<name>`: a clone's or a paste's image source, copied here when it is next shown).
 */
export async function noteAssetPathsSafeToDelete(root: string, noteId: string, savedContent: string, paths: readonly string[], readModel: ReadModelReader | null | undefined): Promise<string[]> {
  if (!readModel) return []
  const candidates = paths.filter((path) => {
    const stem = noteAssetStem(path)
    return Boolean(stem) && !savedContent.includes(stem)
  })
  if (candidates.length === 0) return []
  // Every spelling that names one of this note's images from another note's body (indexed
  // against that note's file folder): its own path, the bare name (copied here when shown),
  // and `../<noteId>/<name>` as the editor writes it. A full image and its thumbnail share a stem.
  const noteFolder = pathParentDir(vaultPathForObject('note', noteId))
  const spellings = (path: string) => [vaultRelativePath(root, path), joinVaultPath(noteFolder, pathBaseName(path)), joinVaultPath(noteId, pathBaseName(path))]
  const lookups = candidates.map((path) => [...new Set(candidates.filter((other) => noteAssetStem(other) === noteAssetStem(path)).flatMap(spellings))])
  let linkers: FileLinker[]
  try {
    linkers = await readModel.query('fileLinkers', { paths: [...new Set(lookups.flat())] })
  } catch (error) {
    logRuntimeError('index.note_asset_refs_failed', error)
    return []
  }
  const safe = await Promise.all(candidates.map(async (path, index) => {
    const keys = new Set((lookups[index] ?? []).map(pathCompareKey))
    // Any other object linking it counts; one with no copy of its own in that folder (a report has none) keeps the file.
    const otherNoteIds = [...new Set(linkers.filter((link) => keys.has(link.toPath) && link.id !== noteId).map((link) => link.id))]
    if (otherNoteIds.length >= otherNoteCheckLimit) return false
    return !(await otherNoteDependsOnImage(noteId, path, otherNoteIds))
  }))
  return candidates.filter((_, index) => safe[index])
}

/**
 * Runs after a note save (inside its write-coordinator job, after the read model
 * took the saved file). The reference check is an async read-model read; the
 * deletions it allows are enqueued as their own coordinator jobs and not awaited,
 * so this never waits on the queue it runs in. Resolves once they are enqueued
 * (callers in the queue must not await it).
 */
export async function runNoteAssetCleanupAfterSave(input: {
  root: string
  noteId: string
  savedContent: string
  readModel: ReadModelReader | null | undefined
  deleteVaultFile: (path: string) => Promise<unknown>
}): Promise<void> {
  const key = noteKey(input.root, input.noteId)
  const pending = pendingByNote.get(key)
  if (!pending) return
  pendingByNote.delete(key)
  for (const path of await noteAssetPathsSafeToDelete(input.root, input.noteId, input.savedContent, [...pending], input.readModel)) {
    void input.deleteVaultFile(path).catch((error) => logRuntimeError('note_asset.delete_failed', error))
  }
}
