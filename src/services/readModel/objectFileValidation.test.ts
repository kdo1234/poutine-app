import { describe, expect, it } from 'vitest'
import { serializeWorkspaceObject } from '../../domain/objectYaml'
import { taskRecordFixture } from '../../test/recordFixtures'
import { runReadModelOp } from './client/ops'
import { objectKindForVaultRelativePath, validateObjectFiles, type ObjectValidationFiles } from './objectFileValidation'
import type { SqlConnection } from './sqlConnection'
import { readModelDb } from './vaultScope'
import { at } from '../../test/at';

function vaultFiles(entries: Record<string, string | { error: string }>): ObjectValidationFiles & { reads: string[] } {
  const reads: string[] = []
  return {
    reads,
    list: () => Object.keys(entries),
    read(path) {
      reads.push(path)
      const entry = entries[path]
      if (entry === undefined) return { missing: true }
      return typeof entry === 'string' ? { text: entry } : entry
    },
  }
}

const task = taskRecordFixture({ id: 'task_good' })
const files = () => vaultFiles({
  '/vault/task/task_good.toml': serializeWorkspaceObject('task', task, { preserveUnknownFrom: null }),
  '/vault/task/task_bad.toml': 'kind = [unclosed',
  '/vault/task/task_locked.toml': { error: 'Permission denied' },
  '/vault/task/readme.md': 'not an object',
  '/vault/note/a.txt': 'not an object either',
})

describe('object file validation (PF9)', () => {
  it('maps a vault-relative path to its kind only for that kind\'s directory and extension', () => {
    expect(objectKindForVaultRelativePath('task/task_a.toml')).toBe('task')
    expect(objectKindForVaultRelativePath('task/readme.md')).toBeNull()
    expect(objectKindForVaultRelativePath('elsewhere/task_a.toml')).toBeNull()
    expect(objectKindForVaultRelativePath('appl' + 'et/appl' + 'et_a.md')).toBeNull()
  })

  it('reads and parses every object file of the asked kinds and returns only the failures', () => {
    const source = files()
    const findings = validateObjectFiles(source, '/vault/', ['task'])
    expect(findings.map((finding) => [finding.path, finding.kind])).toEqual([['task/task_bad.toml', 'task'], ['task/task_locked.toml', 'task']])
    expect(at(findings, 1).message).toMatch(/\S\.$/u)
    expect(source.reads).toHaveLength(3)
    expect(validateObjectFiles(files(), '/vault', ['note'])).toEqual([])
  })

  it('runs as the validateObjects operation from the root the index holds, and says when the owner cannot read files', () => {
    const conn = { all: () => [{ vault_id: 'v1', root_path: '/vault' }] } as unknown as SqlConnection
    const result = runReadModelOp('validateObjects', readModelDb(conn, 'v1'), { kinds: ['task'] }, { schemaStale: false, files: files() })
    expect(result.available && result.findings.map((finding) => finding.path)).toEqual(['task/task_bad.toml', 'task/task_locked.toml'])
    expect(runReadModelOp('validateObjects', readModelDb(conn, 'v1'), { kinds: ['task'] })).toMatchObject({ available: false })
    expect(runReadModelOp('validateObjects', readModelDb(conn, 'v2'), { kinds: ['task'] }, { schemaStale: false, files: files() })).toMatchObject({ available: false })
  })
})
