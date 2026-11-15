import { appErrorDetailEntry } from '../services/vaultFileErrorMessage'
import { objectRelativePath } from '../domain/objectStorage'
import type { NoteRecord } from '../domain/types'
import type { LazyWorkspaceObjectState } from './useLazyWorkspaceObject'

/**
 * Where a note panel's note comes from, and whether it may be edited (READ-2, READ-3):
 * - `file`: read from its file — editable;
 * - `new`: created in this window (it has a draft here), or its file confirms there is no
 *   such note — an editable blank note;
 * - `loading`: the file has not answered yet — not editable, never a blank "New Note";
 * - `unavailable`: the file can't be read (or a persisted note's file is gone) — not editable;
 * - `removed`: the panel showed the note from its file and that file is gone now (a sync or
 *   another app deleted it, or renamed it away): not editable and never saved back silently;
 *   the panel offers Restore (FR6, FR7).
 *
 * "Not in the persisted-id set" is unknown, not absent: that set is empty when the boot could
 * not read it and lags a note another window or a sync just wrote, so such a note is loaded
 * from its file like a persisted one. `loadFile`: whether the panel reads the file.
 */
export type NotePanelSource =
  | { status: 'file' | 'new' | 'loading'; loadFile: boolean }
  | { status: 'unavailable' | 'removed'; loadFile: boolean; error: string }

type NotePanelSourceInput = {
  /** In the window's persisted-id set. */
  persisted: boolean
  /** This window holds a draft of the note (it created it: New note, Clone). */
  createdHere: boolean
  /** This panel showed the note read from its file. */
  shownFromFile?: boolean
}

/** The removed note's notice: its heading and its two choices (the message is `noteRemovedElsewhereMessage`). */
export const noteRemovedNotice = { heading: 'Note removed outside Poutine', restore: 'Restore note', close: 'Close note' }

export const noteRemovedElsewhereMessage = 'This note was deleted or moved outside Poutine (by a sync or another app). Nothing here is saved over it. Restore it to keep it, or close it.'

/** The panel reads the note's file (useLazyWorkspaceObject's `enabled`). */
export function notePanelLoadsFile({ persisted, createdHere, shownFromFile = false }: NotePanelSourceInput) {
  return persisted || shownFromFile || !createdHere
}

export function notePanelSource(input: NotePanelSourceInput & { lazy: LazyWorkspaceObjectState<NoteRecord> }): NotePanelSource {
  const { persisted, shownFromFile = false, lazy } = input
  const loadFile = notePanelLoadsFile(input)
  if (!loadFile) return { status: 'new', loadFile }
  switch (lazy.status) {
    case 'loaded':
      return { status: 'file', loadFile }
    case 'missing':
      if (shownFromFile) return { status: 'removed', loadFile, error: noteRemovedElsewhereMessage }
      return persisted ? { status: 'unavailable', loadFile, error: lazy.error } : { status: 'new', loadFile }
    case 'error':
      return { status: 'unavailable', loadFile, error: lazy.error }
    default:
      return { status: 'loading', loadFile }
  }
}

/** The panel may edit and save the note. */
export function notePanelEditable(source: NotePanelSource) {
  return source.status === 'file' || source.status === 'new'
}

/** An error the note's editor reports, filed under the note's own file (NF1), never its asset folder. */
export function noteEditorError(noteId: string, message: string) {
  return appErrorDetailEntry(objectRelativePath('note', noteId), message)
}
