import { contentRevision } from '../domain/contentRevision'
import { trimTrailingWhitespace } from '../domain/trailingTrim'

/**
 * Lets an open note editor pick up a body that changed on disk (external editor,
 * sync, Rebuild Index, a merged save) — MarkdownBodyEditor only applies a
 * parent value whose revision is newer than its own, and otherwise re-emits its
 * (stale) content as an edit.
 *
 * A panel base body is handed over as `lastEmittedRevision + 1` only when it is
 * genuinely new: the note has no body draft, it differs (ignoring the trailing
 * whitespace saves trim) from what the editor last emitted, and it was never
 * observed before. Bases observed while a draft existed or while matching the
 * editor are remembered, so a briefly stale base (a save cleared the draft
 * before the panel reloaded the saved copy) can never be pushed over the user's
 * typing.
 */
export type NoteBodyRevisionState = { revision: number; markdown: string }

const maxSeenBodies = 50

export type SeenNoteBodies = Set<string>

export function createSeenNoteBodies(): SeenNoteBodies {
  return new Set<string>()
}

function normalizedNoteBody(text: string) {
  return trimTrailingWhitespace(text.replace(/\r\n/gu, '\n'))
}

function remember(seen: SeenNoteBodies, key: string) {
  seen.delete(key)
  seen.add(key)
  while (seen.size > maxSeenBodies) {
    const oldest = seen.values().next().value
    if (oldest === undefined) break
    seen.delete(oldest)
  }
}

export function noteBodyEditorRevision(input: {
  baseBody: string
  bodyDraft: string
  hasBodyDraft: boolean
  state: NoteBodyRevisionState | undefined
  seen: SeenNoteBodies
}): number {
  const { baseBody, bodyDraft, hasBodyDraft, state, seen } = input
  const baseKey = contentRevision(normalizedNoteBody(baseBody))
  // Everything the editor itself emitted is "seen": the app's own saves read back
  // later (even after the user typed on) must never be pushed over the editor.
  if (state) remember(seen, contentRevision(normalizedNoteBody(state.markdown)))
  const differsFromEditor = state
    ? normalizedNoteBody(baseBody) !== normalizedNoteBody(state.markdown)
    // The editor has not emitted yet: it still shows the first base it was given.
    : seen.size > 0
  if (!hasBodyDraft && !seen.has(baseKey) && differsFromEditor) {
    return (state?.revision ?? 0) + 1
  }
  remember(seen, baseKey)
  return state?.markdown === bodyDraft ? state.revision : 0
}
