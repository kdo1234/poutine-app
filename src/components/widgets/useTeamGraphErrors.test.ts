import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { teamGraphUnknownMessage } from '../../domain/teamValidation'
import type { TeamRecord } from '../../domain/types'
import { useTeamGraphErrors } from './useTeamGraphErrors'

const graph = vi.hoisted(() => ({ edges: { status: 'success', data: [] } as { status: string; data?: unknown[] }, subteams: ['team_b'] }))
vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({ draftField: (_id: string, field: string, fallback: unknown) => (field === 'subteams' ? graph.subteams : fallback) }),
}))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => ({ state: () => graph.edges }) }))

const team = { id: 'team_a', name: 'A', subteams: [] } as unknown as TeamRecord

describe('useTeamGraphErrors', () => {
  it('reports a sub-team edit that closes a cycle through the read model graph', () => {
    graph.edges = { status: 'success', data: [{ teamId: 'team_b', subteamId: 'team_a' }] }
    const { result } = renderHook(() => useTeamGraphErrors({ record: team, records: [team] }))
    expect(result.current.subteams).toMatch(/cycle|contain/i)
  })

  it('waits while the graph is not there', () => {
    graph.edges = { status: 'loading' }
    const { result } = renderHook(() => useTeamGraphErrors({ record: team, records: [team] }))
    expect(result.current.subteams).toBe(teamGraphUnknownMessage)
  })
})
