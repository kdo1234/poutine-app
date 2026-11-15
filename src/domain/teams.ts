import type { TaskRecord, TeamRecord } from './types'
import { compareCodePoints } from './compareCodePoints'

// Teams (Phase 8): a named group of people with leads and
// nested sub-teams. Grouping only — a team never grants vault access.
// Shared cases: shared/contracts/teams/team-membership.json (the Swift half
// is PoutineSyncCore TeamMembership.swift; the SQLite read model answers the
// same questions in src/services/readModel/teamIndex.ts).

export type TeamGraphNode = Pick<TeamRecord, 'id'> & Partial<Pick<TeamRecord, 'members' | 'leads' | 'subteams' | 'archived'>>

export type TeamGraphEdge = { readonly teamId: string; readonly subteamId: string }

/**
 * How a team save reads the sub-team graph query. Undefined when the caller has
 * no read model (loaded teams only). Null while the read has not arrived, so a
 * new sub-team waits. The edge list once the read has succeeded.
 */
export function teamGraphEdgesFromRead(
  state: { readonly status: string; readonly data?: readonly TeamGraphEdge[] | null } | undefined,
): readonly TeamGraphEdge[] | null | undefined {
  if (!state) return undefined
  return state.status === 'success' ? state.data ?? [] : null
}

/** Survivor id for a merged-away person id (from survivors' `mergedIds`). */
export type PersonRedirects = Readonly<Record<string, string>>

const teamIdPattern = /^team_[a-z0-9]+$/

export function isTeamId(value: unknown): value is string {
  return typeof value === 'string' && teamIdPattern.test(value)
}

/** A team's own people: members plus leads (a lead belongs to the team). */
function teamPeopleIds(team: TeamGraphNode): string[] {
  return [...new Set([...(team.members ?? []), ...(team.leads ?? [])])]
}

function resolvePerson(id: string, redirects: PersonRedirects) {
  return redirects[id] ?? id
}

function teamsById(teams: Iterable<TeamGraphNode>) {
  const map = new Map<string, TeamGraphNode>()
  for (const team of teams) map.set(team.id, team)
  return map
}

/** Active teams reachable from `teamId` through sub-teams, including itself.
 *  Archived teams are neither counted nor walked; a synced cycle stops at
 *  the first repeat. */
function reachableActiveTeams(teamId: string, byId: ReadonlyMap<string, TeamGraphNode>): TeamGraphNode[] {
  const seen = new Set<string>()
  const out: TeamGraphNode[] = []
  const stack = [teamId]
  while (stack.length) {
    const id = stack.pop() as string
    if (seen.has(id)) continue
    seen.add(id)
    const team = byId.get(id)
    if (!team || team.archived) continue
    out.push(team)
    for (const child of team.subteams ?? []) stack.push(child)
  }
  return out
}

/** Every person in `teamId` or any active sub-team (transitively), with
 *  merged-away ids replaced by their survivors. Sorted, unique. */
export function transitiveTeamMemberIds(teamId: string, teams: Iterable<TeamGraphNode>, redirects: PersonRedirects = {}): string[] {
  const byId = teamsById(teams)
  const people = new Set<string>()
  for (const team of reachableActiveTeams(teamId, byId)) {
    for (const personId of teamPeopleIds(team)) people.add(resolvePerson(personId, redirects))
  }
  return [...people].sort(compareCodePoints)
}

/** Teams `personId` belongs to directly or through a sub-team. Sorted. */
export function teamIdsForPerson(personId: string, teams: Iterable<TeamGraphNode>, redirects: PersonRedirects = {}): string[] {
  const list = [...teams]
  const target = resolvePerson(personId, redirects)
  return list
    .filter((team) => transitiveTeamMemberIds(team.id, list, redirects).includes(target))
    .map((team) => team.id)
    .sort(compareCodePoints)
}

/** Teams `teamId` contains through sub-teams (any depth, archived or not —
 *  a cycle is a cycle), excluding itself unless a cycle leads back. */
function teamDescendantIds(teamId: string, subteamsOf: (id: string) => readonly string[]): Set<string> {
  const found = new Set<string>()
  const stack = [...subteamsOf(teamId)]
  while (stack.length) {
    const id = stack.pop() as string
    if (found.has(id)) continue
    found.add(id)
    stack.push(...subteamsOf(id))
  }
  return found
}

/** Why setting `teamId`'s sub-teams to `subteams` would make a team contain
 *  itself, or '' when the edit is allowed. */
export function teamSubteamCycleError(
  teamId: string,
  subteams: readonly string[],
  subteamsOf: (id: string) => readonly string[],
  teamName: (id: string) => string = (id) => id,
): string {
  if (subteams.includes(teamId)) return 'A team cannot be its own sub-team.'
  for (const subteamId of subteams) {
    if (teamDescendantIds(subteamId, subteamsOf).has(teamId)) {
      return `${teamName(subteamId)} already contains this team, so it cannot be a sub-team.`
    }
  }
  return ''
}

/** `subteamsOf` over an in-memory team list. */
export function subteamLookup(teams: Iterable<TeamGraphNode>): (id: string) => readonly string[] {
  const byId = teamsById(teams)
  return (id) => byId.get(id)?.subteams ?? []
}

export type TeamTaskAssignment = Pick<TaskRecord, 'id' | 'assignees'> & Partial<Pick<TaskRecord, 'assigneeTeams'>>

/** A task is in a person's "mine" list when they are an assignee, a
 *  transitive member of an assigned team, or nobody (no person, no team) is
 *  assigned. "My teams" keeps only the team-assigned ones. */
export function taskAssignmentForPerson(
  task: TeamTaskAssignment,
  personId: string,
  teams: Iterable<TeamGraphNode>,
  redirects: PersonRedirects = {},
): { mine: boolean; myTeams: boolean } {
  const target = resolvePerson(personId, redirects)
  const people = task.assignees.map((id) => resolvePerson(id, redirects))
  const assignedTeams = task.assigneeTeams ?? []
  const myTeamIds = new Set(teamIdsForPerson(target, teams, redirects))
  const myTeams = assignedTeams.some((teamId) => myTeamIds.has(teamId))
  const unassigned = people.length === 0 && assignedTeams.length === 0
  return { mine: people.includes(target) || myTeams || unassigned, myTeams }
}

/** Claim: the person joins the assignees; the owning team stays. */
export function claimTeamTask<T extends Pick<TaskRecord, 'assignees'>>(task: T, personId: string): T {
  if (!personId || task.assignees.includes(personId)) return task
  return { ...task, assignees: [...task.assignees, personId] }
}
