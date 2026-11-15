import { extractMarkdownAssetFilenames, type NoteAssetMove } from '../domain/noteAssetFilenames'
import { logRuntimeError } from '../services/logger'
import { AssetManager } from '../components/markdownAssetManager'
import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { ReadModelReader } from '../services/readModel/client/types'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { vaultWriteCoordinatorFor } from '../services/vaultWriteCoordinatorRegistry'
import { recordNoteDraftAssetFiles } from './noteDraftAssets'
import { escapeRegExp } from '../domain/regExpEscape'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * A note's images live in its own folder, `note/assets/<noteId>/`, and a bare image source
 * in its body (`x_thumb.webp`) resolves there only. A body copied into another note — a
 * clone, a merge, image markdown pasted from another note — therefore needs the files copied
 * into the receiving note's folder. Every copy is a write-coordinator job (STORE-9); a file
 * the source note does not have is skipped. This module is the only code that copies or moves
 * files into a note's asset folder (check-concern-owners 'note-asset-copy', FR81).
 */

/** A copy that wrote over (or created) `path`, so a failed merge can put it back. */
export type NoteAssetCopySnapshot = { path: string; previousBytes?: Uint8Array }

function noteAssetPath(vaultPath: string, noteId: string, filename: string) {
  return `${trimTrailingSlashes(vaultPath)}/note/assets/${noteId}/${filename}`
}

/** The image files a body references in its own note's folder (thumbnails and the full images they link). */
function noteBodyAssetFilenames(body: string): string[] {
  return extractMarkdownAssetFilenames(body)
}

/**
 * A body copied out of `fromNoteId` for another note (a clone): an image source that names
 * `fromNoteId`'s folder by path (`note/assets/<id>/x.png`, `assets/<id>/x.png`) becomes the bare
 * `x.png`, so it resolves in the receiving note's own folder once the files are copied there
 * and deleting the source note can't break it (FR81). Returns that body and the copies it needs.
 */
export function noteBodyCopiedFrom(body: string, fromNoteId: string, toNoteId: string): { body: string; moves: NoteAssetMove[] } {
  const ownFolder = new RegExp(`(\\]\\()\\/?(?:note\\/)?assets\\/${escapeRegExp(fromNoteId)}\\/([^/()\\s]+)`, 'gu')
  const rewritten = body.replace(ownFolder, '$1$2')
  return { body: rewritten, moves: noteAssetMovesForBody(rewritten, fromNoteId, toNoteId) }
}

/** The files `body` references, as moves from `fromNoteId`'s folder to `toNoteId`'s. */
export function noteAssetMovesForBody(body: string, fromNoteId: string, toNoteId: string): NoteAssetMove[] {
  return noteBodyAssetFilenames(body).map((filename) => ({ fromNoteId, toNoteId, filename }))
}

async function readBinary(api: Pick<PlatformApi, 'readBinaryFile'>, path: string): Promise<{ status: 'present'; bytes: Uint8Array } | { status: 'absent' } | { status: 'unreadable' }> {
  if (!api.readBinaryFile) return { status: 'unreadable' }
  try {
    return { status: 'present', bytes: new Uint8Array(await api.readBinaryFile(path)) }
  } catch (error) {
    return isMissingFileError(error) ? { status: 'absent' } : { status: 'unreadable' }
  }
}

/** Is there a regular file at `path`: true, false when it is absent, or null when that can't be told (READ-2). A stat, never a read of the file. */
export async function noteAssetFileExists(path: string, api: PlatformApi | null | undefined = platformApi()): Promise<boolean | null> {
  if (!api?.fileExists) return null
  try {
    return (await api.fileExists(path)) === true
  } catch (error) {
    return isMissingFileError(error) ? false : null
  }
}

/** Copies the moves' files (those the source has) through the vault's write coordinator.
 *  Rejects when this platform can't copy files at all (never a silent skip). */
export async function copyNoteAssets(vaultPath: string, moves: readonly NoteAssetMove[]): Promise<NoteAssetCopySnapshot[]> {
  const api = platformApi()
  if (!moves.some((move) => move.fromNoteId !== move.toNoteId)) return []
  if (!api?.readBinaryFile || !api.writeBinaryFile) throw new Error('This device cannot copy note image files.')
  const coordinator = vaultWriteCoordinatorFor(vaultPath)
  const copied: NoteAssetCopySnapshot[] = []
  for (const move of moves) {
    if (move.fromNoteId === move.toNoteId) continue
    const source = await readBinary(api, noteAssetPath(vaultPath, move.fromNoteId, move.filename))
    if (source.status !== 'present') continue
    const destination = noteAssetPath(vaultPath, move.toNoteId, move.filename)
    const previous = await readBinary(api, destination)
    await coordinator.writeVaultFile(vaultPath, destination, source.bytes)
    copied.push(previous.status === 'present' ? { path: destination, previousBytes: previous.bytes } : { path: destination })
    // A file this copy created belongs to the receiving note's editing session until it is saved.
    if (previous.status === 'absent') recordNoteDraftAssetFiles(vaultPath, move.toNoteId, [destination])
  }
  return copied
}

/** Undoes `copyNoteAssets` (a merge whose mutations failed). */
export async function restoreNoteAssetCopies(vaultPath: string, copied: readonly NoteAssetCopySnapshot[]) {
  const coordinator = vaultWriteCoordinatorFor(vaultPath)
  for (const copy of [...copied].reverse()) {
    if (copy.previousBytes) {
      await coordinator.writeVaultFile(vaultPath, copy.path, new Uint8Array(copy.previousBytes)).catch((error) => logRuntimeError('note_asset.rollback_failed', error))
    } else {
      await coordinator.deleteVaultFile(vaultPath, copy.path).catch((error) => logRuntimeError('note_asset.rollback_failed', error))
    }
  }
}

/** Notes looked at for a pasted image's source (asset names carry a random id, so one matches). */
const adoptionCandidateLimit = 5

/**
 * A bare image source of `noteId` that its folder does not have (image markdown pasted from
 * another note): finds the note whose body references the same file through the read model
 * and copies the image (and its full image or thumbnail) into `noteId`'s folder. True once the
 * file is there. Without an answer from the read model nothing is copied.
 */
export async function adoptNoteImageFromOtherNote(input: {
  vaultPath: string
  noteId: string
  source: string
  readModel: ReadModelReader | null | undefined
}): Promise<boolean> {
  const { vaultPath, noteId, source, readModel } = input
  if (!readModel || !source || source.includes('/') || /^(?:https?:|data:|file:|blob:)/iu.test(source)) return false
  let candidates: string[]
  try {
    candidates = await readModel.query('objectIdsWithColumnContaining', { kind: 'note', column: 'body', text: source, excludeIds: [noteId], limit: adoptionCandidateLimit })
  } catch (error) {
    logRuntimeError('index.note_asset_adoption_failed', error)
    return false
  }
  const companions = noteBodyAssetFilenames(AssetManager.imageMarkdown(source))
  const present = await Promise.all(candidates.map(async (candidate) => (
    await noteAssetFileExists(noteAssetPath(vaultPath, candidate, source)) === true ? candidate : null
  )))
  const sourceNote = present.find((candidate) => candidate !== null)
  if (!sourceNote) return false
  await copyNoteAssets(vaultPath, companions.map((filename) => ({ fromNoteId: sourceNote, toNoteId: noteId, filename })))
  return true
}
