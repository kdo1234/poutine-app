// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { withChatWriteLocks } from '../services/chatVault'
import { deleteTestVault } from '../test/deleteTestVault'
import { noteRecordFixture } from '../test/recordFixtures'
import { runDeleteSet, type DeleteOperationRunnerDeps } from './deleteOperationRunner'
import { undoDeleteOperation, type DeleteOperationEntry, type DeleteOperationPorts } from './objectDeleteOperation'

type Vault = Awaited<ReturnType<typeof deleteTestVault>>
let vault: Vault
beforeEach(async () => { vault = await deleteTestVault() })
afterEach(() => vault.cleanup())

const chatId = 'chat_260601_120000_0a0a'

function depsFor(ports: DeleteOperationPorts = vault.operationPorts) {
  const recorded: DeleteOperationEntry[] = []
  const deps: DeleteOperationRunnerDeps = {
    vaultPath: vault.root,
    ports,
    markDeleting: vi.fn(),
    unmarkDeleting: vi.fn(),
    afterDelete: vi.fn(),
    recordEntry: (entry) => { recorded.push(entry) },
    showFailed: vi.fn(),
  }
  return { deps, recorded }
}

describe('the delete operation runner', () => {
  it('a chat with its attachments deletes in one job and one undo restores all', async () => {
    const attachment = createBlankObjectRecord('source', { id: 'source_one', name: 'a', originalFileName: 'a.bin', chatId })
    await vault.put('source', attachment)
    await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'], messageText: 'hi' })
    const before = await vault.snapshot()
    const batches = vi.spyOn(vault.operationPorts, 'batch')
    const { deps, recorded } = depsFor()

    const landed = await runDeleteSet(deps, 'chat "Chat"', [{ kind: 'chat', id: chatId, title: 'Chat' }, { kind: 'source', id: 'source_one', title: 'a' }])

    expect(landed).toBe(true)
    expect(Object.keys(await vault.snapshot()).filter((path) => !path.startsWith('project/'))).toEqual([])
    expect(recorded).toHaveLength(1)
    expect(deps.afterDelete).toHaveBeenCalledTimes(2)
    expect(batches.mock.calls.filter(([ops]) => ops.some((op) => op.type === 'move')).length).toBe(1)
    expect(await undoDeleteOperation(vault.operationPorts, recorded[0]!)).toMatchObject({ restored: 2, entry: null })
    expect(await vault.snapshot()).toEqual(before)
  })

  it('markDeleting is undone when the batch fails', async () => {
    await vault.put('note', noteRecordFixture({ id: 'note_a' }), noteRecordFixture({ id: 'note_b' }))
    const before = await vault.snapshot()
    vault.state.failOn = (op) => op.type === 'move' && op.from === 'note/note_b.md'
    const { deps, recorded } = depsFor()
    const set = [{ kind: 'note', id: 'note_a', title: 'a' }, { kind: 'note', id: 'note_b', title: 'b' }]

    expect(await runDeleteSet(deps, 'two notes', set)).toBe(false)

    expect(deps.markDeleting).toHaveBeenCalledTimes(2)
    expect(deps.unmarkDeleting).toHaveBeenCalledTimes(2)
    expect(deps.afterDelete).not.toHaveBeenCalled()
    expect(deps.showFailed).toHaveBeenCalledWith(expect.stringContaining('Unable to delete two notes'))
    expect(recorded).toEqual([])
    expect(await vault.snapshot()).toEqual(before)
  })

  it('a message arriving during the delete waits for the lock', async () => {
    await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: [], messageText: 'hi' })
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let batchStarted!: () => void
    const started = new Promise<void>((resolve) => { batchStarted = resolve })
    const ports: DeleteOperationPorts = {
      ...vault.operationPorts,
      batch: async (ops) => { batchStarted(); await held; const result = await vault.operationPorts.batch(ops); order.push('moved'); return result },
    }
    const { deps } = depsFor(ports)
    const order: string[] = []

    const deleting = runDeleteSet(deps, 'chat "Chat"', [{ kind: 'chat', id: chatId, title: 'Chat' }])
    await started
    const message = withChatWriteLocks(vault.root, [chatId], async () => { order.push('message') })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(order).toEqual([])
    release()

    expect(await deleting).toBe(true)
    await message
    expect(order).toEqual(['moved', 'message'])
  })
})
