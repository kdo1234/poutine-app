import type { ProjectRecord } from './types'
import { nowDate } from './dateKeys'

export const inboxProjectId = 'project_inbox'
export const inboxProjectName = 'Inbox'

export function isInboxProjectId(value: string | undefined | null) {
  return value === inboxProjectId
}

export type LockableObjectFlag = 'pinned' | 'archived'

/**
 * The one owner of system-object flag locks (KIND-2, UI-2): the Inbox project
 * stays pinned and can never be archived. Pin/archive actions, swipe actions
 * and context menus all ask this instead of restating it.
 */
export function objectFlagChangeLockReason(target: { id: string }, field: LockableObjectFlag, nextValue: boolean): string {
  if (!isInboxProjectId(target.id)) return ''
  if (field === 'archived' && nextValue) return 'Inbox cannot be archived.'
  if (field === 'pinned' && !nextValue) return 'Inbox stays pinned.'
  return ''
}

/** True when the flag can't be toggled at all for the object (the Inbox's pin and archive). */
export function objectFlagToggleLocked(target: { id: string }, field: LockableObjectFlag): boolean {
  return Boolean(objectFlagChangeLockReason(target, field, field === 'archived') || objectFlagChangeLockReason(target, field, false))
}

export function canReparentProject(project: Pick<ProjectRecord, 'id'> & Partial<Pick<ProjectRecord, 'system'>> | undefined | null) {
  return Boolean(project && !project.system && !isInboxProjectId(project.id))
}

function fieldChanges(fields: Record<string, unknown>, key: string, current: unknown): boolean {
  if (!Object.prototype.hasOwnProperty.call(fields, key)) return false
  return (fields[key] ?? null) !== (current ?? null)
}

/**
 * Refusal for a chat or sandbox write that would rename, move, or delete a
 * system project, or archive or unpin Inbox. Empty when the write may continue.
 * A description-only update stays allowed. Flag locks are the Inbox sentences
 * `objectFlagChangeLockReason` already owns.
 */
export function systemProjectWriteError(
  /** @notObjectKind system-project locks apply to one already-loaded record */ kind: string | null,
  object: { id: string; system?: boolean; name?: string; parentProjectId?: string | null },
  change: { fields?: Record<string, unknown>; deleting?: boolean },
): string {
  if (kind !== 'project') return ''
  const locked = object.system === true || isInboxProjectId(object.id)
  if (!locked) return ''
  if (change.deleting) {
    return isInboxProjectId(object.id) ? 'Cannot delete: Inbox is a system project.' : 'Cannot delete: this is a system project.'
  }
  const fields = change.fields ?? {}
  if (fieldChanges(fields, 'name', object.name)) {
    return isInboxProjectId(object.id) ? `${inboxProjectName} is a system project and cannot be renamed.` : 'A system project cannot be renamed.'
  }
  if (fieldChanges(fields, 'parentProjectId', object.parentProjectId)) {
    return 'A system project cannot be moved under another project.'
  }
  if (typeof fields.archived === 'boolean') {
    const reason = objectFlagChangeLockReason(object, 'archived', fields.archived)
    if (reason) return reason
  }
  if (typeof fields.pinned === 'boolean') {
    const reason = objectFlagChangeLockReason(object, 'pinned', fields.pinned)
    if (reason) return reason
  }
  return ''
}

export function inboxProjectRecord(now = nowDate().toISOString(), ownerId?: string): ProjectRecord {
  return {
    id: inboxProjectId,
    name: inboxProjectName,
    description: '',
    favorite: false,
    ownerId: ownerId || undefined,
    members: [],
    parentProjectId: undefined,
    createdAt: now,
    updatedAt: now,
    pinned: true,
    archived: false,
    system: true,
  }
}
