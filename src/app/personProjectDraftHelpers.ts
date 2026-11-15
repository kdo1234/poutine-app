import { personNameFromParts } from './appHelpers'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import type { PersonDraftNameFields } from './orchestrators/personOrchestrators'
import type { PersonRecord, ProjectRecord } from '../domain/types'

export interface PersonProjectDraftHelpersDeps {
  /** Loaded people and projects: only an open panel's own object is looked up here, by id. */
  personById: ReadonlyMap<string, PersonRecord>
  projectById: ReadonlyMap<string, ProjectRecord>
  /** A project's label over the whole vault (read model); the id when it is not indexed. */
  projectReferenceLabel: (id: string) => string
  draftField: <T>(key: string, field: string, fallback: T) => T
  personReferenceLabel: (value: string) => string
}

export interface PersonProjectDraftHelpers {
  panelPersonName: (panel: { personId: string }) => string
  panelProjectName: (panel: { projectId: string }) => string
  /** The person panel's First/Last drafts (keyed by id); undefined when a field is not drafted. */
  personDraftNameFields: (personId: string) => PersonDraftNameFields
  personPanelId: (person: string) => string
  /** Draft display name of the project panel for `projectId` (drafts are keyed by id: APP-2). */
  projectDraftDisplayName: (projectId: string) => string
}

export function makePersonProjectDraftHelpers(deps: PersonProjectDraftHelpersDeps): PersonProjectDraftHelpers {
  const { personById, projectById, draftField, personReferenceLabel, projectReferenceLabel } = deps

  function panelPersonName(panel: { personId: string }) {
    if (!panel.personId) return ''
    const label = personReferenceLabel(panel.personId)
    return !label || label === panel.personId || label === missingObjectLabel
      ? personNameFromParts(draftField(panel.personId, 'firstName', ''), draftField(panel.personId, 'lastName', ''))
      : label
  }

  function panelProjectName(panel: { projectId: string }) {
    if (!panel.projectId) return ''
    const label = projectReferenceLabel(panel.projectId)
    return !label || label === panel.projectId || label === missingObjectLabel ? '' : label
  }

  /** The First/Last drafts of the person panel for `personId` (drafts are keyed by id): a
   *  field that is not drafted stays undefined so the save keeps the record's own (KIND-3). */
  function personDraftNameFields(personId: string): PersonDraftNameFields {
    const key = personId
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
    const firstName = text(draftField<unknown>(key, 'firstName', undefined))
    const lastName = text(draftField<unknown>(key, 'lastName', undefined))
    return { ...(firstName !== undefined ? { firstName } : {}), ...(lastName !== undefined ? { lastName } : {}) }
  }

  function personPanelId(personId: string) {
    // A person not saved yet has no id to show: ids are minted on save.
    return personId && personById.has(personId) ? personId : ''
  }

  function projectDraftDisplayName(projectId: string) {
    const existingProject = projectId ? projectById.get(projectId) : undefined
    return draftField(projectId, 'name', existingProject?.name ?? '')
  }

  return {
    panelPersonName, panelProjectName,
    personDraftNameFields, personPanelId,
    projectDraftDisplayName,
  }
}
