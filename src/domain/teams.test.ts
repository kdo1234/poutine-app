import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/teams/team-membership.json' with { type: 'json' }
import { mergePeople } from './mergePeople'
import { teamEditorState } from './objectEditorState'
import { teamRecordFieldErrors } from './teamValidation'
import { createBlankObjectRecord } from './objectCreation'
import { objectSchemas } from './objectSchemas'
import { serializeWorkspaceObject } from './objectYaml'
import { rewriteReferences } from './mergeHelpers'
import type { PersonRecord, TeamRecord } from './types'
import { claimTeamTask, subteamLookup, taskAssignmentForPerson, teamGraphEdgesFromRead, teamIdsForPerson, teamSubteamCycleError, transitiveTeamMemberIds, type TeamGraphNode, type TeamTaskAssignment } from './teams'

const teams = contract.teams as TeamGraphNode[]
const redirects = Object.fromEntries(contract.people.flatMap((person) => person.mergedIds.map((mergedId) => [mergedId, person.id])))
const tasks = contract.tasks as TeamTaskAssignment[]

describe('teamGraphEdgesFromRead', () => {
  const edge = { teamId: 'team_platform', subteamId: 'team_infra' }

  it('waits while the graph has not arrived, and uses loaded teams when there is no read', () => {
    expect(teamGraphEdgesFromRead(undefined)).toBeUndefined()
    expect(teamGraphEdgesFromRead({ status: 'loading' })).toBeNull()
    expect(teamGraphEdgesFromRead({ status: 'error' })).toBeNull()
    expect(teamGraphEdgesFromRead({ status: 'success', data: null })).toEqual([])
    expect(teamGraphEdgesFromRead({ status: 'success', data: [edge] })).toEqual([edge])
  })
})

describe('team kind', () => {
  it('is a first-class object kind with members, leads and sub-teams', () => {
    const schema = objectSchemas.team
    expect(schema.vaultDirectory).toBe('team')
    const fields = Object.fromEntries(schema.fields.map((field) => [field.key, field]))
    expect(fields.name).toMatchObject({ type: 'string' })
    expect(fields.members).toMatchObject({ type: 'id[]', references: 'person' })
    expect(fields.leads).toMatchObject({ type: 'id[]', references: 'person' })
    expect(fields.subteams).toMatchObject({ type: 'id[]', references: 'team' })
    expect(fields.description).toMatchObject({ type: 'text' })
  })

  it('refuses to save a team with no name (a team opens as a draft until it has one)', () => {
    const blank = createBlankObjectRecord('team')
    expect(() => serializeWorkspaceObject('team', blank, { preserveUnknownFrom: null })).toThrow('Missing required field: team.name')
    expect(serializeWorkspaceObject('team', { ...blank, name: 'Core' }, { preserveUnknownFrom: null })).toContain('poutine.team.v1')
  })

  it('lets a task be assigned to teams next to people', () => {
    expect(objectSchemas.task.fields.find((field) => field.key === 'assigneeTeams')).toMatchObject({ type: 'id[]', references: 'team', idPrefix: 'team' })
  })
})

// TS half of shared/contracts/teams/team-membership.json (SQLite:
// readModel/teamIndex.test.ts).
describe('team membership contract (shared/contracts/teams)', () => {
  it.each(Object.entries(contract.transitiveMembers))('transitive members of %s', (teamId, expected) => {
    expect(transitiveTeamMemberIds(teamId, teams, redirects)).toEqual(expected)
  })

  it.each(Object.entries(contract.teamsForPerson))('teams of %s', (personId, expected) => {
    expect(teamIdsForPerson(personId, teams, redirects)).toEqual(expected)
  })

  it.each(contract.subteamEdits.map((entry) => [entry.name, entry] as const))('sub-team edit: %s', (_name, entry) => {
    const error = teamSubteamCycleError(entry.teamId, entry.subteams, subteamLookup(teams))
    expect(Boolean(error)).toBe(entry.rejected)
  })

  it.each(Object.entries(contract.myTasks))('my tasks for %s', (personId, expected) => {
    const mine = tasks.filter((task) => taskAssignmentForPerson(task, personId, teams, redirects).mine).map((task) => task.id)
    const myTeams = tasks.filter((task) => taskAssignmentForPerson(task, personId, teams, redirects).myTeams).map((task) => task.id)
    expect({ mine, myTeams }).toEqual(expected)
  })

  it.each(contract.claims.map((entry) => [`${entry.personId} claims ${entry.taskId}`, entry] as const))('%s', (_name, entry) => {
    const task = tasks.find((item) => item.id === entry.taskId) as TeamTaskAssignment
    const claimed = claimTeamTask(task, entry.personId)
    expect({ assignees: claimed.assignees, assigneeTeams: claimed.assigneeTeams }).toEqual({ assignees: entry.assignees, assigneeTeams: entry.assigneeTeams })
    expect(claimTeamTask(claimed, entry.personId)).toBe(claimed)
  })

  it('names the sub-team that closes a cycle', () => {
    expect(teamSubteamCycleError('team_design', ['team_eng'], subteamLookup(teams), (id) => id === 'team_eng' ? 'Engineering' : id))
      .toBe('Engineering already contains this team, so it cannot be a sub-team.')
  })
})

