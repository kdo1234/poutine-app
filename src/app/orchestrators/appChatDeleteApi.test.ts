import { describe, expect, it, vi } from 'vitest'

const confirmDestructiveAction = vi.hoisted(() => vi.fn(async () => true))
const chatDeleteConfirmation = vi.hoisted(() => vi.fn(async (label: string, vaultPath: string) => ({ title: `Delete ${label}`, message: `Remote Sync notice for ${vaultPath}`, confirmTitle: 'Delete', cancelTitle: 'Cancel' })))
vi.mock('../../platform/confirmDestructive', () => ({ confirmDestructiveAction }))
vi.mock('../../services/remoteSyncConfig', () => ({ chatDeleteConfirmation }))

import { appChatDeleteApi } from './chatDeleteOrchestrator'

/**
 * Every chat delete site (the workspace overlay menu, the active chat panel, the assistant chat
 * chrome) calls `useChatDelete().confirmAndDelete`, and the app's api builds the confirm from
 * `chatDeleteConfirmation` (the Remote Sync history notice, PV6). This pins that one owner.
 */
describe('the app chat delete confirm (D5, PV6)', () => {
  it('shows the Remote Sync notice built by chatDeleteConfirmation for the label and vault', async () => {
    const runDeleteSet = vi.fn(async () => true)
    const api = appChatDeleteApi({
      vaultPath: '/vault-x',
      gatePorts: () => ({ settleWrites: async () => {}, indexCaughtUp: async () => true, blockingRefs: async () => [], readLinker: async () => ({ status: 'absent' }), otherHolders: async () => [] }),
      runDeleteSet,
      archiveTargets: async () => {},
      openObject: () => {},
      releaseChatOwned: async () => {},
    })
    const deleted = await api.confirmAndDelete(['chat_260601_120000_0a0a'], 'chat')
    expect(chatDeleteConfirmation).toHaveBeenCalledWith('chat', '/vault-x')
    expect(confirmDestructiveAction).toHaveBeenCalledWith(expect.objectContaining({ message: 'Remote Sync notice for /vault-x' }))
    expect(deleted).toEqual(['chat_260601_120000_0a0a'])
    expect(runDeleteSet).toHaveBeenCalledOnce()
  })
})
