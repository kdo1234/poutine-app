import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { TeamRecord } from '../../domain/types'
import TeamSubteamsWidget from './TeamSubteamsWidget'

const graph = vi.hoisted(() => ({ edges: { status: 'success', data: [] as { parentId: string; childId: string }[] } as { status: string; data?: unknown[] } }))
const input = vi.hoisted(() => vi.fn())
vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}) }))
vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({ draftField: (_id: string, _field: string, fallback: unknown) => fallback, patchDraft: vi.fn(), markObjectFieldTouched: vi.fn() }),
}))
vi.mock('../../app/contexts/VaultRecordsHooks', () => ({ useVaultRecords: () => ({ records: { team: [] } }) }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => ({ state: () => graph.edges }) }))
vi.mock('../../app/teamReferences', () => ({
  queryTeamReferenceRows: () => [{ id: 'team_a' }, { id: 'team_b' }],
  subteamPickerCandidates: (teamId: string, _ids: string[], rows: { id: string }[], edges: { parentId: string; childId: string }[]) =>
    rows.filter((row) => row.id !== teamId && !edges.some((edge) => edge.parentId === row.id && edge.childId === teamId)),
  selectedTeamReferences: () => [],
  teamReferencesFromRows: (rows: { id: string }[]) => rows,
  teamReferenceLabel: (_model: unknown, id: string) => id,
}))
vi.mock('../lazyFieldInputs', () => ({ MultiObjectReferenceInput: (props: unknown) => { input(props); return null } }))

const renderWidget = () => render(<TeamSubteamsWidget kind="team" record={{ id: 'team_a', subteams: [] } as unknown as TeamRecord} recordId="team_a" errorKey="team:team_a"
  field={{ key: 'subteams' } as ObjectFieldSchema} fields={['subteams']} value={undefined} error="" disabled={false} onChange={() => undefined} />)
const options = () => (input.mock.lastCall?.[0] as { options: { id: string }[] }).options.map((row) => row.id)

describe('TeamSubteamsWidget', () => {
  it('offers no team that would contain itself', () => {
    graph.edges = { status: 'success', data: [{ parentId: 'team_b', childId: 'team_a' }] }
    renderWidget()
    expect(options()).toEqual([])
  })

  it('no candidates until the graph answers', () => {
    graph.edges = { status: 'loading' }
    renderWidget()
    expect(options()).toEqual([])
  })
})
