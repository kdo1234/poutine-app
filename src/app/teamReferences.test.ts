// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { assigneeFilterOptionLabel, subteamPickerCandidates, teamReferencesFromRows } from './teamReferences'

const rows = [
  { id: 'team_eng', title: 'Engineering' },
  { id: 'team_web', title: 'Web' },
  { id: 'team_design', title: 'Design' },
  { id: 'team_ops', title: 'Operations' },
]
const edges = [
  { teamId: 'team_eng', subteamId: 'team_web' },
  { teamId: 'team_web', subteamId: 'team_design' },
  { teamId: 'team_ops', subteamId: 'team_eng' },
]

describe('team references for pickers', () => {
  it('maps read-model rows to team references', () => {
    expect(teamReferencesFromRows(rows.slice(0, 1))).toEqual([{ kind: 'team', id: 'team_eng', title: 'Engineering', exists: true }])
  })

  it('offers only sub-teams that keep the tree acyclic (self, ancestors and chosen ones hidden)', () => {
    expect(subteamPickerCandidates('team_web', ['team_design'], rows, edges).map((row) => row.id)).toEqual([])
    expect(subteamPickerCandidates('team_design', [], rows, edges).map((row) => row.id)).toEqual([])
    expect(subteamPickerCandidates('team_eng', ['team_web'], rows, edges).map((row) => row.id)).toEqual(['team_design'])
    expect(subteamPickerCandidates('team_new', [], rows, edges).map((row) => row.id)).toEqual(['team_eng', 'team_web', 'team_design', 'team_ops'])
  })

  it('labels team ids in the assignee filter with the team name', () => {
    const personLabel = (id: string) => `person:${id}`
    const teamLabel = (id: string) => (id === 'team_eng' ? 'Engineering' : '')
    expect(assigneeFilterOptionLabel('team_eng', personLabel, teamLabel)).toBe('Team: Engineering')
    expect(assigneeFilterOptionLabel('team_zzz', personLabel, teamLabel)).toBe('Team: team_zzz')
    expect(assigneeFilterOptionLabel('person_bo', personLabel, teamLabel)).toBe('person:person_bo')
  })
})
