import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { mirrorTrackerAccountKey } from '../domain/trackerMirror/mirrorLinks'
import type { MirrorLink } from '../domain/trackerMirror/mirrorTypes'
import type { PersonRecord } from '../domain/types'
import { fakeReadModelReader } from '../test/readModelTestClient'
import { ReadModelUnavailableError } from '../services/readModel/client/types'
import { makeEmptyObjectMutationReport, type SaveObjectRequest } from './objectMutationCoordinator'
import { setTrackerPersonMapping, trackerPeopleMappingRows } from './trackerMirrorPeopleMapping'

const root = '/vault'
const link: MirrorLink = {
  id: 'mirror_gl',
  tracker: 'gitlab',
  siteUrl: 'https://gitlab.corp.example',
  external: { projectKey: '42' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}
const key = (id: string) => mirrorTrackerAccountKey(link, id)
const at = '2026-09-01T00:00:00.000Z'
const person = (id: string, firstName: string, trackerAccounts?: string[]): PersonRecord => (recordWithDefaults('person', { id, firstName, lastName: '', createdAt: at, updatedAt: at, ...(trackerAccounts ? { external: { trackerAccounts } } : {}) }))

function harness(people: PersonRecord[]) {
  const files = new Map(people.map((record) => [`${root}/person/${record.id}.toml`, serializeWorkspaceObject('person', record, { preserveUnknownFrom: null })]))
  const saves: SaveObjectRequest[] = []
  const deps = {
    vaultPath: root,
    readModel: fakeReadModelReader({
      personTrackerAccounts: ({ prefix }) => people.flatMap((record) => (Array.isArray(record.external?.trackerAccounts) ? record.external.trackerAccounts : [])
        .filter((account) => account.startsWith(prefix))
        .map((account) => ({ account, personId: record.id }))),
    }),
    saveObjectMutation: (request: SaveObjectRequest) => {
      saves.push(request)
      return Promise.resolve(makeEmptyObjectMutationReport())
    },
    readVaultText: (path: string) => Promise.resolve(files.get(path) ?? null),
    now: () => new Date('2026-10-17T10:00:00.000Z'),
  }
  return { deps, saves }
}

describe('tracker people mapping', () => {
  it('lists the tracker people next to the Poutine person holding each account (by key, never by name)', () => {
    const rows = trackerPeopleMappingRows(link, [
      { externalId: '11', name: 'Ana Silva', handle: 'ana', isSelf: true },
      { externalId: '13', name: 'Cy Diaz', handle: 'cy' },
      { externalId: '1', name: 'Ana Silva', handle: 'ana2' },
    ], [{ account: key('11'), personId: 'person_ana' }, { account: 'gitlab-other_host:13', personId: 'person_elsewhere' }])
    expect(rows.map((row) => [row.externalId, row.personId])).toEqual([['11', 'person_ana'], ['13', null], ['1', null]])
  })

  it('stores the tracker user id on the picked person, and moves it off whoever held it', async () => {
    const { deps, saves } = harness([person('person_cy', 'Cy', ['jira-acme:x']), person('person_old', 'Old', [key('13')])])
    await setTrackerPersonMapping(deps, link, '13', 'person_cy')
    expect(saves.map((save) => [save.object.id, (save.object as PersonRecord).external?.trackerAccounts ?? null])).toEqual([
      ['person_old', null],
      ['person_cy', [key('13'), 'jira-acme:x'].sort()],
    ])
    expect(saves[1]?.object).toMatchObject({ updatedAt: '2026-10-17T10:00:00.000Z' })
  })

  it('unmaps (null) by removing the key from its holder; mapping an account already held writes nothing', async () => {
    const { deps, saves } = harness([person('person_cy', 'Cy', [key('13')])])
    await setTrackerPersonMapping(deps, link, '13', 'person_cy')
    expect(saves).toEqual([])
    await setTrackerPersonMapping(deps, link, '13', null)
    expect(saves).toHaveLength(1)
    expect((saves[0]?.object as PersonRecord).external).toBeUndefined()
  })

  it('refuses to map while the read model cannot say who holds the account (READ-2)', async () => {
    const { deps, saves } = harness([person('person_cy', 'Cy')])
    deps.readModel = fakeReadModelReader({ personTrackerAccounts: () => { throw new ReadModelUnavailableError(['vault_a']) } })
    await expect(setTrackerPersonMapping(deps, link, '13', 'person_cy')).rejects.toThrow()
    expect(saves).toEqual([])
  })
})
