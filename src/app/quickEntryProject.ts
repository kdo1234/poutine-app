import { inboxProjectId, inboxProjectName } from '../domain/inboxProject'
import type { ProjectRecord } from '../domain/types'
import type { ObjectReferenceSearch } from './objectLinkSearch'
import { inboxKnownReference, knownReferencesFrom, objectReferenceResolutionFor, type ObjectReferenceResolutionSource } from './objectReferenceResolution'
import { referenceSearchesFor, type ReferenceSearchSource } from './referenceOptionSearch'

/**
 * The quick-entry project picker's search: the read model's project search over the whole
 * vault (READ-1), led by the Inbox project, which the vault may not hold yet.
 */
export function quickEntryProjectSearch(index: ReferenceSearchSource): ObjectReferenceSearch {
  const projects = referenceSearchesFor(index).forKind('project')
  const search: ObjectReferenceSearch = (query, limit) => {
    const results = projects(query, limit).filter((result) => result.id !== inboxProjectId)
    const term = query.trim().toLowerCase()
    if (term && !inboxProjectName.toLowerCase().includes(term)) return results
    return [{ kind: 'project' as const, id: inboxProjectId, title: inboxProjectName, exists: true }, ...results].slice(0, limit)
  }
  search.unavailable = projects.unavailable
  return search
}

/** The label of the project a quick-entry project field holds (its id, KIND-3): whole vault, the Inbox known first. */
export function quickEntryProjectLabel(view: ObjectReferenceResolutionSource, id: string, projectRecords: readonly ProjectRecord[] = []) {
  return objectReferenceResolutionFor(view)
    .forKind('project', [inboxKnownReference, ...knownReferencesFrom(projectRecords, (project) => project.name)])
    .labelFor(id)
}
