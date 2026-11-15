import type { KnownReference } from '../domain/referenceResolution'
import type { PersonRecord } from '../domain/types'

export type ReferenceChoice =
  | { status: 'resolved'; id: string }
  | { status: 'ambiguous'; ids: readonly string[] }
  | { status: 'none' }

export type ReferenceChoosingOptions = {
  /**
   * 'exact' (default): an id, or the objects whose title is exactly the text. 'unique' (a
   * slash command's typed word): the exact match, else the one object the kind's bounded
   * read-model search finds for the text (two or more is ambiguous). 'closest' (dictation):
   * the exact match, else the closest title of the kind's recent objects.
   */
  mode?: 'exact' | 'unique' | 'closest'
  /** For people: the current user ("me") and loaded people (fresher than the index). */
  currentUserId?: string
  personRecords?: readonly PersonRecord[]
  /** Objects the chooser knows that the vault may not hold yet (the Inbox project): they answer an exact title first. */
  known?: readonly KnownReference[]
}
