import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { vaultPathForObject } from '../domain/objectSchemas'
import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import { noteRecordFixture } from '../test/recordFixtures'
import { deleteTestVault } from '../test/deleteTestVault'
import type { RunDeleteSet } from './deleteOperationRunner'
import { removeJustCreated, removeObjects, type ObjectRemoveDeps } from './objectRemove'
import { pendingSavesSettled } from './pendingSaves'
import { scriptBlockedDialog } from '../test/blockedDialogScript'
import { deleteUnknownMessage, singleDeleteLabel } from '../domain/deleteWording'

type Vault = Awaited<ReturnType<typeof deleteTestVault>>
let vault: Vault
beforeEach(async () => { vault = await deleteTestVault() })
afterEach(() => vault.cleanup())

let script: ReturnType<typeof scriptBlockedDialog>
beforeEach(() => { script = scriptBlockedDialog() })
afterEach(() => script.stop())

const link = (id: string) => `see [x](poutine://object/${id})`
const idFor = (kind: ObjectKind) => `${kind}_target`
const chatId = 'chat_260601_120000_0a0a'

function depsFor(overrides: Partial<ObjectRemoveDeps> = {}) {
  const runDeleteSet = vi.fn<RunDeleteSet>(async () => true)
  const deps = {
    workspaceReady: () => true,
    gatePorts: () => vault.gatePorts,
    confirmDelete: vi.fn(async () => true),
    showMessage: vi.fn(),
    runDelete: runDeleteSet,
    archiveTargets: vi.fn(async () => {}),
    openObject: vi.fn(),
    ...overrides,
  } satisfies ObjectRemoveDeps
  return deps
}

