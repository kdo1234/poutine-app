import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { emailBornPersonId } from '../domain/personEmailBornId'
import { createMirrorPeoplePort } from '../domain/trackerMirror/mirrorPorts'
import type { PersonRecord } from '../domain/types'
import { ReadModelUnavailableError } from '../services/readModel/client/types'
import { fakeReadModelReader } from '../test/readModelTestClient'
import { makeEmptyObjectMutationReport, type SaveObjectRequest } from './objectMutationCoordinator'
import { createAppMirrorPerson, createAppMirrorTrackerAccounts, readModelMirrorPersonLookup } from './trackerMirrorPorts'
import { trackerPersonFailedReport } from '../test/recordFixtures'
import { at } from '../test/at';

// STORE-4 / READ-2 / READ-3: the tracker mirror never replaces a person file, and a person
// question the read model can't answer defers the run instead of reading as "nobody".

const root = '/vault'
const vaultId = 'vault_9f2c1a7e'



function vaultFiles(people: PersonRecord[]) {
  const files = new Map(people.map((person) => [`${root}/person/${person.id}.toml`, serializeWorkspaceObject('person', person, { preserveUnknownFrom: null })]))
  const saves: SaveObjectRequest[] = []
  return {
    files,
    saves,
    deps: {
      vaultPath: root,
      readVaultText: (path: string) => Promise.resolve(files.get(path) ?? null),
      saveObjectMutation: (request: SaveObjectRequest) => {
        saves.push(request)
        const path = `${root}/person/${request.object.id}.toml`
        if (request.createOnly && files.has(path)) return Promise.resolve(trackerPersonFailedReport(path, 'a person with this id already exists'))
        files.set(path, serializeWorkspaceObject('person', request.object, { preserveUnknownFrom: null }))
        return Promise.resolve(makeEmptyObjectMutationReport())
      },
    },
  }
}

describe('tracker mirror person creation never replaces a file', () => {
  it('an email-born person whose primary email changed is updated, never overwritten, when the mirror sees the old address', async () => {
    const id = emailBornPersonId('old@x.io', vaultId)
    const existing: PersonRecord = {
      id, firstName: 'Ana', lastName: 'Silva', emails: ['new@x.io'], primaryEmail: 'new@x.io', organization: 'Acme',
      favorite: true, external: { source: 'rest', managedFields: ['organization'] }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    }
    const vault = vaultFiles([existing])
    // The index no longer lists `old@x.io` (the person holds `new@x.io` now).
    const port = createMirrorPeoplePort({
      people: readModelMirrorPersonLookup(fakeReadModelReader({ personIdsForEmail: () => [], personCandidatesByIds: () => [] })),
      createPerson: (person) => createAppMirrorPerson(vault.deps, person),
      vaultId,
      now: () => new Date('2026-09-01T00:00:00.000Z'),
    })
    expect(await port.personForAssignee({ kind: 'person', email: 'old@x.io', displayName: 'Robin Other' })).toBe(id)
    const saved = vault.saves.at(-1)
    expect(saved?.createOnly).not.toBe(true)
    expect(saved?.previous).toMatchObject({ id, firstName: 'Ana' })
    expect(saved?.object).toMatchObject({ id, firstName: 'Ana', lastName: 'Silva', primaryEmail: 'new@x.io', organization: 'Acme', favorite: true, external: { source: 'rest' } })
    expect((saved?.object as PersonRecord).emails).toEqual(['new@x.io', 'old@x.io'])
  })

  it('creates an absent person create-only, and merges into a file that appears in between', async () => {
    const person: PersonRecord = recordWithDefaults('person', { id: 'person_e_new', firstName: 'Bo', lastName: '', emails: ['bo@x.io'], primaryEmail: 'bo@x.io', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z' })
    const vault = vaultFiles([])
    await createAppMirrorPerson(vault.deps, person)
    expect(vault.saves).toHaveLength(1)
    expect(vault.saves[0]).toMatchObject({ createOnly: true })

    // Another device's file lands between the read and the create.
    const raced = vaultFiles([])
    const other: PersonRecord = { ...person, firstName: 'Bob', emails: ['b@x.io'], primaryEmail: 'b@x.io' }
    const readVaultText = raced.deps.readVaultText
    let reads = 0
    await createAppMirrorPerson({
      ...raced.deps,
      readVaultText: (path) => {
        reads += 1
        if (reads === 1) {
          raced.files.set(path, serializeWorkspaceObject('person', other, { preserveUnknownFrom: null }))
          return Promise.resolve(null)
        }
        return readVaultText(path)
      },
    }, person)
    expect(raced.saves.map((save) => Boolean(save.createOnly))).toEqual([true, false])
    expect(at(raced.saves, 1).object).toMatchObject({ firstName: 'Bob', primaryEmail: 'b@x.io', emails: ['b@x.io', 'bo@x.io'] })
  })

  it('an unknown person lookup defers the run (READ-2), never reads as nobody', async () => {
    const unavailable = () => { throw new ReadModelUnavailableError(['vault_test']) }
    const people = readModelMirrorPersonLookup(fakeReadModelReader({ personCandidatesByIds: unavailable, personIdsForEmail: unavailable, personNameMatches: unavailable, personRedirects: unavailable }))
    await expect(people.byEmail('ana@x.io')).rejects.toThrow()
    await expect(people.byId('person_a')).rejects.toThrow()
    await expect(people.nameCandidates('Ana')).rejects.toThrow()
    await expect(people.prefetchRedirects(['person_a'])).rejects.toThrow()

    const created: PersonRecord[] = []
    const port = createMirrorPeoplePort({ people, createPerson: async (person) => { created.push(person) }, vaultId, now: () => new Date() })
    await expect(port.personForAssignee({ kind: 'person', email: 'ana@x.io' })).rejects.toThrow()
    expect(created).toEqual([])

    await expect(createAppMirrorTrackerAccounts({
      vaultPath: root,
      readModel: () => fakeReadModelReader({ personTrackerAccounts: unavailable }),
      saveObjectMutation: () => Promise.resolve(makeEmptyObjectMutationReport()),
    }, 'jira-acme:')).rejects.toThrow()
  })
})
