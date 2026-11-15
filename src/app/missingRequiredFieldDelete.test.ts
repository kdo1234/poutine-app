import { afterEach, describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { createObjectRepository } from '../services/objectRepository'
import { createTestVault, seededNote } from '../test/testVaultFactory'
import { appDeleteGatePorts } from './deleteGatePorts'

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
})

const team = (id: string, name: string) => createBlankObjectRecord('team', { id, name })
const teamText = (id: string, name: string) => serializeWorkspaceObject('team', team(id, name), { preserveUnknownFrom: null })
const teamWithoutName = (id: string) => teamText(id, 'Gone').replace(/^name = .*\n/mu, '')

describe('delete check on a file missing a required field', () => {
  it('reads it as unreadable, which fails closed', async () => {
    const vault = createTestVault({ objects: [{ kind: 'team', object: team('team_good', 'Good') as WorkspaceObject }, { kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan' }) }] })
    vault.installElectronApi()
    vault.writeFile('team/team_bad.md', teamWithoutName('team_bad'))
    const repository = createObjectRepository(vault.root)
    const ports = appDeleteGatePorts({
      root: vault.root,
      reader: null,
      saveAllDirty: async () => {},
      flushWrites: async () => {},
      loadObject: (kind: ObjectKind, id: string) => repository.getObjectResult(kind, id),
      currentUserId: async () => 'person_me',
      mirroredProjectIds: async () => new Set<string>(),
      mergedIds: async () => [],
    })
    await expect(ports.readLinker('team', 'team_bad')).resolves.toEqual({ status: 'unreadable' })
  })
})
