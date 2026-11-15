import { teamSubteamCycleError, type TeamGraphNode } from './teams'
import type { TeamRecord } from './types'
import { pushToMapList } from './mapList'

type DraftField = <T>(objectKey: string, field: string, fallback: T) => T

/** One team → sub-team edge of the read model's whole graph (`teamSubteamEdges`). */
export type TeamGraphEdge = { readonly teamId: string; readonly subteamId: string }

/** Shown while the read model's team graph is not there to check a sub-team edit against. */
export const teamGraphUnknownMessage = 'Checking sub-teams… (the team list is not available yet).'

/**
 * Save-time field errors for a team draft: a sub-team edit that would make the team contain
 * itself is rejected. The graph is the read model's whole edge list (`edges`, every team in
 * the vault, loaded or not: READ-1), overlaid with the loaded team records (`records`, which
 * may hold a save newer than the index) and this team's own draft. Without the edge list
 * only the loaded records can be checked: a sub-team edit then waits for it (`edges: null`,
 * READ-2), and callers with no read model pass `undefined` (the loaded records alone).
 */
export function teamRecordFieldErrors(
  record: { id: string },
  records: ReadonlyArray<TeamGraphNode & { name?: string }>,
  draftField: DraftField,
  edges?: readonly TeamGraphEdge[] | null,
): Record<string, string> {
  const current = records.find((item) => item.id === record.id) as TeamRecord | undefined
  const saved = (record as Partial<TeamRecord>).subteams ?? current?.subteams ?? []
  const subteams = draftField<string[]>(record.id, 'subteams', saved)
  const draftSubteams = Array.isArray(subteams) ? subteams : []
  if (edges === null && draftSubteams.some((id) => !saved.includes(id))) return { subteams: teamGraphUnknownMessage }
  const byId = new Map(records.map((item) => [item.id, item]))
  const indexed = new Map<string, string[]>()
  for (const edge of edges ?? []) pushToMapList(indexed, edge.teamId, edge.subteamId)
  const error = teamSubteamCycleError(
    record.id,
    draftSubteams,
    (id) => (id === record.id ? draftSubteams : byId.get(id)?.subteams ?? indexed.get(id)) ?? [],
    (id) => byId.get(id)?.name || id,
  )
  return error ? { subteams: error } : {}
}
