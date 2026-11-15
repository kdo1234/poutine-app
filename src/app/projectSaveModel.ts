import type { ProjectRecord } from '../domain/types'
import type { ProjectNameAvailability } from '../domain/projectNameAvailability'
import { parentAssignmentBlocked, type ObjectReferenceResolution } from '../domain/referenceResolution'
import { dropEditedInvalidFields, editableFields, objectSchemas } from '../domain/objectSchemas'
import { referenceDraftValueId } from '../domain/referenceDraft'
import { unknownScalarText } from '../domain/unknownText'
import { recordWithDefaults } from '../domain/newRecord'

export type ProjectSaveInput = {
  existingProject?: ProjectRecord
  /** The panel's project id: a new project saves under the id its panel was opened with, for life (L10N-1). */
  projectId: string
  currentName: string
  nextName: string
  draftKey: string
  now: string
}

export type ProjectDraftResolverDeps = {
  draftField: (key: string, field: string, fallback: unknown) => unknown
  hasDraftField?: (key: string, field: string) => boolean
  /** Whole-vault parent cycle checks. */
  references: ObjectReferenceResolution
  projectParticipantIdsFor: (projectKey: string, record?: ProjectRecord) => string[]
  /** Whole-vault duplicate-name check (src/app/projectNameReadModel.ts). */
  projectNameAvailability: ProjectNameAvailability
}

export type ProjectSaveModel = {
  existingProject?: ProjectRecord
  previousId?: string
  nextProject: ProjectRecord
  idChanged: boolean
  nameChanged: boolean
  duplicate: boolean
  /** The name could not be checked (no read model): not valid, never assumed free. */
  nameUnchecked: boolean
  parentInvalid: boolean
  parentIsSelf: boolean
  parentIsDescendant: boolean
  valid: boolean
  errorByField: Record<string, string>
}

export function buildProjectSaveModel(input: ProjectSaveInput, deps: ProjectDraftResolverDeps): ProjectSaveModel {
  const nextProject = applyProjectDraftToRecord(input, deps)
  const nameStatus = deps.projectNameAvailability(nextProject.name, { selfId: input.existingProject?.id, selfName: input.currentName })
  const duplicate = nameStatus === 'taken'
  const nameUnchecked = nameStatus === 'unknown'
  const parentIsSelf = Boolean(nextProject.parentProjectId && nextProject.parentProjectId === nextProject.id)
  // A parent the project already had (same id) is not re-checked: an untouched
  // reference saves as it was, even while the read model can't answer (STORE-4).
  const parentUnchanged = Boolean(input.existingProject
    && input.existingProject.id === nextProject.id
    && nextProject.parentProjectId === input.existingProject.parentProjectId)
  const parentCheck = nextProject.parentProjectId && nextProject.id && !parentIsSelf && !parentUnchanged
    ? deps.references.parentCheck('project', nextProject.id, nextProject.parentProjectId)
    : 'ok'
  // A parent that can't be checked (no read model) is refused like a cycle.
  const parentIsDescendant = parentAssignmentBlocked(parentCheck)
  const parentInvalid = parentIsSelf || parentIsDescendant
  return {
    existingProject: input.existingProject,
    previousId: input.existingProject?.id,
    nextProject,
    idChanged: Boolean(input.existingProject && input.existingProject.id !== nextProject.id),
    nameChanged: input.existingProject?.name !== nextProject.name,
    duplicate,
    nameUnchecked,
    parentInvalid,
    parentIsSelf,
    parentIsDescendant,
    valid: Boolean(nextProject.id && nextProject.name) && !duplicate && !nameUnchecked && !parentInvalid,
    errorByField: {},
  }
}

export function applyProjectDraftToRecord(input: ProjectSaveInput, deps: ProjectDraftResolverDeps): ProjectRecord {
  const name = input.nextName.trim()
  const id = input.existingProject?.id ?? input.projectId
  const base = input.existingProject ?? defaultProjectRecord({ id, name, now: input.now })
  const draftValue = (field: string, fallback: unknown) => {
    const primary = readProjectDraftField(deps, input.draftKey, field)
    return primary.hasValue ? primary.value : fallback
  }
  // Owner and parent drafts hold ids (KIND-3): unpicked text saves nothing (the editor state refuses it).
  const ownerId = referenceDraftValueId(draftValue('ownerId', base.ownerId ?? ''), 'person')
  const parentProjectId = referenceDraftValueId(draftValue('parentProjectId', base.parentProjectId ?? ''), 'project')

  const edited = editableFields(objectSchemas.project).map((field) => field.key).filter((field) => readProjectDraftField(deps, input.draftKey, field).hasValue)
  return dropEditedInvalidFields({
    ...base,
    id,
    name,
    description: unknownScalarText(draftValue('description', base.description)),
    favorite: draftValue('favorite', base.favorite ?? false) === true,
    ownerId: ownerId || undefined,
    members: deps.projectParticipantIdsFor(input.draftKey, base),
    parentProjectId: parentProjectId || undefined,
    updatedAt: input.now,
  }, edited)
}

function readProjectDraftField(deps: ProjectDraftResolverDeps, key: string, field: string) {
  if (deps.hasDraftField && !deps.hasDraftField(key, field)) return { hasValue: false as const, value: undefined }
  const missing = Symbol('missing project draft field')
  const value = deps.draftField(key, field, missing)
  if (value === missing) return { hasValue: false as const, value: undefined }
  return { hasValue: true as const, value }
}

function defaultProjectRecord(input: { id: string; name: string; now: string }): ProjectRecord {
  return recordWithDefaults('project', {
    id: input.id,
    name: input.name,
    description: '',
    favorite: false,
    members: [],
    createdAt: input.now,
    updatedAt: input.now,
    pinned: false,
    archived: false,
  })
}
