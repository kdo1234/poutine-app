import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletedObjectUndoNoticeKey } from '../domain/appNotices'
import { deleteTestVault } from '../test/deleteTestVault'
import { noteRecordFixture } from '../test/recordFixtures'
import { resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { deleteOperationBound, runDeleteOperation, type DeleteOperationEntry, type DeleteUndoResult } from './objectDeleteOperation'
import { claimNoteCheckboxProjection } from './noteCheckboxProjection'
import { recordDeleteOperation, undoLastDeleteOperation, undoMessage, watchDeletedObjectUndoVault, type DeleteUndoDeps } from './objectDeleteUndoActions'

type Vault = Awaited<ReturnType<typeof deleteTestVault>>
let vault: Vault
beforeEach(async () => {
  vault = await deleteTestVault()
  resetAppNoticesForTest()
})
afterEach(() => vault.cleanup())

async function deleteNotes(ids: readonly string[], title = ids[0] ?? ''): Promise<DeleteOperationEntry> {
  await vault.put('note', ...ids.map((id) => noteRecordFixture({ id })))
  const result = await runDeleteOperation(vault.operationPorts, { title, members: ids.map((id) => vault.member('note', id)) })
  if (!result.ok) throw new Error(result.error)
  return result.entry
}

function depsFor(initial: DeleteOperationEntry[] = []) {
  let list = initial
  const deps: DeleteUndoDeps = {
    ports: vault.operationPorts,
    vaultPath: vault.root,
    entries: () => list,
    setEntries: (next) => { list = next },
    setRecoveryMessage: vi.fn(),
  }
  return { deps, list: () => list }
}

const noticeKeys = () => renderHook(() => useAppNotices())

describe('the delete undo list', () => {
  it('the 21st operation purges the oldest', async () => {
    const entries = []
    for (let index = 0; index < deleteOperationBound + 1; index += 1) entries.push(await deleteNotes([`note_n${index}`]))
    const { deps, list } = depsFor()
    for (const entry of entries) await recordDeleteOperation(deps, entry)
    expect(list()).toHaveLength(deleteOperationBound)
    expect(list()[0]?.manifest.members[0]?.id).toBe(`note_n${deleteOperationBound}`)
    expect(list().some((entry) => entry.manifest.members[0]?.id === 'note_n0')).toBe(false)
    expect((await vault.trashFolders()).length).toBe(deleteOperationBound)
  })

  it('undoMessage says Restored 498 of 500', () => {
    const failed = Array.from({ length: 2 }, (_, index) => ({ kind: 'note', id: `note_${index}`, title: 'x', files: [], assets: [] })) as unknown as DeleteUndoResult['failed']
    expect(undoMessage({ restored: 498, alreadyBack: 0, failed } as DeleteUndoResult, 'pair')).toBe("Restored 498 of 500. 2 items couldn't be restored.")
  })

  it('after a restart the list has one entry per operation and shows no toast', async () => {
    await deleteNotes(['note_a'])
    await deleteNotes(['note_b', 'note_c'], 'two')
    resetAppNoticesForTest()
    const notices = noticeKeys()
    const store = vi.fn()
    act(() => { watchDeletedObjectUndoVault(vault.root, true, vault.operationPorts, () => [], store) })
    await waitFor(() => expect(store).toHaveBeenLastCalledWith([expect.anything(), expect.anything()]))
    const loaded = store.mock.lastCall![0] as DeleteOperationEntry[]
    expect(loaded).toHaveLength(2)
    expect(loaded.map((entry) => entry.manifest.members.length).sort()).toEqual([1, 2])
    expect(notices.result.current.map((notice) => notice.key)).not.toContain(deletedObjectUndoNoticeKey)
  })

  it('clears a stale Deleted toast when the list read back is empty (a vault switch)', async () => {
    const entry = await deleteNotes(['note_stale'])
    const notices = noticeKeys()
    const { deps } = depsFor()
    await recordDeleteOperation(deps, entry)
    expect(notices.result.current.map((notice) => notice.key)).toContain(deletedObjectUndoNoticeKey)
    const store = vi.fn()
    act(() => { watchDeletedObjectUndoVault('/vaults/other', false, vault.operationPorts, () => [], store) })
    expect(store).toHaveBeenCalledWith([])
    expect(notices.result.current.map((notice) => notice.key)).not.toContain(deletedObjectUndoNoticeKey)
  })

  it('an editor open on a note shows its restored body after the delete is undone, and a closed one is left alone', async () => {
    const entry = await deleteNotes(['note_open', 'note_closed'])
    const rewriter = vi.fn()
    const closed = vi.fn()
    const release = claimNoteCheckboxProjection(vault.root, 'note_open', rewriter)
    const releaseClosed = claimNoteCheckboxProjection(vault.root, 'note_closed', closed)
    releaseClosed()
    const { deps } = depsFor([entry])
    await undoLastDeleteOperation(deps)
    release()
    expect(rewriter).toHaveBeenCalledTimes(1)
    expect(closed).not.toHaveBeenCalled()
  })

  it('undo of the newest leaves the next one on the toast', async () => {
    const older = await deleteNotes(['note_old'], 'Older note')
    const newer = await deleteNotes(['note_new'], 'Newer note')
    const notices = noticeKeys()
    const { deps, list } = depsFor([newer, older])
    await undoLastDeleteOperation(deps)
    expect(list().map((entry) => entry.manifest.members[0]?.id)).toEqual(['note_old'])
    expect(await vault.exists('note/note_new.md')).toBe(true)
    const toast = notices.result.current.find((notice) => notice.key === deletedObjectUndoNoticeKey)
    expect(toast?.message).toBe('"note_old" was deleted.')
  })

  it('reports when there is no deleted object to restore', async () => {
    const { deps } = depsFor()
    await undoLastDeleteOperation(deps)
    expect(deps.setRecoveryMessage).toHaveBeenCalledWith('No deleted object to restore.')
  })
})
