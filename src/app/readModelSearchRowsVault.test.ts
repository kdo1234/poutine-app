// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { searchRowFromReadModelListRow } from './readModelSearchRows'
import { rowVaultId } from './rowVaultId'
import type { ReadModelListRow } from '../services/readModel'

describe('search rows keep the owning vault of merged read-model rows (M2)', () => {
  it('carries vaultId through natural-language search rows', () => {
    const row = { id: 'task_w', name: 'Audit', createdAt: '2026-09-20T09:00:00.000Z', updatedAt: '2026-09-20T09:00:00.000Z', path: 'task/task_w.toml', vaultId: 'vault_work' } as unknown as ReadModelListRow<'task'>
    expect(rowVaultId(searchRowFromReadModelListRow('task', row))).toBe('vault_work')
    const { vaultId: _vaultId, ...single } = row as unknown as Record<string, unknown>
    void _vaultId
    expect(searchRowFromReadModelListRow('task', single as unknown as ReadModelListRow<'task'>)).not.toHaveProperty('vaultId')
  })
})
