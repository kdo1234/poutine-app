import { describe, expect, it } from 'vitest'
import { changedDraftValue, panelFor } from './panelContractFixtures'

describe('panel contract fixtures', () => {
  it('changedDraftValue returns a different value of the same shape', () => {
    expect(changedDraftValue('a')).toBe('a changed')
    expect(changedDraftValue(true)).toBe(false)
    expect(changedDraftValue(3)).toBe(4)
    expect(changedDraftValue(['x'])).toEqual(['x', 'changed'])
    expect(changedDraftValue(null)).toBe('changed')
  })

  it('panelFor keys the panel by kind and id', () => {
    expect(panelFor('task', 't1')).toEqual({ id: 'task:t1', vaultId: 'vault_golden', type: 'task', taskId: 't1' })
  })
})
