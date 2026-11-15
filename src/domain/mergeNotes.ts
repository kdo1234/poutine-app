import type { NoteRecord, WorkspaceObject } from './types'
import { combinedRecord } from './kindRecordPolicies'
import {
  mergeIdArrays,
  mergeObjects,
  mergedIdsForSurvivor,
  recordsWithSurvivorFirst,
  sortedById,
} from './mergeHelpers'
import { rewriteObjectLinksInMarkdown } from './objectReferenceLinks'
import { extractMarkdownAssetFilenames, type NoteAssetMove } from './noteAssetFilenames'

export { extractMarkdownAssetFilenames }

type NoteMergeProvenance = {
  mergedAt: string
  survivorId: string
  mergedNoteIds: string[]
}

export type MergeNotesInput = {
  notes: NoteRecord[]
  allObjects: WorkspaceObject[]
  now: string
  /** Chosen survivor. The smallest id when this is absent or not in the set. */
  chosenId?: string
}

export type MergeNotesResult = {
  survivor: NoteRecord
  deletedNoteIds: string[]
  idRedirects: Record<string, string>
  updatedReferencingObjects: WorkspaceObject[]
  assetMoves: NoteAssetMove[]
  provenance: NoteMergeProvenance
}

export function mergeNotes({ notes, allObjects, now, chosenId }: MergeNotesInput): MergeNotesResult {
  const merged = mergeObjects('note', notes, allObjects, now, {
    chosenId,
    compose: ({ survivorBase, ordered, deletedIds, idRedirects }) => {
      const mergedIds = mergedIdsForSurvivor(notes, survivorBase.id, deletedIds)
      const survivor: NoteRecord = {
        ...combinedRecord('note', survivorBase, ordered),
        body: rewriteObjectLinksInMarkdown(mergeNoteBodies(ordered, survivorBase.id), (id) => idRedirects[id]),
        pinned: notes.some((note) => note.pinned),
        // People merge in id order, not survivor-first, as they always did.
        people: mergeIdArrays(sortedById(notes).map((note) => note.people)),
      }
      if (mergedIds.length > 0) survivor.mergedIds = mergedIds
      else delete survivor.mergedIds
      return survivor
    },
  })

  return {
    survivor: merged.survivor,
    deletedNoteIds: merged.deletedIds,
    idRedirects: merged.idRedirects,
    updatedReferencingObjects: merged.updatedReferencingObjects,
    assetMoves: extractAssetMoves(notes, merged.survivor.id),
    provenance: {
      mergedAt: now,
      survivorId: merged.survivor.id,
      mergedNoteIds: merged.deletedIds,
    },
  }
}

/** Survivor body first, then the other non-empty bodies in id order.
 *  Joined by a blank line, `---`, and a blank line. All empty is empty.
 *  Text already in a body, including an old provenance block, stays. */
export function mergeNoteBodies(notes: readonly NoteRecord[], survivorId: string): string {
  const bodies = recordsWithSurvivorFirst(notes, survivorId)
    .map((note) => note.body.trim())
    .filter((body) => body.length > 0)
  if (bodies.length === 0) return ''
  return bodies.join('\n\n---\n\n')
}

function extractAssetMoves(notes: readonly NoteRecord[], survivorId: string): NoteAssetMove[] {
  const moves: NoteAssetMove[] = []
  for (const note of sortedById(notes)) {
    if (note.id === survivorId) continue
    for (const filename of extractMarkdownAssetFilenames(note.body)) {
      moves.push({ fromNoteId: note.id, toNoteId: survivorId, filename })
    }
  }
  return moves
}

export function rewriteMarkdownNoteLinks(body: string, idRedirects: Record<string, string>): string {
  return rewriteObjectLinksInMarkdown(body, (id) => idRedirects[id])
}
