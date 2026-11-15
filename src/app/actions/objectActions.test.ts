import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteTestVault } from '../../test/deleteTestVault'
import { noteRecordFixture } from '../../test/recordFixtures'
import { resetAppNoticesForTest } from '../appNoticeStore'
import { runDeleteOperation, type DeleteOperationEntry } from '../objectDeleteOperation'
import { recordDeleteOperation, undoLastDeleteOperation, type DeleteUndoDeps } from '../objectDeleteUndoActions'
import { objectActionSpies } from '../../test/objectActions.testkit'
import { createActionRegistry } from './actionRegistry'
import { createObjectAction, deleteObjectNow, objectActionTarget, openObjectAction, registerObjectActions, registerObjectCreateAction, runObjectAction } from './objectActions'

type Vault = Awaited<ReturnType<typeof deleteTestVault>>
let vault: Vault
beforeEach(async () => {
  vault = await deleteTestVault()
  resetAppNoticesForTest()
})
afterEach(() => vault.cleanup())

describe('object actions', () => {
  it('delete then undo through the registry restores the object (data integrity)', async () => {
    await vault.put('note', noteRecordFixture({ id: 'note_a' }))
    let entries: DeleteOperationEntry[] = []
    const undoDeps: DeleteUndoDeps = { ports: vault.operationPorts, vaultPath: vault.root, entries: () => entries, setEntries: (next) => { entries = next }, setRecoveryMessage: vi.fn() }
    const actions = createActionRegistry()
    const spies = objectActionSpies()
    registerObjectActions(actions, {
      ...spies,
      deleteNow: async () => {
        const result = await runDeleteOperation(vault.operationPorts, { title: 'note_a', members: [vault.member('note', 'note_a')] })
        if (!result.ok) throw new Error(result.error)
        await recordDeleteOperation(undoDeps, result.entry)
        return 'deleted'
      },
      undoDelete: () => undoLastDeleteOperation(undoDeps),
    })
    expect(await deleteObjectNow(actions, 'note', 'note_a', 'vault_a')).toBe('deleted')
    expect(await vault.exists('note/note_a.md')).toBe(false)
    expect((await runObjectAction(actions, 'object.undo-delete', { kind: 'none' })).status).toBe('ran')
    expect(await vault.exists('note/note_a.md')).toBe(true)
  })

  it('a failed delete notifies once, deletes nothing and reads as cancelled', async () => {
    const spies = objectActionSpies()
    const actions = createActionRegistry({ notify: spies.notify })
    const deleteRun = vi.fn()
    registerObjectActions(actions, { ...spies, deleteNow: async () => { throw new Error('disk full') }, deleteBinding: () => ({ run: deleteRun }) })
    expect(await deleteObjectNow(actions, 'note', 'note_a', 'vault_a')).toBe('cancelled')
    expect(spies.notify).toHaveBeenCalledTimes(1)
    expect(deleteRun).not.toHaveBeenCalled()
  })

  it('keys every action by the target object and its vault', async () => {
    const spies = objectActionSpies()
    await runObjectAction(spies.navActions, 'object.open', objectActionTarget('task', 'task_1', 'vault_b'), { mode: 'new-group' })
    expect(spies.open).toHaveBeenCalledWith({ kind: 'task', id: 'task_1', vaultId: 'vault_b', mode: 'new-group' })
    await runObjectAction(spies.navActions, 'object.task-done', objectActionTarget('task', 'task_1', 'vault_b'))
    expect(spies.markTaskDone).toHaveBeenCalledWith('task_1')
    expect(spies.navActions.bindingFor('object.delete', objectActionTarget('note', 'note_1', 'vault_b'))?.run).toBe(spies.deleteRun)
    expect(spies.deleteBinding).toHaveBeenCalledWith('note', 'note_1')
  })

  it('does not apply to a target without an object kind, or a target that names no object', async () => {
    const spies = objectActionSpies()
    expect((await runObjectAction(spies.navActions, 'object.delete-now', { kind: 'object', objectId: 'x', vaultId: 'v' })).status).toBe('not-applicable')
    expect((await runObjectAction(spies.navActions, 'object.task-done', { kind: 'none' })).status).toBe('not-applicable')
    expect(spies.deleteNow).not.toHaveBeenCalled()
    expect(spies.markTaskDone).not.toHaveBeenCalled()
  })

  describe('openObjectAction (panel links, list rows, search results, chat references)', () => {
    it.each([
      ['a list row of a kind with its mode', { kind: 'task', id: 'task_1', mode: 'new-group' }, undefined, { kind: 'task', id: 'task_1', mode: 'new-group' }],
      ['a panel link with the click mode as the second argument', { kind: 'note', id: 'note_1' }, 'same-group', { kind: 'note', id: 'note_1', mode: 'same-group' }],
      ['a search result naming its vault', { kind: 'person', id: 'person_1', vaultId: 'vault_b' }, undefined, { kind: 'person', id: 'person_1', vaultId: 'vault_b' }],
      ['a chat reference to a chat', { kind: 'chat', id: 'chat_1' }, undefined, { kind: 'chat', id: 'chat_1' }],
      ['a day', { kind: 'day', id: 'day:2026-05-25' }, undefined, { kind: 'day', id: 'day:2026-05-25' }],
      ['a bare id of no stated kind', 'task_1', 'new-group', { id: 'task_1', mode: 'new-group' }],
      ['Show in note with its line', { kind: 'note', id: 'note_1', highlightLine: 0 }, undefined, { kind: 'note', id: 'note_1', highlightLine: 0 }],
    ] as const)('opens %s through object.open', (_name, request, mode, expected) => {
      const spies = objectActionSpies()
      openObjectAction(spies.navActions, request as never, mode)
      expect(spies.open).toHaveBeenCalledWith(expected)
    })

    it('notifies once when the open fails and never rejects', async () => {
      const spies = objectActionSpies()
      const actions = createActionRegistry({ notify: spies.notify })
      registerObjectActions(actions, { ...spies, open: () => { throw new Error('no panel') } })
      openObjectAction(actions, { kind: 'task', id: 'task_1' })
      await vi.waitFor(() => expect(spies.notify).toHaveBeenCalledTimes(1))
    })
  })
})

describe('object.create', () => {
  it('creates an object of the named kind with its options and notifies once when it fails', async () => {
    const notify = vi.fn()
    const actions = createActionRegistry({ notify })
    const create = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no vault'))
    registerObjectCreateAction(actions, create)
    await createObjectAction(actions, 'task', { dueDate: '2026-05-30' })
    expect(create).toHaveBeenCalledWith('task', { dueDate: '2026-05-30' })
    const outcome = await createObjectAction(actions, 'note')
    expect(outcome).toMatchObject({ status: 'failed' })
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
