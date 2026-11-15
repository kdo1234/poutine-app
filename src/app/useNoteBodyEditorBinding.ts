import { useInsertionEffect, useCallback, useRef, useState } from 'react'
import { markdownContentHash } from '../domain/markdownRevision'
import { createSeenNoteBodies, noteBodyEditorRevision, type SeenNoteBodies } from './noteBodyExternalRevision'

type RevisionState = { revision: number; hash: string; markdown: string }

/** A body handed to the editor over whatever it holds (field undo, Discard Changes). */
type Replacement = {
  token: number
  markdown: string
  /** Discard: the panel's base body when the reload resolved. The replacement is the editor's
   *  value until the panel's base moves off it (the reloaded record arrived) or a draft appears. */
  whileBaseIs?: string
}

export type NoteBodyEditorBinding = {
  /** The value, revision and hash MarkdownBodyEditor gets. */
  value: string
  revision: number
  hash: string
  /** Changes when the body was replaced outside the editor: the editor then shows `value` as is. */
  explicitReloadToken: string | undefined
  /** The body editor committed `markdown` at its own revision. */
  editorCommitted: (markdown: string, revision: number, hash: string) => void
  /** Another writer of the body draft (the lazy fallback textarea, the checkbox mirror): handed to the editor as newer. */
  bodyChanged: (markdown: string) => void
  /**
   * The body draft was replaced outside the editor (field undo, Discard Changes):
   * the editor shows `markdown` even over text it holds, and never re-emits its own.
   * `whileBaseIs`: the panel's base body is still the pre-reload record; `markdown` (the file)
   * wins until it moves.
   */
  replaceEditorBody: (markdown: string, options?: { whileBaseIs?: string }) => void
}

/**
 * The note panel's side of MarkdownBodyEditor's revision protocol (APP-2: every state is keyed
 * by note id, so a panel instance reused for another note never hands one note's revision
 * or body to the other). The editor applies a parent value only when it is newer than its own
 * (noteBodyExternalRevision.ts decides when a base body is genuinely new); a body replaced
 * outside the editor (undo, discard) is handed over with an explicit reload token.
 */
export function useNoteBodyEditorBinding(input: {
  noteId: string
  /** The note's record body (the file, or the read model's copy while the file loads). */
  baseBody: string
  /** The body draft, when there is one. */
  draftBody: string | undefined
  /** Keystrokes the editor has not committed yet (pendingLocalEdits.ts). */
  pendingLocalEdit: boolean
}): NoteBodyEditorBinding {
  const { noteId, baseBody, draftBody, pendingLocalEdit } = input
  const [revisionByNote, setRevisionByNote] = useState(() => new Map<string, RevisionState>())
  const [replacementByNote, setReplacementByNote] = useState(() => new Map<string, Replacement>())
  const seenRef = useRef(new Map<string, SeenNoteBodies>())
  const seenFor = (id: string) => {
    let seen = seenRef.current.get(id)
    if (!seen) {
      seen = createSeenNoteBodies()
      seenRef.current.set(id, seen)
    }
    return seen
  }
  const replacement = replacementByNote.get(noteId)
  const replacementHoldsBase = Boolean(replacement?.whileBaseIs !== undefined && draftBody === undefined && baseBody === replacement.whileBaseIs)
  const effectiveBase = replacementHoldsBase && replacement ? replacement.markdown : baseBody
  const value = draftBody ?? effectiveBase
  const state = revisionByNote.get(noteId)
  const revision = noteBodyEditorRevision({
    baseBody: effectiveBase,
    bodyDraft: value,
    hasBodyDraft: draftBody !== undefined || pendingLocalEdit,
    state,
    seen: seenFor(noteId),
  })
  const hash = state?.markdown === value ? state.hash : markdownContentHash(value)
  const revisionRef = useRef(revision)
  useInsertionEffect(() => { revisionRef.current = revision })

  const setRevision = useCallback((id: string, next: (previous: RevisionState | undefined) => RevisionState) => {
    setRevisionByNote((current) => {
      const nextRevisions = new Map(current)
      nextRevisions.set(id, next(current.get(id)))
      return nextRevisions
    })
  }, [])

  const editorCommitted = useCallback((markdown: string, editorRevision: number, editorHash: string) => {
    setRevision(noteId, () => ({ revision: editorRevision, hash: editorHash, markdown }))
  }, [noteId, setRevision])

  const bodyChanged = useCallback((markdown: string) => {
    const fallbackRevision = revisionRef.current
    setRevision(noteId, (previous) => ({ revision: (previous?.revision ?? fallbackRevision) + 1, hash: markdownContentHash(markdown), markdown }))
  }, [noteId, setRevision])

  const replaceEditorBody = useCallback((markdown: string, options: { whileBaseIs?: string } = {}) => {
    const fallbackRevision = revisionRef.current
    // The editor shows this body now (the revision state's body counts as seen, so the same
    // body read back later is no news).
    setRevision(noteId, (previous) => ({ revision: (previous?.revision ?? fallbackRevision) + 1, hash: markdownContentHash(markdown), markdown }))
    setReplacementByNote((current) => {
      const next = new Map(current)
      next.set(noteId, { token: (current.get(noteId)?.token ?? 0) + 1, markdown, ...(options.whileBaseIs !== undefined ? { whileBaseIs: options.whileBaseIs } : {}) })
      return next
    })
  }, [noteId, setRevision])

  return {
    value,
    revision,
    hash,
    explicitReloadToken: replacement ? `${noteId}:${replacement.token}` : undefined,
    editorCommitted,
    bodyChanged,
    replaceEditorBody,
  }
}
