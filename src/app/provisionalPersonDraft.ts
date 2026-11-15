import { createShortId } from '../domain/ids'
import type { ObjectKind } from '../domain/types'
import type { WorkspaceOpenMode, WorkspacePanel } from './types'

export type ProvisionalPersonDraftDeps = {
  sessionVaultId: string
  setObjectSaveErrors: (updater: (current: Record<string, string>) => Record<string, string>) => void
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  clearSelectedObjectId: (kind: ObjectKind) => void
  openObjectPanel: (panel: Extract<WorkspacePanel, { type: 'person' }>, mode?: WorkspaceOpenMode) => void
}

/**
 * Opens a "New person" panel under its own provisional id (APP-2), like a new project: its
 * drafts are keyed by that id, so a second New person never resets the first one's
 * unsaved draft. The id is opaque (never derived from a name) and the save keeps it,
 * create-only. Returns the provisional id.
 */
export function openProvisionalPersonDraft(deps: ProvisionalPersonDraftDeps, mode?: WorkspaceOpenMode, firstName = ''): string {
  const personId = createShortId('person')
  const key = personId
  deps.setObjectSaveErrors((current) => ({ ...current, [key]: '' }))
  deps.patchDrafts(key, { firstName, lastName: '', favorite: false })
  deps.clearSelectedObjectId('person')
  deps.openObjectPanel({ id: `person:${personId}`, vaultId: deps.sessionVaultId, type: 'person', personId }, mode)
  return personId
}
