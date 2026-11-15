import { formatLocalDate } from './dateDisplay'
import { kindFromObjectReferenceId } from './objectReferenceLinks'
import { isObjectKind } from './objectKindConfig'
import { objectListSectionForKind, type ObjectListSection } from './objectListConfig'
import { objectReferenceTitle, systemObjectTitle } from './objectTitles'
import type { ObjectKind, WorkspaceObject } from './types'

export type ObjectReferenceKind = ObjectKind | 'chat' | 'day'

export type ResolvedObjectReference = {
  kind: ObjectReferenceKind
  id: string
  title: string
  subtitle?: string
  exists: boolean
  path?: string
}

/** Loaded records by list section (`people`, `projects`, `tasks`, …): any kind's records resolve its references. */
type ObjectReferenceRecords = Partial<Record<ObjectListSection, readonly WorkspaceObject[]>>

export type ObjectReferenceResolverInput = ObjectReferenceRecords & {
  chats?: ReadonlyArray<{ id?: string; remoteId?: string; title?: string; path?: string; projectId?: string }>
}

export function resolvedObjectReference(
  kind: ObjectReferenceKind,
  id: string,
  title: string,
  exists = true,
  extra: Omit<Partial<ResolvedObjectReference>, 'kind' | 'id' | 'title' | 'exists'> = {},
): ResolvedObjectReference {
  return { kind, id, title, exists, ...extra }
}

export function normalizeObjectReferenceId(id: string) {
  if (id.startsWith('day:')) return `date:${id.slice('day:'.length)}`
  return id
}

/** The link codec's kind, or null when the id is not an object, chat or day (never a task guess). */
export function objectReferenceKindFromId(id: string): ObjectReferenceKind | null {
  return kindFromObjectReferenceId(normalizeObjectReferenceId(id))
}

/** A loaded record of `kind` by id, from the input's list-section records. */
function loadedRecord(kind: ObjectKind, id: string, input: ObjectReferenceResolverInput) {
  const section = objectListSectionForKind(kind)
  return section ? input[section]?.find((record) => record.id === id) : undefined
}

export function resolveObjectReference(
  reference: { kind?: ObjectReferenceKind; id: string },
  input: ObjectReferenceResolverInput = {},
): ResolvedObjectReference {
  const normalizedId = normalizeObjectReferenceId(reference.id)
  const kind = reference.kind ?? objectReferenceKindFromId(normalizedId)
  if (!kind) return resolvedObjectReference('task', normalizedId, 'Not found', false)

  if (kind === 'day') {
    const date = normalizedId.startsWith('date:') ? normalizedId.slice('date:'.length) : normalizedId
    return resolvedObjectReference(kind, date, formatLocalDate(date, 'compactWeekdayDate') || date, Boolean(date))
  }

  if (kind === 'chat') {
    const chat = input.chats?.find((item) => item.remoteId === normalizedId || item.id === normalizedId)
    const subtitle = chat?.projectId ? resolveObjectReference({ kind: 'project', id: chat.projectId }, input).title : ''
    return resolvedObjectReference(kind, normalizedId, chat?.title?.trim() || normalizedId, Boolean(chat), {
      subtitle: subtitle || undefined,
      path: chat?.path,
    })
  }

  if (!isObjectKind(kind)) return resolvedObjectReference(kind, normalizedId, normalizedId, false)
  const record = loadedRecord(kind, normalizedId, input)
  if (record) return resolvedObjectReference(kind, normalizedId, objectReferenceTitle(kind, record))
  // An object outside the loaded records keeps its kind (the opener routes by kind) and is labelled by its id
  // (callers label it from the read model); a reference is its id, never a name (KIND-3).
  const label = systemObjectTitle(normalizedId)
  return resolvedObjectReference(kind, normalizedId, label || normalizedId, Boolean(label))
}
