import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeVault, removeFolder, tempFolder, writeVaultObject } from '../../../electron/testFixtures/indexServiceFixtures'
import { taskRecordFixture } from '../../test/recordFixtures'
import { IndexWriter } from './indexWriter'
import { nodeDeviceIndexPlatform } from './nodePlatform'
import { indexFileName } from './protocol'
import { workspaceIndexSchemaVersion } from '../sqliteIndex'

const folders: string[] = []
afterEach(() => {
  for (const path of folders.splice(0)) removeFolder(path)
})

function taskCount(writer: IndexWriter) {
  const conn = nodeDeviceIndexPlatform.openConnection(writer.path, { readOnly: true })
  try {
    return Number(conn.get('SELECT count(*) AS n FROM task WHERE vault_id = ?', ['vault_bulk'])?.n)
  } finally {
    conn.close()
  }
}

// A capacity test: node:sqlite binds 40,000 variables in one statement (its limit is raised), so
// this passes even without chunking. That chunking binds at most a chunk per statement, which fits
// the 32,766 of the vendored iOS SQLite, is proven in indexWriter.test.ts and personIndex.test.ts.
describe('device index writer: a bulk change (PF3)', () => {
  it('applies 40,000 changed objects in one batch, then their 40,000 deletions, past SQLite\'s bound-variable limit', () => {
    const vault = tempFolder('poutine-writer-bulk-')
    const indexDir = tempFolder('poutine-writer-bulk-index-')
    folders.push(vault, indexDir)
    const root = makeVault(vault, 'vault_bulk')
    // One serialized task, copied under 40,000 ids (serializing each would dominate the test).
    const templatePath = writeVaultObject(root, taskRecordFixture({ id: 'task_00000000', name: 'Bulk task' }))
    const template = readFileSync(join(root, templatePath), 'utf8')
    const paths = Array.from({ length: 40_000 }, (_, index) => {
      const id = `task_${String(index).padStart(8, '0')}`
      const path = templatePath.replace('task_00000000', id)
      writeFileSync(join(root, path), template.replaceAll('task_00000000', id))
      return path
    })
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(indexDir, indexFileName(workspaceIndexSchemaVersion)))
    try {
      writer.openVault('vault_bulk', root)
      const applied = writer.apply({ vaultId: 'vault_bulk', root, changes: paths.map((path) => ({ path, status: 'A' })), source: 'sync' })
      expect(applied).toMatchObject({ read: 40_000, errors: [] })
      expect(taskCount(writer)).toBe(40_000)

      for (const path of paths) rmSync(join(root, path))
      const deleted = writer.apply({ vaultId: 'vault_bulk', root, changes: paths.map((path) => ({ path, status: 'D' })), source: 'sync' })
      expect(deleted).toMatchObject({ deleted: 40_000, errors: [] })
      expect(taskCount(writer)).toBe(0)
    } finally {
      writer.close()
    }
  }, 240_000)
})
