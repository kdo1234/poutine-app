import type { IndexExtras } from './kindIndexExtras'
import { recursiveCteDepthCap } from './recursiveCte'
import { sameVaultSql, vaultScopeSql, type ReadModelDb } from './vaultScope'

// Team read model (Phase 8). The per-kind join tables are derived from the
// team schema (config.ts): team_members / team_leads (teamId, personId) and
// team_subteams (teamId, subteamId); tasks get task_assigneeTeams (taskId,
// teamId). This module adds the transitive view the queries use:
//
//  team_member_closure (vault_id, teamId, personId): every person in a team or
//  in any active sub-team, at any depth, within the team's vault. A team's
//  people are its members plus its leads. Archived teams contribute nobody and
//  are not walked. UNION (not UNION ALL) visits each (root, team) pair once, so
//  a cycle that arrived by sync still terminates. Person ids resolve through
//  survivors' `mergedIds` (person_merged_ids), so a reference created offline
//  before a People merge still counts as the survivor.
//
// Same answers as src/domain/teams.ts (shared/contracts/teams/).

export const teamMemberClosureView = 'team_member_closure'

export function teamIndexSchemaSql(): string[] {
  return [
    // IF NOT EXISTS: the schema installs once per database (a changed view is a schema
    // version bump, which rebuilds the index from scratch, STORE-7), never as DDL per write.
    `CREATE VIEW IF NOT EXISTS "${teamMemberClosureView}" AS WITH RECURSIVE "team_reach"("vault_id", "rootId", "teamId", "depth") AS (`
      + 'SELECT "vault_id", "id", "id", 0 FROM "team" WHERE coalesce("archived", 0) = 0 '
      + 'UNION SELECT r."vault_id", r."rootId", s."subteamId", r."depth" + 1 FROM "team_reach" r JOIN "team_subteams" s ON s."vault_id" = r."vault_id" AND s."teamId" = r."teamId" JOIN "team" st ON st."vault_id" = r."vault_id" AND st."id" = s."subteamId" AND coalesce(st."archived", 0) = 0'
      + ` WHERE r."depth" < ${recursiveCteDepthCap}`
      + '), "team_people"("vault_id", "teamId", "personId") AS (SELECT "vault_id", "teamId", "personId" FROM "team_members" UNION SELECT "vault_id", "teamId", "personId" FROM "team_leads") '
      + 'SELECT DISTINCT r."vault_id" AS "vault_id", r."rootId" AS "teamId", coalesce((SELECT MIN(m."personId") FROM "person_merged_ids" m WHERE m."vault_id" = p."vault_id" AND m."mergedId" = p."personId"), p."personId") AS "personId" '
      + 'FROM "team_reach" r JOIN "team_people" p ON p."vault_id" = r."vault_id" AND p."teamId" = r."teamId";',
  ]
}

/** SQL: the person id `?` after resolving a merged-away id of the vault of `vaultAlias` to its survivor. */
function resolvedPersonSql(vaultAlias: string) {
  return `coalesce((SELECT MIN(m."personId") FROM "person_merged_ids" m WHERE ${sameVaultSql('m', vaultAlias)} AND m."mergedId" = ?), ?)`
}

/** SQL predicate: the task aliased `taskAlias` is owned by a team whose
 *  transitive members include the person bound twice as `?, ?`. */
export function taskOwnedByTeamOfPersonSql(taskAlias: string) {
  return `EXISTS (SELECT 1 FROM "task_assigneeTeams" tt JOIN "${teamMemberClosureView}" tc ON ${sameVaultSql('tc', 'tt')} AND tc."teamId" = tt."teamId" WHERE ${sameVaultSql('tt', taskAlias)} AND tt."taskId" = ${taskAlias}."id" AND tc."personId" = ${resolvedPersonSql(taskAlias)})`
}

/** SQL predicate: the task aliased `taskAlias` names the person bound twice
 *  as `?, ?` as an assignee, directly or through a merged-away id. */
export function taskAssignedToPersonSql(taskAlias: string) {
  return `EXISTS (SELECT 1 FROM "task_assignees" ta_person WHERE ${sameVaultSql('ta_person', taskAlias)} AND ta_person."taskId" = ${taskAlias}."id" AND coalesce((SELECT MIN(m."personId") FROM "person_merged_ids" m WHERE ${sameVaultSql('m', 'ta_person')} AND m."mergedId" = ta_person."personId"), ta_person."personId") = ${resolvedPersonSql(taskAlias)})`
}

/** SQL predicate: the task has no person and no team assigned. */
export function taskUnassignedSql(taskAlias: string) {
  return `(NOT EXISTS (SELECT 1 FROM "task_assignees" ta_none WHERE ${sameVaultSql('ta_none', taskAlias)} AND ta_none."taskId" = ${taskAlias}."id") AND NOT EXISTS (SELECT 1 FROM "task_assigneeTeams" tt_none WHERE ${sameVaultSql('tt_none', taskAlias)} AND tt_none."taskId" = ${taskAlias}."id"))`
}

/** People in `teamId` or any active sub-team, sorted. */
export function queryTeamMemberIds({ conn, scope }: ReadModelDb, teamId: string): string[] {
  const vaults = vaultScopeSql(scope)
  return conn.all(`SELECT DISTINCT "personId" FROM "${teamMemberClosureView}" WHERE ${vaults.sql} AND "teamId" = ? ORDER BY "personId"`, [...vaults.params, teamId])
    .map((row) => String(row.personId))
}

/** Teams `personId` belongs to directly or through a sub-team, sorted. */
export function queryTeamIdsForPerson({ conn, scope }: ReadModelDb, personId: string): string[] {
  if (!personId) return []
  const vaults = vaultScopeSql(scope, 'tc')
  return conn.all(`SELECT DISTINCT tc."teamId" FROM "${teamMemberClosureView}" tc WHERE ${vaults.sql} AND tc."personId" = ${resolvedPersonSql('tc')} ORDER BY tc."teamId"`, [...vaults.params, personId, personId])
    .map((row) => String(row.teamId))
}

export type TeamSubteamEdge = { teamId: string; subteamId: string }

/** Every indexed team → sub-team edge (archived teams included: a cycle
 *  through an archived team is still a cycle). Teams are few, so the
 *  sub-team picker loads the whole graph for cycle checks. */
export function queryTeamSubteamEdges({ conn, scope }: ReadModelDb): TeamSubteamEdge[] {
  const vaults = vaultScopeSql(scope)
  return conn.all(`SELECT "teamId", "subteamId" FROM "team_subteams" WHERE ${vaults.sql} ORDER BY "teamId", "subteamId"`, vaults.params)
    .map((row) => ({ teamId: String(row.teamId), subteamId: String(row.subteamId) }))
}

/** Team's side tables. */
export const teamIndexExtras = { schemaSql: teamIndexSchemaSql } satisfies IndexExtras