describe('removeObjects: the one delete', () => {
  it.each(objectKinds)('every kind goes through the gate: %s', async (kind) => {
    await vault.put(kind, createBlankObjectRecord(kind, { id: idFor(kind), name: 'T', firstName: 'T', title: 'T', originalFileName: 'a.bin', front: 'T', slug: 't', date: '2026-11-02', packId: 'pack' } as never))
    await vault.put('note', noteRecordFixture({ id: 'note_linker', body: link(idFor(kind)) }))
    const deps = depsFor()
    const outcome = await removeObjects(deps, [{ kind, id: idFor(kind), title: 'Target' }], singleDeleteLabel(kind, 'Target'))
    expect(outcome).toBe('cancelled')
    expect(deps.runDelete).not.toHaveBeenCalled()
    expect(deps.confirmDelete).not.toHaveBeenCalled()
    expect(script.seen).toHaveLength(1)
    expect(script.seen[0]?.message).toContain('1 note links to it')
  })

  it('a delete held after the confirm holds quit until it settles, and an open confirm does not', async () => {
    const target = createBlankObjectRecord('task', { id: 'task_alone', name: 'Alone' } as never)
    await vault.put('task', target)
    let answer: (value: boolean) => void = () => undefined
    let finish: (value: boolean) => void = () => undefined
    const deps = depsFor({
      confirmDelete: vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve })),
      runDelete: vi.fn<RunDeleteSet>(() => new Promise<boolean>((resolve) => { finish = resolve })),
    })
    const outcome = removeObjects(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"')
    await vi.waitFor(() => expect(deps.confirmDelete).toHaveBeenCalled())
    await pendingSavesSettled()   // the dialog is open and nothing is written: quit does not wait for the user
    answer(true)
    await vi.waitFor(() => expect(deps.runDelete).toHaveBeenCalled())
    let settled = false
    void pendingSavesSettled().then(() => { settled = true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    finish(true)
    expect(await outcome).toBe('deleted')
    await pendingSavesSettled()
  })

  it('clear asks, then deletes once with one batch', async () => {
    const target = createBlankObjectRecord('task', { id: 'task_alone', name: 'Alone' } as never)
    await vault.put('task', target)
    const deps = depsFor()
    const outcome = await removeObjects(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"')
    expect(outcome).toBe('deleted')
    expect(deps.confirmDelete).toHaveBeenCalledWith('task "Alone"')
    expect(deps.runDelete).toHaveBeenCalledTimes(1)
    expect(deps.runDelete).toHaveBeenCalledWith('task "Alone"', [{ kind: 'task', id: 'task_alone', title: 'Alone' }])
  })

  it('a declined confirm deletes nothing', async () => {
    await vault.put('task', createBlankObjectRecord('task', { id: 'task_alone', name: 'Alone' } as never))
    const deps = depsFor({ confirmDelete: vi.fn(async () => false) })
    expect(await removeObjects(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"')).toBe('cancelled')
    expect(deps.runDelete).not.toHaveBeenCalled()
  })

  it('unknown refuses with the indexing message', async () => {
    await vault.put('task', createBlankObjectRecord('task', { id: 'task_alone', name: 'Alone' } as never))
    const deps = depsFor({ gatePorts: () => ({ ...vault.gatePorts, indexCaughtUp: async () => false }) })
    expect(await removeObjects(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"')).toBe('unknown')
    expect(deps.showMessage).toHaveBeenCalledWith(deleteUnknownMessage)
    expect(deps.runDelete).not.toHaveBeenCalled()
  })

  it('confirm false skips the confirm, not the check', async () => {
    await vault.put('task', createBlankObjectRecord('task', { id: 'task_target', name: 'Target' } as never))
    await vault.put('task', createBlankObjectRecord('task', { id: 'task_alone', name: 'Alone' } as never))
    await vault.put('note', noteRecordFixture({ id: 'note_linker', taskId: 'task_target' }))
    const deps = depsFor()
    expect(await removeObjects(deps, [{ kind: 'task', id: 'task_target', title: 'Target' }], 'task "Target"', { confirm: false })).toBe('cancelled')
    expect(script.seen).toHaveLength(1)
    expect(await removeObjects(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"', { confirm: false })).toBe('deleted')
    expect(deps.confirmDelete).not.toHaveBeenCalled()
    expect(deps.runDelete).toHaveBeenCalledTimes(1)
  })

  it('a failed delete operation is the failed outcome', async () => {
    await vault.put('task', createBlankObjectRecord('task', { id: 'task_alone', name: 'Alone' } as never))
    const deps = depsFor({ runDelete: vi.fn(async () => false) })
    expect(await removeObjects(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"')).toBe('failed')
  })

  it('names the kind in lower case and the title in quotes', () => {
    expect(singleDeleteLabel('task', 'Pay rent')).toBe('task "Pay rent"')
  })

  describe('a chat source (R11)', () => {
    const attachment = createBlankObjectRecord('source', { id: 'source_one', name: 'one', originalFileName: 'a.bin', chatId } as never)
    beforeEach(async () => {
      await vault.put('source', attachment)
      await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'] })
    })

    it('deletes alone, with no write to the chat\'s files', async () => {
      const chatFiles = async () => {
        const all = await vault.snapshot()
        return Object.fromEntries(Object.entries(all).filter(([path]) => path.includes(chatId)))
      }
      const before = await chatFiles()
      expect(Object.keys(before).length).toBeGreaterThan(0)
      const deps = depsFor()
      expect(await removeObjects(deps, [{ kind: 'source', id: 'source_one', title: 'one' }], 'source "one"')).toBe('deleted')
      expect(await chatFiles()).toEqual(before)
      expect(deps.runDelete).toHaveBeenCalledWith('source "one"', [{ kind: 'source', id: 'source_one', title: 'one' }])
    })

    it('a note embedding that source blocks it, naming what links it', async () => {
      await vault.put('note', noteRecordFixture({ id: 'note_embeds', body: link('source_one') }))
      const deps = depsFor()
      expect(await removeObjects(deps, [{ kind: 'source', id: 'source_one', title: 'one' }], 'source "one"')).toBe('cancelled')
      expect(script.seen[0]?.message).toContain('1 note links to it')
    })
  })
})

describe('removeJustCreated: the promote rollback', () => {
  it('removes the parent and its subtasks in one batch, with no check and no undo entry', async () => {
    await vault.put('task', createBlankObjectRecord('task', { id: 'task_parent', name: 'P' } as never), createBlankObjectRecord('task', { id: 'task_sub', name: 'S', parentTaskId: 'task_parent' } as never))
    const marks: string[] = []
    const deps = {
      ports: vault.operationPorts,
      markDeleting: (target: { id: string }) => { marks.push(`mark ${target.id}`) },
      unmarkDeleting: (target: { id: string }) => { marks.push(`unmark ${target.id}`) },
      afterDelete: (target: { id: string }) => { marks.push(`after ${target.id}`) },
    }
    const paths = ['task_parent', 'task_sub'].map((id) => vaultPathForObject('task', id))
    expect(await Promise.all(paths.map((path) => vault.exists(path)))).toEqual([true, true])
    vault.state.jobs = 0
    expect(await removeJustCreated(deps, 'task', ['task_parent', 'task_sub'])).toEqual({ ok: true })
    expect(vault.state.jobs).toBe(1)
    expect(await Promise.all(paths.map((path) => vault.exists(path)))).toEqual([false, false])
    expect(marks).toEqual(['mark task_parent', 'mark task_sub', 'after task_parent', 'after task_sub'])
    expect(await vault.trashFolders()).toEqual([])
  })

  it('a failed batch puts the marks back and reports the error', async () => {
    await vault.put('task', createBlankObjectRecord('task', { id: 'task_parent', name: 'P' } as never))
    vault.state.failOn = () => true
    const marks: string[] = []
    const result = await removeJustCreated({ ports: vault.operationPorts, markDeleting: () => {}, unmarkDeleting: (target) => { marks.push(target.id) }, afterDelete: () => {} }, 'task', ['task_parent'])
    expect(result.ok).toBe(false)
    expect(marks).toEqual(['task_parent'])
  })
})
