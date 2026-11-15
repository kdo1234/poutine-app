import { resolvedObjectReference, type ResolvedObjectReference } from '../domain/objectReferences'
import { isTeamId, teamSubteamCycleError } from '../domain/teams'
import type { TeamSubteamEdge } from '../services/readModel/teamIndex'
import type { ReadModelView } from '../services/readModel/client/types'
import { queryReadModelListRows, READ_MODEL_REFERENCE_LIST_LIMIT } from './readModelListRows'
import { indexedReferenceLabel, objectReferenceResolutionFor, type ObjectReferenceResolutionSource } from './objectReferenceResolution'
import { referenceSearchesFor } from './referenceOptionSearch'
import { pushToMapList } from '../domain/mapList'

// Team pickers and labels, read from the SQLite read model (never a scan of
// loaded vault objects). Used by the team panel (sub-teams), the task panel
// (owning teams) and the task assignee filter.

export type TeamReferenceRow = { id: string; title: string }

/**
 * Active teams, for pickers. A typed search is the generic reference search
 * for the `team` kind (the same one every reference picker uses); with no
 * search, the active teams by name (bounded).
 */
export function queryTeamReferenceRows(readModel: ReadModelView | null | undefined, search = ''): TeamReferenceRow[] {
  if (search.trim()) {
    return referenceSearchesFor(readModel).forKind('team')(search, READ_MODEL_REFERENCE_LIST_LIMIT).map((reference) => ({ id: reference.id, title: reference.title }))
  }
  return queryReadModelListRows(readModel, {
    kind: 'team',
    search,
    filters: { archive: 'active' },
    sort: [{ field: 'name', direction: 'asc' }],
    limit: READ_MODEL_REFERENCE_LIST_LIMIT,
  }).rows.map((row) => ({ id: row.id, title: row.title }))
}

/** A team's name, or '' when it is not indexed (the whole-vault reference resolution, READ-1). */
export function teamReferenceLabel(readModel: ObjectReferenceResolutionSource, id: string): string {
  if (!isTeamId(id)) return ''
  return indexedReferenceLabel(objectReferenceResolutionFor(readModel).forKind('team'), id)
}

export function teamReferencesFromRows(rows: readonly TeamReferenceRow[]): ResolvedObjectReference[] {
  return rows.map((row) => resolvedObjectReference('team', row.id, row.title))
}

/** Selected team ids as references (missing teams keep their id as title). */
export function selectedTeamReferences(ids: readonly string[], label: (id: string) => string): ResolvedObjectReference[] {
  return ids.map((id) => {
    const title = label(id)
    return resolvedObjectReference('team', id, title || id, Boolean(title))
  })
}

/** Teams that may become sub-teams of `teamId` given its drafted sub-teams:
 *  never itself, an already chosen one, or one that contains it (a cycle).
 *  `edges` is the read model's full team → sub-team list. */
export function subteamPickerCandidates(
  teamId: string,
  draftSubteams: readonly string[],
  rows: readonly TeamReferenceRow[],
  edges: readonly TeamSubteamEdge[],
): TeamReferenceRow[] {
  const children = new Map<string, string[]>()
  for (const edge of edges) pushToMapList(children, edge.teamId, edge.subteamId)
  children.set(teamId, [...draftSubteams])
  const subteamsOf = (id: string) => children.get(id) ?? []
  const chosen = new Set(draftSubteams)
  return rows.filter((row) => row.id !== teamId && !chosen.has(row.id) && !teamSubteamCycleError(teamId, [...draftSubteams, row.id], subteamsOf))
}

/** Task assignee filter option label: people by name, teams as "Team: …". */
export function assigneeFilterOptionLabel(id: string, personLabel: (id: string) => string, teamLabel: (id: string) => string): string {
  if (!isTeamId(id)) return personLabel(id)
  return `Team: ${teamLabel(id) || id}`
}