describe('team references across People merges (H1)', () => {
  const now = '2026-09-27T12:00:00.000Z'
  const person = (id: string): PersonRecord => ({ id, firstName: id, lastName: '', createdAt: now, updatedAt: now, pinned: false } as PersonRecord)
  const team = createBlankObjectRecord('team', { id: 'team_web', name: 'Web', members: ['person_b', 'person_c'], leads: ['person_b'], subteams: ['team_design'] }) as TeamRecord

  it('a user merge rewrites members and leads to the survivor and keeps sub-teams', () => {
    const result = mergePeople({ people: [person('person_a'), person('person_b')], allObjects: [team], vaultSettings: {}, now })
    const rewritten = result.updatedReferencingObjects.find((object) => object.id === 'team_web') as TeamRecord
    expect(rewritten).toMatchObject({ members: ['person_a', 'person_c'], leads: ['person_a'], subteams: ['team_design'] })
  })

  it('the post-sync auto-merge rewrite collapses a member listed under both ids', () => {
    const both = { ...team, members: ['person_a', 'person_b'] }
    expect(rewriteReferences(both, { person_b: 'person_a' }, now)).toMatchObject({ members: ['person_a'], leads: ['person_a'] })
  })

  it('an unrewritten stale id still counts as its survivor (mergedIds)', () => {
    expect(transitiveTeamMemberIds('team_web', [team], { person_b: 'person_a' })).toEqual(['person_a', 'person_c'])
  })
})

describe('team save validation', () => {
  const records = contract.teams.map((entry) => createBlankObjectRecord('team', { ...entry } as Partial<TeamRecord>) as TeamRecord)
  const byId = new Map(records.map((record) => [record.id, record]))

  it('rejects a sub-team edit that makes a team contain itself', () => {
    const design = byId.get('team_design') as TeamRecord
    const drafts: Record<string, unknown> = { subteams: ['team_eng'] }
    const draftField = <T,>(_id: string, key: string, fallback: T) => (key in drafts ? drafts[key] : fallback) as T
    expect(teamEditorState(design, { teamRecords: records, draftField })).toEqual({ dirty: true, valid: false })
    expect(teamRecordFieldErrors(design, records, draftField)).toEqual({ subteams: 'Engineering already contains this team, so it cannot be a sub-team.' })
    drafts.subteams = ['team_ios']
    expect(teamEditorState(design, { teamRecords: records, draftField })).toEqual({ dirty: true, valid: true })
    expect(teamRecordFieldErrors(design, records, draftField)).toEqual({})
  })

  it('rejects a cycle that only the read-model edges show', () => {
    const storage = createBlankObjectRecord('team', { id: 'team_storage', name: 'Storage', subteams: [] }) as TeamRecord
    const loaded = [storage]
    const drafts: Record<string, unknown> = { subteams: ['team_platform'] }
    const draftField = <T,>(_id: string, key: string, fallback: T) => (key in drafts ? drafts[key] : fallback) as T
    const edges = [{ teamId: 'team_platform', subteamId: 'team_infra' }, { teamId: 'team_infra', subteamId: 'team_storage' }]
    expect(teamEditorState(storage, { teamRecords: loaded, draftField })).toEqual({ dirty: true, valid: true })
    expect(teamEditorState(storage, { teamRecords: loaded, draftField, teamGraphEdges: edges })).toEqual({ dirty: true, valid: false })
    expect(teamEditorState(storage, { teamRecords: loaded, draftField, teamGraphEdges: null })).toEqual({ dirty: true, valid: false })
  })
})

describe('teams sync like other objects', () => {
  it('merges concurrent member and sub-team edits from two devices set-wise', async () => {
    const { mergeObjectRevisions } = await import('./objectThreeWayMerge')
    const base = createBlankObjectRecord('team', { id: 'team_web', name: 'Web', members: ['person_bo'], subteams: [] }) as TeamRecord
    const local = { ...base, members: ['person_bo', 'person_cy'] }
    const remote = { ...base, members: [], subteams: ['team_design'], name: 'Web platform' }
    const merged = mergeObjectRevisions('team', base, local, remote)
    expect(merged.status).toBe('merged')
    expect(merged.status === 'merged' ? merged.object : null).toMatchObject({ name: 'Web platform', members: ['person_cy'], subteams: ['team_design'] })
  })
})
