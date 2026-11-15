import { describe, expect, it, vi } from 'vitest'
import { VaultSwitchRefusedError } from '../vaultSwitchGuard'
import { createActionRegistry } from './actionRegistry'
import {
  chooseVaultAction, givePrimaryOwnIdentityAction, openVaultPathAction, registerVaultActions, reindexVaultAction, reloadVaultAction,
  type VaultActionHandlers,
} from './vaultActions'

function setup(overrides: Partial<VaultActionHandlers> = {}) {
  const notify = vi.fn()
  const actions = createActionRegistry({ notify })
  const handlers = {
    choose: vi.fn(async () => undefined), openPath: vi.fn(async () => undefined), reload: vi.fn(async () => undefined),
    reindex: vi.fn(async () => undefined), givePrimaryOwnIdentity: vi.fn(async () => undefined), ...overrides,
  }
  registerVaultActions(actions, handlers)
  return { actions, handlers, notify }
}

describe('vault actions', () => {
  it('each id reaches its one handler with its arguments', async () => {
    const { actions, handlers } = setup()
    expect(await chooseVaultAction(actions)).toEqual({ done: true })
    expect(await openVaultPathAction(actions, '/vault/b', { knownVaultId: 'vault_b' })).toEqual({ done: true })
    expect(await openVaultPathAction(actions, '/vault/c')).toEqual({ done: true })
    await reloadVaultAction(actions)
    await reindexVaultAction(actions)
    await givePrimaryOwnIdentityAction(actions)
    expect(handlers.choose).toHaveBeenCalledTimes(1)
    expect(handlers.openPath).toHaveBeenNthCalledWith(1, '/vault/b', { knownVaultId: 'vault_b' })
    expect(handlers.openPath).toHaveBeenNthCalledWith(2, '/vault/c', undefined)
    expect(handlers.reload).toHaveBeenCalledTimes(1)
    expect(handlers.reindex).toHaveBeenCalledTimes(1)
    expect(handlers.givePrimaryOwnIdentity).toHaveBeenCalledTimes(1)
  })

  it('a refused switch is told as a value, not thrown or notified (STORE-4)', async () => {
    const refusal = new VaultSwitchRefusedError('An open panel has changes that can\'t be saved yet.')
    const { actions, notify } = setup({ openPath: async () => { throw refusal }, choose: async () => { throw refusal } })
    expect(await openVaultPathAction(actions, '/other')).toEqual({ done: false, refusal: refusal.message })
    expect(await chooseVaultAction(actions)).toEqual({ done: false, refusal: refusal.message })
    expect(notify).not.toHaveBeenCalled()
  })

  it('any other failure notifies once and the switch is not done (UI-4)', async () => {
    const { actions, notify } = setup({ openPath: async () => { throw new Error('disk gone') }, reindex: async () => { throw new Error('index busy') } })
    expect(await openVaultPathAction(actions, '/other')).toEqual({ done: false })
    await reindexVaultAction(actions)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('a second owner of a vault id throws', () => {
    const { actions, handlers } = setup()
    expect(() => registerVaultActions(actions, handlers)).toThrow(/already has an owner/)
  })
})
