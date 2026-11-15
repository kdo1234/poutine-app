import { useCallback, useMemo, useState } from 'react'
import { useWorkspace } from '../../app/contexts/WorkspaceContextHooks'
import { useReadModelView } from '../../app/readModel/hooks'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { useLazyWorkspaceObject } from '../../app/useLazyWorkspaceObject'
import { queryReadModelListRows } from '../../app/readModelListRows'
import type { NoteRecord } from '../../domain/types'
import { CONFUSION_NOTE_ID, isConfusionFlagged, parseConfusionFlags, toggleConfusionFlag, type ConfusionFlag } from '../domain/confusionNote.ts'

export interface ConfusionFlags {
  flags: ConfusionFlag[]
  /** False until the note has been looked up, so a toggle never overwrites a note it hasn't read. */
  ready: boolean
  isFlagged: (flag: ConfusionFlag) => boolean
  /** Adds or removes the flag; resolves false if the note couldn't be saved. */
  toggle: (flag: ConfusionFlag) => Promise<boolean>
  /** The note's id once it exists, for "Open the note". */
  noteId: string | null
}

/** "This confused me" (PLAN.md §17 item 2): the flags in the "Learn: confusing passages" note. */
export function useConfusionFlags(): ConfusionFlags {
  const { objectRepository } = useWorkspace()
  const readModel = useReadModelView()
  const { learnSaveConfusionNote } = useRecordActions()
  // The vault index says whether the note exists; it's read only if it does. A note that exists but
  // couldn't be read is never saved over, so the learner's own comments in it are safe. Unknown (the
  // answer is loading, or the read model can't answer) is null: not ready, so nothing is saved.
  const indexed = useMemo(() => {
    const result = queryReadModelListRows(readModel, { kind: 'note', filters: { id: CONFUSION_NOTE_ID }, limit: 1 })
    return result.loading || result.error ? null : result.rows.length > 0
  }, [readModel])
  const loaded = useLazyWorkspaceObject<NoteRecord>(objectRepository, 'note', CONFUSION_NOTE_ID, { enabled: indexed === true })
  // The note as last saved from here; the lazy load only reads it once.
  const [saved, setSaved] = useState<NoteRecord | null>(null)
  const note = saved ?? (loaded.status === 'loaded' ? loaded.object : null)
  const ready = saved !== null || indexed === false || loaded.status === 'loaded'
  const flags = useMemo(() => parseConfusionFlags(note?.body ?? ''), [note])

  const isFlagged = useCallback((flag: ConfusionFlag) => isConfusionFlagged(flags, flag), [flags])
  const toggle = useCallback(
    async (flag: ConfusionFlag): Promise<boolean> => {
      if (!ready) return false
      // Re-read first: you may have written comments in the note since it was loaded here.
      let base = note
      if (indexed || saved) {
        const fresh = await objectRepository.getObjectResult('note', CONFUSION_NOTE_ID)
        if (fresh.status === 'loaded') base = fresh.object as NoteRecord
        else if (indexed) return false
      }
      const result = await learnSaveConfusionNote(base, toggleConfusionFlag(base?.body ?? '', flag))
      if (result) setSaved(result)
      return result !== null
    },
    [ready, note, indexed, saved, objectRepository, learnSaveConfusionNote],
  )

  return { flags, ready, isFlagged, toggle, noteId: note?.id ?? null }
}
