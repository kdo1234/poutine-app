// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { DeleteGatePorts } from '../deleteGate'
import { scriptBlockedDialog } from '../../test/blockedDialogScript'
import type { PairedDeviceAnswer } from '../pairedDeviceAnswer'
import { makeChatDeleteApi } from './chatDeleteOrchestrator'

const chatId = 'chat_260601_120000_0a0a'
const attachmentId = 'source_link0001'
const sharedId = 'source_shared01'

/** A vault where the chat owns one source (and a second one a note also uses, with `shared`) and `blockers` notes link to the chat. */
function harness(blockers = 0, caughtUp = true, device: { locked?: { deviceId: string; deviceName: string } | null; paired?: PairedDeviceAnswer } = {}, shared = false) {
  const gone = new Set<string>()
  const owned = shared ? [attachmentId, sharedId] : [attachmentId]
  const gatePorts: DeleteGatePorts = {
    settleWrites: async () => {},
    indexCaughtUp: async () => caughtUp,
    blockingRefs: async (ids) => [
      ...(ids.includes(chatId)
        ? [
            ...owned.map((id) => ({ fromKind: 'source', fromId: id, toId: chatId })),
            ...Array.from({ length: blockers }, (_, index) => ({ fromKind: 'note', fromId: `note_cites${index}`, toId: chatId })),
          ]
        : []),
      ...(shared && ids.includes(sharedId) ? [{ fromKind: 'note', fromId: 'note_uses', toId: sharedId }] : []),
    ],
    readLinker: async (kind, id) => gone.has(id)
      ? { status: 'absent' }
      : kind === 'source'
        ? { status: 'present', title: id, archived: false, chatId }
        : { status: 'present', title: 'Plan', archived: false },
    otherHolders: async () => [],
  }
  const runDeleteSet = vi.fn(async (_title: string, set: ReadonlyArray<{ id: string }>) => { set.forEach((member) => gone.add(member.id)); return true })
  const releaseChatOwned = vi.fn(async () => {})
  const confirm = vi.fn(async () => true)
  const publishNotice = vi.fn()
  const api = makeChatDeleteApi({
    vaultPath: '/vault',
    gatePorts: () => gatePorts,
    runDeleteSet,
    confirm,
    publishNotice,
    lockReason: async () => device.locked ?? null,
    pairedDevices: async () => device.paired ?? { known: true, deviceIds: new Set<string>() },
    archiveTargets: async () => {},
    openObject: () => {},
    releaseChatOwned,
    confirmationFor: async (label) => ({ title: `Delete ${label}`, message: 'This cannot be undone.', confirmTitle: 'Delete', cancelTitle: 'Cancel' }),
  })
  return { api, runDeleteSet, confirm, publishNotice, releaseChatOwned }
}

