import { vaultPathForObject } from '../domain/objectSchemas'
import { readVaultFile } from '../services/vaultFileRead'
import { deleteVaultFileNow } from '../services/vaultFileJobs'
import { vaultWriteCoordinatorFor } from '../services/vaultWriteCoordinatorRegistry'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * Image files a note's editing session created in the note's own folder (`note/assets/<id>/`):
 * an image pasted or dropped into it (MarkdownBodyEditorModel.saveCompressedNoteImage) and the
 * files copied into it (a clone's images, an image adopted from another note: noteAssetCopy.ts).
 * A draft that is never saved and is then discarded (its panel closed) leaves them behind with
 * no note referencing them; `discardDraftCreatedFiles` deletes exactly these files — never one the
 * session found there — and only once the note's own file is known to be absent (a note that
 * was saved owns its images; an unreadable answer keeps them, READ-2). Every check and delete is
 * a write-coordinator job (STORE-9), ordered after any save of the note asked for before.
 */
/** `objectPath`: the owning object's file (vault-relative): its presence means the draft was saved. */
type DraftAssets = { root: string; objectPath: string; paths: Set<string> }

/** By object id (ids are unique across kinds): a panel's discard needs no kind branch (KIND-2). */
const createdByNote = new Map<string, DraftAssets>()

function trimRoot(root: string) {
  return trimTrailingSlashes(root)
}

/** `paths` (absolute vault paths) were created by this session in `noteId`'s folder. */
export function recordNoteDraftAssetFiles(root: string, noteId: string, paths: readonly string[]) {
  if (!noteId || paths.length === 0) return
  const entry = createdByNote.get(noteId) ?? { root: trimRoot(root), objectPath: vaultPathForObject('note', noteId), paths: new Set<string>() }
  if (entry.root !== trimRoot(root)) return
  for (const path of paths) if (path) entry.paths.add(path)
  createdByNote.set(noteId, entry)
}

export function noteDraftAssetFiles(noteId: string): string[] {
  return [...(createdByNote.get(noteId)?.paths ?? [])]
}

/** The object (of any kind) was saved: it owns the files its session created. */
export function forgetDraftCreatedFiles(objectId: string) {
  createdByNote.delete(objectId)
}

export type NoteDraftAssetDiscard =
  | { status: 'none' }
  | { status: 'deleted'; paths: string[] }
  /** The note's file exists (it was saved) or could not be read: its images stay. */
  | { status: 'kept'; reason: 'saved' | 'unknown' }

/**
 * The unsaved draft of `noteId` was discarded: deletes the image files this session created for
 * it, when the note's file is absent on disk. Fail-closed: a present or unreadable note file
 * keeps every file. A delete that fails leaves the rest in place and rejects.
 */
export async function discardDraftCreatedFiles(objectId: string): Promise<NoteDraftAssetDiscard> {
  const entry = createdByNote.get(objectId)
  if (!entry || entry.paths.size === 0) {
    createdByNote.delete(objectId)
    return { status: 'none' }
  }
  createdByNote.delete(objectId)
  const { root, objectPath } = entry
  const paths = [...entry.paths]
  return vaultWriteCoordinatorFor(root).runJob(root, async (): Promise<NoteDraftAssetDiscard> => {
    const note = await readVaultFile(joinVaultPath(root, objectPath))
    if (note.status === 'present') return { status: 'kept', reason: 'saved' }
    if (note.status === 'unreadable') return { status: 'kept', reason: 'unknown' }
    for (const path of paths) await deleteVaultFileNow(path)
    return { status: 'deleted', paths }
  })
}

