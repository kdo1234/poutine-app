import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { objectActionSpies } from '../../test/objectActions.testkit'
import { useDeleteObjectNow } from './useDeleteObjectNow'

const spies = objectActionSpies({ deleteOutcome: 'blocked' })
vi.mock('../contexts/NavigationContextHooks', () => ({ useNavigation: () => ({ navActions: spies.navActions }) }))
vi.mock('../contexts/SessionContextHooks', () => ({ useSession: () => ({ vaultId: 'vault_a' }) }))

describe('useDeleteObjectNow', () => {
  it('runs object.delete-now on this vault and returns the delete outcome', async () => {
    const { result } = renderHook(() => useDeleteObjectNow())
    expect(await result.current('task', 'task_1')).toBe('blocked')
    expect(spies.deleteNow).toHaveBeenCalledWith('task', 'task_1')
  })
})
