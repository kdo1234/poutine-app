import { createNote } from './markdown'
import type { NoteListFilters } from './objectListConfig'
import { tagsPatch } from './taskNoteTags'
import type { ObjectKind, NoteRecord } from './types'

/** Fields a new note takes from the list or related section it was typed into ("Add note…"). */
export type InlineNoteScope = {
  projectId?: string
  taskId?: string
  transcriptId?: string
  people?: string[]
  /** Tags from `#tag` chips and a list filtered to a tag (lower case). */
  tags?: string[]
}

/** The scope of a related note section, by its parent object. */
function inlineNoteScopeFromParent(kind: ObjectKind | undefined, id: string | undefined): InlineNoteScope {
  if (!kind || !id) return {}
  if (kind === 'project') return { projectId: id }
  if (kind === 'person') return { people: [id] }
  if (kind === 'task') return { taskId: id }
  if (kind === 'transcript') return { transcriptId: id }
  return {}
}

/** Add-note scope for a related section, or nothing when the section is not notes. */
export function inlineNoteAddScope(sectionKind: ObjectKind, parentKind: ObjectKind | undefined, parentId: string | undefined): InlineNoteScope | undefined {
  if (sectionKind !== 'note') return undefined
  return inlineNoteScopeFromParent(parentKind, parentId)
}

/** The scope of the Notes list: what its filters name, so the new note shows in it. */
function inlineNoteScopeFromFilters(filters: Partial<Pick<NoteListFilters, 'projectId' | 'taskId' | 'personId' | 'transcriptId' | 'tag'>>): InlineNoteScope {
  return {
    ...(filters.projectId ? { projectId: filters.projectId } : {}),
    ...(filters.taskId ? { taskId: filters.taskId } : {}),
    ...(filters.transcriptId ? { transcriptId: filters.transcriptId } : {}),
    ...(filters.personId ? { people: [filters.personId] } : {}),
    ...(filters.tag ? { tags: [filters.tag] } : {}),
  }
}

/** The main list's "Add note…" scope: the Notes list's, from its filters; no row for any other kind. */
export function inlineNoteListAddScope(kind: ObjectKind | null | undefined, filtersByKind: { note: Partial<Pick<NoteListFilters, 'projectId' | 'taskId' | 'personId' | 'transcriptId' | 'tag'>> }): InlineNoteScope | undefined {
  if (kind !== 'note') return undefined
  return inlineNoteScopeFromFilters(filtersByKind.note)
}

/** A note ready to save from an add row, or null when the text is blank. */
export function inlineNoteRecord(body: string, scope: InlineNoteScope): NoteRecord | null {
  const text = body.trim()
  if (!text) return null
  const note = createNote('', text)
  return {
    ...note,
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.taskId ? { taskId: scope.taskId } : {}),
    ...(scope.transcriptId ? { transcriptId: scope.transcriptId } : {}),
    people: [...new Set(scope.people ?? [])],
    ...tagsPatch(scope.tags),
  }
}

/** How the add row's note was typed: what the save must not read, and whether to open it after. */
export type InlineNoteCreateOptions = {
  ignoredTokens?: readonly string[]
  /** ⌘↩: open the new note. */
  open?: boolean
  /** People and projects the popup's "Create …" rows named, saved before the note. */
  created?: readonly { trigger: '@' | '^'; id: string; name: string }[]
}

export type InlineNoteCreate = (body: string, scope: InlineNoteScope, options?: InlineNoteCreateOptions) => void | Promise<void>