describe('the chat delete owner (D5)', () => {
  it('confirms, then deletes the chat with the objects selected with it as one operation', async () => {
    const { api, runDeleteSet, confirm } = harness()
    const deleted = await api.confirmAndDelete([chatId], 'chat', [{ kind: 'note', id: 'note_with', title: 'With' }])
    expect(deleted).toEqual([chatId])
    expect(confirm).toHaveBeenCalledOnce()
    expect(runDeleteSet).toHaveBeenCalledOnce()
    const [label, set] = runDeleteSet.mock.calls[0] as unknown as [string, Array<{ kind: string; id: string; title: string }>]
    expect(label).toBe('chat')
    expect(set.map((member) => member.id)).toEqual(expect.arrayContaining([chatId, attachmentId, 'note_with']))
    expect(set.find((member) => member.id === 'note_with')?.title).toBe('With')
  })

  it('deletes a source the chat owns and nothing else uses, and releases no one (D5, unreferenced)', async () => {
    const { api, runDeleteSet, releaseChatOwned } = harness()
    expect(await api.deleteChat(chatId)).toBe(true)
    const [, set] = runDeleteSet.mock.calls[0] as unknown as [string, Array<{ id: string }>]
    expect(set.map((member) => member.id).sort()).toEqual([attachmentId, chatId].sort())
    expect(releaseChatOwned).not.toHaveBeenCalled()
  })

  it('keeps a source another object references: it is not in the delete set and only loses its chat (D5, referenced elsewhere)', async () => {
    const { api, runDeleteSet, releaseChatOwned } = harness(0, true, {}, true)
    expect(await api.deleteChat(chatId)).toBe(true)
    const [, set] = runDeleteSet.mock.calls[0] as unknown as [string, Array<{ id: string }>]
    expect(set.map((member) => member.id).sort()).toEqual([attachmentId, chatId].sort())
    expect(releaseChatOwned.mock.calls).toEqual([[sharedId]])
  })

  it('releases nothing when the delete is cancelled', async () => {
    const { api, confirm, releaseChatOwned } = harness(0, true, {}, true)
    confirm.mockResolvedValueOnce(false)
    expect(await api.confirmAndDelete([chatId], 'chat')).toEqual([])
    expect(releaseChatOwned).not.toHaveBeenCalled()
  })

  it('deletes nothing when the person cancels', async () => {
    const { api, runDeleteSet, confirm } = harness()
    confirm.mockResolvedValueOnce(false)
    expect(await api.confirmAndDelete([chatId], 'chat')).toEqual([])
    expect(runDeleteSet).not.toHaveBeenCalled()
  })

  it('deleteChat deletes one confirmed chat without asking again, and reports a failed delete', async () => {
    const { api, runDeleteSet, confirm } = harness()
    expect(await api.deleteChat(chatId)).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    runDeleteSet.mockResolvedValueOnce(false)
    expect(await api.deleteChat(chatId)).toBe(false)
    expect(await api.confirmAndDelete([], 'chat')).toEqual([])
  })

  it('a chat with a blocking note opens the blocked dialog, nothing deleted', async () => {
    const { api, runDeleteSet, confirm } = harness(1)
    const script = scriptBlockedDialog()
    expect(await api.confirmAndDelete([chatId], 'chat')).toEqual([])
    expect(await api.deleteChat(chatId)).toBe(false)
    script.stop()
    expect(confirm).not.toHaveBeenCalled()
    expect(runDeleteSet).not.toHaveBeenCalled()
    expect(script.seen.map((request) => request.message)).toEqual(Array(2).fill("Can't delete chat: 1 note links to it."))
  })

  it('an unreadable index publishes the unable-to-delete notice', async () => {
    const { api, runDeleteSet, publishNotice } = harness(1, false)
    expect(await api.deleteChat(chatId)).toBe(false)
    expect(runDeleteSet).not.toHaveBeenCalled()
    expect(publishNotice).toHaveBeenCalledWith(expect.objectContaining({ key: 'chat-delete-blocked', title: 'Unable to delete' }))
  })
})

describe('deleting a chat another device started', () => {
  const other = { deviceId: 'device_other', deviceName: 'Other Mac' }

  it('own chat goes through the check with its confirm', async () => {
    const { api, runDeleteSet, confirm } = harness()
    expect(await api.confirmAndDelete([chatId], 'chat')).toEqual([chatId])
    expect(confirm).toHaveBeenCalledOnce()
    expect(runDeleteSet).toHaveBeenCalledOnce()
  })

  it('foreign, list unknown: refused, no confirm', async () => {
    const { api, runDeleteSet, confirm, publishNotice } = harness(0, true, { locked: other, paired: { known: false } })
    expect(await api.confirmAndDelete([chatId], 'chat')).toEqual([])
    expect(confirm).not.toHaveBeenCalled()
    expect(runDeleteSet).not.toHaveBeenCalled()
    expect(publishNotice).toHaveBeenCalledWith(expect.objectContaining({ message: "Can't check your paired devices right now." }))
  })

  it('foreign, device listed: refused, names it', async () => {
    const { api, runDeleteSet, confirm, publishNotice } = harness(0, true, { locked: other, paired: { known: true, deviceIds: new Set(['device_other']) } })
    expect(await api.deleteChat(chatId)).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
    expect(runDeleteSet).not.toHaveBeenCalled()
    expect(publishNotice).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Other Mac') }))
  })

  it('foreign, device revoked or absent: confirm names it, and yes deletes with its attachments', async () => {
    const { api, runDeleteSet, confirm } = harness(0, true, { locked: other })
    expect(await api.confirmAndDelete([chatId], 'chat')).toEqual([chatId])
    expect(confirm).toHaveBeenCalledOnce()
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete chat from Other Mac' }))
    const [, set] = runDeleteSet.mock.calls[0] as unknown as [string, Array<{ id: string }>]
    expect(set.map((member) => member.id)).toEqual(expect.arrayContaining([chatId, attachmentId]))
  })

  it('foreign, cancel: nothing', async () => {
    const { api, runDeleteSet, confirm, publishNotice } = harness(0, true, { locked: other })
    confirm.mockResolvedValueOnce(false)
    expect(await api.confirmAndDelete([chatId], 'chat')).toEqual([])
    expect(runDeleteSet).not.toHaveBeenCalled()
    expect(publishNotice).not.toHaveBeenCalled()
  })
})
