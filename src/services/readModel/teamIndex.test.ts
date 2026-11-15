import { describe, expect, it } from 'vitest'
import contract from '../../../shared/contracts/teams/team-membership.json' with { type: 'json' }
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE, TASK_ASSIGNEE_NONE_FILTER_VALUE } from '../../domain/taskListFilters'
import { subteamLookup, teamSubteamCycleError } from '../../domain/teams'
import type { TeamRecord, WorkspaceObject } from '../../domain/types'
import { personRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { queryGlobalSearchRowsFromDb, queryListFilterOptions, queryListRows } from './index'
import { queryTeamIdsForPerson, queryTeamMemberIds, queryTeamSubteamEdges } from './teamIndex'
import { nodeTestIndex, sqlRows, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'

// SQLite half of shared/contracts/teams/team-membership.json (the pure TS
// half is src/domain/teams.test.ts).
async function contractIndex() {
  const index = nodeTestIndex()
  const objects: WorkspaceObject[] = [
    ...contract.people.map((person) => personRecordFixture({ id: person.id, firstName: person.id, mergedIds: person.mergedIds })),
    ...contract.teams.map((team) => createBlankObjectRecord('team', { ...team } as Partial<TeamRecord>)),
    ...contract.tasks.map((task) => taskRecordFixture({ ...task, name: task.id })),
  ]
  index.indexWorkspace([], [], objects, '/vault')
  return { db: testReadModelDb(index) }
}

function taskIds(db: TestReadModelDb, filters: Record<string, string>) {
  return queryListRows(db, { kind: 'task', filters: { ...filters, archive: 'withArchived' }, page: { limit: 50, offset: 0 } }).rows.map((row) => row.id).sort()
}

describe('team read model (shared/contracts/teams)', () => {
  it('derives member, lead, sub-team and task-team join tables', async () => {
    const { db } = await contractIndex()
    const tables = sqlRows(db, 'SELECT name FROM sqlite_master WHERE type = \'table\' AND name IN (\'team_members\', \'team_leads\', \'team_subteams\', \'task_assigneeTeams\') ORDER BY name').map((row) => row.name)
    expect(tables).toEqual(['task_assigneeTeams', 'team_leads', 'team_members', 'team_subteams'])
    expect(sqlRows(db, 'SELECT "teamId", "subteamId" FROM "team_subteams" WHERE "teamId" = \'team_eng\' ORDER BY "subteamId"')).toEqual([{ teamId: 'team_eng', subteamId: 'team_ios' }, { teamId: 'team_eng', subteamId: 'team_web' }])
  })

  it.each(Object.entries(contract.transitiveMembers))('transitive members of %s', async (teamId, expected) => {
    const { db } = await contractIndex()
    expect(queryTeamMemberIds(db, teamId)).toEqual(expected)
  })

  it.each(Object.entries(contract.teamsForPerson))('teams of %s', async (personId, expected) => {
    const { db } = await contractIndex()
    expect(queryTeamIdsForPerson(db, personId)).toEqual(expected)
  })

  it('answers sub-team cycle checks from the indexed edges', async () => {
    const { db } = await contractIndex()
    const edges = queryTeamSubteamEdges(db)
    const graph = [...new Set(edges.map((edge) => edge.teamId))].map((id) => ({ id, subteams: edges.filter((edge) => edge.teamId === id).map((edge) => edge.subteamId) }))
    for (const entry of contract.subteamEdits) {
      expect(Boolean(teamSubteamCycleError(entry.teamId, entry.subteams, subteamLookup(graph))), entry.name).toBe(entry.rejected)
    }
  })

  it.each(Object.entries(contract.myTasks))('"my tasks" and "my teams" for %s', async (personId, expected) => {
    const { db } = await contractIndex()
    expect({
      mine: taskIds(db, { assigneeId: personId, currentUserId: personId }),
      myTeams: taskIds(db, { assigneeId: TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE, currentUserId: personId }),
    }).toEqual(expected)
  })

  it('filters by a team and never counts a team-owned task as unassigned', async () => {
    const { db } = await contractIndex()
    expect(taskIds(db, { assigneeId: 'team_eng' })).toEqual(['task_b'])
    expect(taskIds(db, { assigneeId: TASK_ASSIGNEE_NONE_FILTER_VALUE })).toEqual(['task_d'])
    expect(taskIds(db, { mode: 'waiting' })).toEqual(['task_d'])
  })

  it('offers owning teams after people in the task assignee filter options', async () => {
    const { db } = await contractIndex()
    expect(queryListFilterOptions(db, { kind: 'task' }).options.assigneeIds).toEqual(['person_dee', 'person_eve', 'person_old_cy', 'team_eng', 'team_gone', 'team_ios'])
  })

  it('finds teams by name in global search and lists them by name', async () => {
    const { db } = await contractIndex()
    expect(queryGlobalSearchRowsFromDb(db, 'engineering').map((row) => [row.kind, row.id])).toContainEqual(['team', 'team_eng'])
    expect(queryListRows(db, { kind: 'team', filters: { archive: 'active' }, sort: [{ field: 'name', direction: 'asc' }], page: { limit: 2, offset: 0 } }).rows.map((row) => row.title)).toEqual(['Design', 'Engineering'])
  })
})
