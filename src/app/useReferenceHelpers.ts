import { useCallback, useMemo } from 'react'
import { isPoutineId } from '../domain/ids'
import { listProjectReferenceLabelResolver } from './listReferenceResolvers'
import type { ObjectReferenceResolutionSource } from './objectReferenceResolution'
import { makePersonDirectory, personReferenceLabelFor } from './personDirectory'
import type { PersonRecord, ProjectRecord } from '../domain/types'
import type { PersonSummary } from '../domain/kindTypes.generated'

export interface UseReferenceHelpersDeps {
  personRecords: PersonRecord[]
  projectRecords: ProjectRecord[]
  currentUserId: string
  personSummaryForId?: (id: string) => PersonSummary | null
  listPersonSummaries?: (query: string) => PersonSummary[]
  /** The vault read model: people are resolved from its person/email index, project labels over the whole vault. */
  readModelView?: ObjectReferenceResolutionSource
}

export interface ReferenceHelpers {
  projectNameFor: (value: string | undefined) => string
  /** The live id of a person id: itself, or the survivor of a merged-away id ('' for a non-id). */
  personCurrentId: (id: string) => string
  personReferenceLabel: (value: string) => string
  previewPersonRefs: (ids: readonly string[], limit?: number) => Array<{ id: string; label: string }>
  previewPersonNames: (ids: readonly string[], limit?: number) => string[]
  /** The shared READ-5 message while the person lookups behind labels can't be answered, else ''. */
  personLookupUnavailableMessage: () => string
}

export function useReferenceHelpers(deps: UseReferenceHelpersDeps): ReferenceHelpers {
  const { personRecords, projectRecords, currentUserId, personSummaryForId, listPersonSummaries, readModelView } = deps

  // Project labels over the whole vault (READ-1): loaded projects answer first.
  const projectLabels = useMemo(() => listProjectReferenceLabelResolver(readModelView, projectRecords), [projectRecords, readModelView])
  const projectNameFor = useCallback((value: string | undefined) => projectLabels(value ?? ''), [projectLabels])

  // Id → person (labels, merged-id redirects). A name is never looked up here (KIND-3):
  // text → person happens only at a choosing moment (src/app/referenceChoosing.ts).
  const directory = useMemo(
    () => makePersonDirectory({ personRecords, readModel: readModelView, personSummaryForId, listPersonSummaries }),
    [listPersonSummaries, personRecords, personSummaryForId, readModelView],
  )

  const personReferenceLabel = useCallback((value: string) => {
    const person = directory.byId(value) ?? directory.byId(directory.redirect(value) ?? '')
    if (!person) return value
    return personReferenceLabelFor(person, directory.sharesNameWithAnother(person.id))
  }, [directory])

  const personCurrentId = useCallback((id: string) => {
    const trimmed = id.trim()
    if (!isPoutineId(trimmed, 'person')) return ''
    // An existing id is kept (the index may lag a sync); a merged-away id follows its survivor.
    return directory.byId(trimmed) ? trimmed : directory.redirect(trimmed) ?? trimmed
  }, [directory])

  const previewPersonRefs = useCallback((ids: readonly string[], limit = 3) => {
    const seen = new Set<string>()
    return ids
      .filter((id) => id && id !== currentUserId && !seen.has(id) && seen.add(id))
      .slice(0, limit)
      .map((id) => ({ id, label: personReferenceLabel(id) || id }))
  }, [personReferenceLabel, currentUserId])

  const previewPersonNames = useCallback(
    (ids: readonly string[], limit = 3) => previewPersonRefs(ids, limit).map((person) => person.label),
    [previewPersonRefs],
  )

  const personLookupUnavailableMessage = useCallback(() => directory.unavailableMessage(), [directory])

  return {
    projectNameFor,
    personCurrentId,
    personReferenceLabel,
    previewPersonRefs,
    previewPersonNames,
    personLookupUnavailableMessage,
  }
}
