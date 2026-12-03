import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeVault, writeVaultObject } from '../../electron/testFixtures/indexServiceFixtures'
import { slashPath } from '../domain/vaultPathIdentity'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { IndexWriter } from './deviceIndex/indexWriter'
import { nodeDeviceIndexPlatform, nodeVaultFileSource } from './deviceIndex/nodePlatform'
import { indexFileName } from './deviceIndex/protocol'
import type { SqlConnection } from './readModel/sqlConnection'
import { workspaceIndexSchemaVersion } from './sqliteIndex'

// a file with no value for a required field is refused visibly, naming the file, on
// every path, and other files carry on. These tests run the real index on a temp vault.

const team = (id: string, name: string) => createBlankObjectRecord('team', { id, name })
const teamText = (id: string, name: string) => serializeWorkspaceObject('team', team(id, name), { preserveUnknownFrom: null })
const teamWithoutName = (id: string) => teamText(id, 'Gone').replace(/^name = .*\n/mu, '')

describe('the device index and a file missing a required field', () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  function indexed() {
    const base = mkdtempSync(join(tmpdir(), 'poutine-req-index-'))
    folders.push(base)
    const root = makeVault(join(base, 'vault'), 'vault_req')
    writeVaultObject(root, team('team_good', 'Good'))
    writeVaultObject(root, team('team_kept', 'Kept'))
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(base, indexFileName(workspaceIndexSchemaVersion)))
    writer.openVault('vault_req', root)
    return { root, writer }
  }

  function names(writer: IndexWriter) {
    const conn: SqlConnection = nodeDeviceIndexPlatform.openConnection(writer.path, { readOnly: true })
    try {
      return conn.all('SELECT id, name FROM team WHERE vault_id = ? ORDER BY id', ['vault_req'])
    } finally {
      conn.close()
    }
  }

  it('a rebuild indexes every other file, reports this one by path, and writes no row for it', () => {
    const { root, writer } = indexed()
    writeFileSync(join(root, 'team', 'team_bad.md'), teamWithoutName('team_bad'))
    const result = writer.rebuild({ vaultId: 'vault_req', root, head: null })
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.path).toBe(slashPath(join(root, 'team', 'team_bad.md')))
    expect(result.errors[0]?.message).toContain('name')
    expect(names(writer)).toEqual([{ id: 'team_good', name: 'Good' }, { id: 'team_kept', name: 'Kept' }])
    writer.close()
  })

  it('a batch keeps the file\'s last row, indexes the rest of the batch, and picks the file up once it is fixed', () => {
    const { root, writer } = indexed()
    writer.rebuild({ vaultId: 'vault_req', root, head: null })
    writeFileSync(join(root, 'team', 'team_kept.md'), teamWithoutName('team_kept'))
    writeFileSync(join(root, 'team', 'team_good.md'), teamText('team_good', 'Better'))
    const broken = writer.apply({ vaultId: 'vault_req', root, changes: [{ path: 'team/team_kept.md', status: 'M' }, { path: 'team/team_good.md', status: 'M' }], source: 'sync' })
    expect(broken.errors.map((error) => error.path)).toEqual(['team/team_kept.md'])
    expect(names(writer)).toEqual([{ id: 'team_good', name: 'Better' }, { id: 'team_kept', name: 'Kept' }])
    writeFileSync(join(root, 'team', 'team_kept.md'), teamText('team_kept', 'Fixed'))
    const fixed = writer.apply({ vaultId: 'vault_req', root, changes: [{ path: 'team/team_kept.md', status: 'M' }], source: 'sync' })
    expect(fixed.errors).toEqual([])
    expect(names(writer)).toEqual([{ id: 'team_good', name: 'Better' }, { id: 'team_kept', name: 'Fixed' }])
    writer.close()
  })

  it('the file\'s bytes stay exactly as they were', () => {
    const { root, writer } = indexed()
    const text = teamWithoutName('team_bad')
    writeFileSync(join(root, 'team', 'team_bad.md'), text)
    writer.rebuild({ vaultId: 'vault_req', root, head: null })
    expect(readFileSync(join(root, 'team', 'team_bad.md'), 'utf8')).toBe(text)
    expect(nodeVaultFileSource.read(join(root, 'team', 'team_bad.md'), root)).toEqual({ text })
    writer.close()
  })
})
