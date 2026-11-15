import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from './objectCreation'
import { teamGraphUnknownMessage, teamRecordFieldErrors } from './teamValidation'
import type { TeamRecord } from './types'
import { testReadModelReader } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { at } from '../test/at';

const team = (id: string, subteams: string[] = []) => createBlankObjectRecord('team', { id, name: id.replace('team_', ''), subteams } as Partial<TeamRecord>) as TeamRecord
const drafting = (subteams: string[]) => <T,>(_key: string, field: string, fallback: T): T => (field === 'subteams' ? subteams as unknown as T : fallback)

describe('team sub-team cycle check (over the vault\'s whole team graph, READ-1)', () => {
  it('catches a cycle through a team this window never loaded, from the read model\'s edges', async () => {
    // platform ⊃ infra ⊃ storage, in the vault; only platform and storage are loaded here.
    const vault = [team('team_platform', ['team_infra']), team('team_infra', ['team_storage']), team('team_storage')]
    const edges = await testReadModelReader(await testVaultReadModelOf(vault)).query('teamSubteamEdges', {})
    const loaded = [at(vault, 0), at(vault, 2)]

    // Making platform a sub-team of storage closes storage ⊃ platform ⊃ infra ⊃ storage.
    expect(teamRecordFieldErrors(at(vault, 2), loaded, drafting(['team_platform']), edges).subteams).toMatch(/already contains this team/u)
    // The loaded teams alone miss it (the old check).
    expect(teamRecordFieldErrors(at(vault, 2), loaded, drafting(['team_platform']))).toEqual({})
    expect(teamRecordFieldErrors(at(vault, 2), loaded, drafting([]), edges)).toEqual({})
  })

  it('a sub-team edit waits while the graph is not there (READ-2); an unchanged one does not', () => {
    const storage = team('team_storage', ['team_cache'])
    expect(teamRecordFieldErrors(storage, [storage], drafting(['team_cache', 'team_platform']), null)).toEqual({ subteams: teamGraphUnknownMessage })
    expect(teamRecordFieldErrors(storage, [storage], drafting(['team_cache']), null)).toEqual({})
  })
})
