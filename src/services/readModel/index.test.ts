import { describe, expect, it } from 'vitest'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { getReadModelStatus, queryListRows, readModelSchemaVersion, resetReadModelCounters, validateReadModel, workspaceIndexSchemaVersion } from './index'

describe('readModel boundary', () => {
  it('wraps the existing sqlite index entry point without changing current behavior', async () => {
    const index = await createSqliteIndex()
    expect(index.schemaVersion).toBe(workspaceIndexSchemaVersion)
    expect(readModelSchemaVersion).toEqual(expect.any(Number))
    expect(readModelSchemaVersion).not.toBe(0)
  })

  it('exposes stable status/update/validation result shapes', async () => {
    const vaultPath = '/tmp/poutine-read-model-test'
    resetReadModelCounters(vaultPath)

    expect(getReadModelStatus(vaultPath)).toMatchObject({
      vaultPath,
      ready: true,
      stale: false,
      counters: {
        fallbackAttemptCount: 0,
        broadScanAttemptCount: 0,
        rebuildCount: 0,
        scopedReindexCount: 0,
      },
    })

    await expect(validateReadModel(vaultPath)).resolves.toEqual({ ok: true, issues: [] })
  })

  it('returns empty-with-error for unimplemented list rows instead of fallback rows', async () => {
    const result = await queryListRows('/tmp/poutine-read-model-test', {
      kind: 'task',
      page: { limit: 25, offset: 0 },
    })

    expect(result).toEqual({
      rows: [],
      totalCount: 0,
      page: { limit: 25, offset: 0 },
      error: 'Read-model list query is not implemented for task.',
    })
  })
})
