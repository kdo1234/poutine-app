// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { objectSchemas } from '../../domain/objectSchemas'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { kindSaveFields } from '../orchestrators/kindSave'
import { teamSaveHooks } from './team.save'

describe('team save hooks', () => {
  it('a failed graph check refuses', () => {
    const a = createBlankObjectRecord('team', { id: 'team_a', subteams: ['team_b'] })
    const b = createBlankObjectRecord('team', { id: 'team_b', subteams: ['team_a'] })
    const ctx = { teamRecords: [a, b], draftField: (_key: string, _field: string, fallback: unknown) => fallback, teamGraphEdges: [{ teamId: 'team_a', subteamId: 'team_b' }, { teamId: 'team_b', subteamId: 'team_a' }] }
    expect(teamSaveHooks.isValid(a, ctx)).toBe(false)
  })
  it('kindSaveFields(team) names every member field', () => {
    const base = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])
    expect(kindSaveFields('team').map((field) => field.key)).toEqual(objectSchemas.team.fields.map((field) => field.key).filter((key) => !base.has(key)))
  })
})
