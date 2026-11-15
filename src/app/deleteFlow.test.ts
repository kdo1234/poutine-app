import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { noteRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { scriptBlockedDialog } from '../test/blockedDialogScript'
import { deleteTestVault } from '../test/deleteTestVault'
import { deleteBlockedSnapshot, settleDeleteBlocked, type DeleteBlockedChoice, type DeleteBlockedRequest } from './deleteBlockedDialogStore'
import { runDeleteFlow, runDeleteSeriesFlow, type DeleteFlowDeps } from './deleteFlow'
import { seriesBeingDeleted } from '../domain/recurringTaskMaterialization'
import { runDeleteSet, type DeleteOperationRunnerDeps } from './deleteOperationRunner'
import { undoDeleteOperation, type DeleteOperationEntry } from './objectDeleteOperation'

type Vault = Awaited<ReturnType<typeof deleteTestVault>>
let vault: Vault
let script: ReturnType<typeof scriptBlockedDialog>
const entries: DeleteOperationEntry[] = []
beforeEach(async () => {
  vault = await deleteTestVault()
  entries.length = 0
  script = scriptBlockedDialog()
})
afterEach(async () => {
  script.stop()
  settleDeleteBlocked({ action: 'cancel' })
  await vault.cleanup()
})

const link = (id: string) => `see [x](poutine://object/${id})`
const chatId = 'chat_260601_120000_0a0a'

function flowDeps(overrides: Partial<DeleteFlowDeps> = {}) {
  const runnerDeps: DeleteOperationRunnerDeps = {
    vaultPath: vault.root,
    ports: vault.operationPorts,
    markDeleting: () => {},
    unmarkDeleting: () => {},
    afterDelete: () => {},
    recordEntry: (entry) => { entries.push(entry) },
    showFailed: () => {},
  }
  const deps = {
    gatePorts: () => vault.gatePorts,
    confirmDelete: vi.fn(async () => true),
    runDelete: vi.fn((title: string, set: Parameters<DeleteFlowDeps['runDelete']>[1]) => runDeleteSet(runnerDeps, title, set)),
    archiveTargets: vi.fn(async () => {}),
    openObject: vi.fn(),
    showMessage: vi.fn(),
    ...overrides,
  } satisfies DeleteFlowDeps
  return deps
}

const routine = { kind: 'routine', id: 'routine_daily', title: 'Daily' }
async function putRoutineWithReports() {
  await vault.put('routine', createBlankObjectRecord('routine', { id: 'routine_daily', name: 'Daily' }))
  await vault.put(
    'report',
    createBlankObjectRecord('report', { id: 'report_pinned', routineId: 'routine_daily', pinned: true } as never),
    createBlankObjectRecord('report', { id: 'report_linked', routineId: 'routine_daily' } as never),
    createBlankObjectRecord('report', { id: 'report_plain', routineId: 'routine_daily' } as never),
  )
  await vault.put('note', noteRecordFixture({ id: 'note_about_run', body: link('report_linked') }))
}
const selectAll = (request: DeleteBlockedRequest): DeleteBlockedChoice => ({ action: 'delete', ids: new Set(request.offer?.nodes.keys()) })

describe('the one delete flow', () => {
  it('a clear delete asks once and runs one operation', async () => {
    await vault.put('task', taskRecordFixture({ id: 'task_alone', name: 'Alone' }))
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"')).toBe('deleted')
    expect(deps.confirmDelete).toHaveBeenCalledTimes(1)
    expect(deps.runDelete).toHaveBeenCalledTimes(1)
    expect(script.seen).toHaveLength(0)
  })

  it('confirm false doesn\'t ask', async () => {
    await vault.put('task', taskRecordFixture({ id: 'task_alone', name: 'Alone' }))
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [{ kind: 'task', id: 'task_alone', title: 'Alone' }], 'task "Alone"', { confirm: false })).toBe('deleted')
    expect(deps.confirmDelete).not.toHaveBeenCalled()
  })

  it('blocked shows the message and doesn\'t delete; cancel leaves everything', async () => {
    await putRoutineWithReports()
    const before = await vault.snapshot()
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"')).toBe('cancelled')
    expect(script.seen).toHaveLength(1)
    expect(script.seen[0]?.message).toContain('Can\'t delete routine "Daily"')
    expect(deps.confirmDelete).not.toHaveBeenCalled()
    expect(deps.runDelete).not.toHaveBeenCalled()
    expect(await vault.snapshot()).toEqual(before)
  })

  it('a routine with reports, one pinned, one linked from a note: select all, one job, one undo, all back', async () => {
    await putRoutineWithReports()
    const before = await vault.snapshot()
    script.stop()
    script = scriptBlockedDialog(selectAll)
    const deps = flowDeps()
    vault.state.jobs = 0
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"')).toBe('deleted')
    expect(vault.state.jobs).toBe(1)
    expect(deps.runDelete).toHaveBeenCalledTimes(1)
    expect(entries).toHaveLength(1)
    const after = await vault.snapshot()
    expect(Object.keys(after).filter((path) => /report|routine|note_about_run/u.test(path))).toEqual([])
    const entry = entries[0]
    if (!entry) throw new Error('no undo entry')
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 5, entry: null })
    expect(await vault.snapshot()).toEqual(before)
  })

  it('unchecking the note keeps its report, and that keeps the routine', async () => {
    await putRoutineWithReports()
    script.stop()
    script = scriptBlockedDialog((request, index) => {
      const ids = new Set(request.offer?.nodes.keys())
      ids.delete('note_about_run')
      return index === 0 ? { action: 'delete', ids } : { action: 'cancel' }
    })
    const deps = flowDeps()
    // The dialog would never offer it; the flow's own re-check still refuses what a caller sends.
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"')).toBe('cancelled')
    expect(script.seen.length).toBeGreaterThan(1)
    expect(deps.runDelete).not.toHaveBeenCalled()
  })

  it('a bulk delete of a routine with no reports asks nothing and removes it', async () => {
    await vault.put('routine', createBlankObjectRecord('routine', { id: 'routine_daily', name: 'Daily' }))
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"', { confirm: false })).toBe('deleted')
    expect(deps.confirmDelete).not.toHaveBeenCalled()
    expect(script.seen).toHaveLength(0)
    expect(Object.keys(await vault.snapshot()).filter((path) => /routine/u.test(path))).toEqual([])
  })

  it('a routine whose reports cannot be read is not deleted and the user is told', async () => {
    await putRoutineWithReports()
    const before = await vault.snapshot()
    const ports = { ...vault.gatePorts, blockingRefs: async () => { throw new Error('index unavailable') } }
    const deps = flowDeps({ gatePorts: () => ports })
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"')).toBe('unknown')
    expect(deps.showMessage).toHaveBeenCalledTimes(1)
    expect(deps.runDelete).not.toHaveBeenCalled()
    expect(await vault.snapshot()).toEqual(before)
  })

  it('over 2,000 offers no selection', async () => {
    await putRoutineWithReports()
    const ports = { ...vault.gatePorts }
    // A graph over the cap: every probe of the linkers answers with a fresh batch of notes.
    ports.blockingRefs = async (ids) => ids.includes('routine_daily')
      ? Array.from({ length: 2001 }, (_, index) => ({ fromKind: 'note', fromId: `note_many${index}`, toId: 'routine_daily' }))
      : []
    ports.readLinker = async (_kind, id) => ({ status: 'present', title: id, archived: false })
    await runDeleteFlow(flowDeps({ gatePorts: () => ports }), [routine], 'routine "Daily"')
    expect(script.seen[0]).toMatchObject({ offer: null, overCap: true })
  })

  it('a link added while the dialog is open blocks at commit: the dialog comes back', async () => {
    await putRoutineWithReports()
    script.stop()
    script = scriptBlockedDialog(async (request, index) => {
      if (index > 0) return { action: 'cancel' }
      // Between the choice and the commit a new note links the routine's plain report.
      await vault.put('note', noteRecordFixture({ id: 'note_late', body: link('report_plain') }))
      return selectAll(request)
    })
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"')).toBe('cancelled')
    expect(script.seen).toHaveLength(2)
    expect(script.seen[1]?.linkers.map((linker) => linker.id)).toContain('note_late')
    expect(deps.runDelete).not.toHaveBeenCalled()
  })

  it('archive instead archives the start only; open opens the object and deletes nothing', async () => {
    await putRoutineWithReports()
    script.stop()
    script = scriptBlockedDialog(() => ({ action: 'archive' }))
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"')).toBe('cancelled')
    expect(deps.archiveTargets).toHaveBeenCalledWith([routine])
    script.stop()
    script = scriptBlockedDialog(() => ({ action: 'open', kind: 'note', id: 'note_about_run' }))
    expect(await runDeleteFlow(deps, [routine], 'routine "Daily"')).toBe('cancelled')
    expect(deps.openObject).toHaveBeenCalledWith('note', 'note_about_run')
    expect(deps.runDelete).not.toHaveBeenCalled()
  })

  it('an unreadable linker blocks and can\'t be selected', async () => {
    await putRoutineWithReports()
    const ports = { ...vault.gatePorts, readLinker: async (kind: string, id: string) => id === 'report_linked' ? { status: 'unreadable' as const } : vault.gatePorts.readLinker(kind, id) }
    expect(await runDeleteFlow(flowDeps({ gatePorts: () => ports }), [routine], 'routine "Daily"')).toBe('cancelled')
    const [request] = script.seen
    expect(request?.linkers.find((linker) => linker.id === 'report_linked')).toMatchObject({ unreadable: true })
    expect(request?.offer?.nodes.get('report_linked')?.undeletableReason).toBeTruthy()
  })

  it('a source of a chat deletes through the plain confirm: no dialog, nothing about its chat (R11)', async () => {
    await vault.put('source', createBlankObjectRecord('source', { id: 'source_one', name: 'one', originalFileName: 'a.bin', chatId } as never))
    await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'] })
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [{ kind: 'source', id: 'source_one', title: 'one' }], 'source "one"')).toBe('deleted')
    expect(script.seen).toHaveLength(0)
    expect(deps.confirmDelete).toHaveBeenCalledTimes(1)
    expect(await vault.exists(`chat/${chatId}.json`)).toBe(true)
  })

  it('a note made from the chat blocks it: the chat\'s dialog lists the note, and unchecking it keeps the chat and the source it owns', async () => {
    await vault.put('source', createBlankObjectRecord('source', { id: 'source_one', name: 'one', assetPath: 'assets/source_one/a.bin', chatId } as never))
    await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'] })
    await vault.put('note', noteRecordFixture({ id: 'note_embeds', sourceChatId: chatId } as never))
    script.stop()
    script = scriptBlockedDialog()
    const deps = flowDeps()
    expect(await runDeleteFlow(deps, [{ kind: 'chat', id: chatId, title: 'Chat' }], 'chat "Chat"')).toBe('cancelled')
    const [request] = script.seen
    expect(request?.linkers.map((linker) => linker.id)).toEqual(['note_embeds'])
    expect(deleteBlockedSnapshot()).toBeNull()
    const offer = request?.offer
    if (!offer) throw new Error('no offer')
    const { selectTooResult } = await import('./deleteGate')
    const without = new Set(offer.nodes.keys())
    without.delete('note_embeds')
    expect(selectTooResult(offer, without).size).toBe(0)
  })
})

describe('delete whole series', () => {
  const chain = ['task_root', 'task_root_20260705', 'task_root_20260706']
  async function putChain() {
    await vault.put(
      'task',
      taskRecordFixture({ id: 'task_root', name: 'Water plants' }),
      taskRecordFixture({ id: 'task_root_20260705', name: 'Water plants', recurrenceSourceId: 'task_root', status: 'done' }),
      taskRecordFixture({ id: 'task_root_20260706', name: 'Water plants', recurrenceSourceId: 'task_root', archived: true }),
    )
  }
  const seriesDeps = (members: () => string[] = () => chain) => ({ ...flowDeps(), chainMembers: vi.fn(async () => members()) })
  const later = { id: 'task_root_20260706', recurrenceSourceId: 'task_root', title: 'Water plants' }

  it('whole series takes the root, done and archived, one job, one undo', async () => {
    await putChain()
    const before = await vault.snapshot()
    const deps = seriesDeps()
    vault.state.jobs = 0
    expect(await runDeleteSeriesFlow(deps, later)).toBe('deleted')
    expect(vault.state.jobs).toBe(1)
    expect(deps.runDelete).toHaveBeenCalledTimes(1)
    expect(Object.keys(await vault.snapshot()).filter((path) => path.includes('task_root'))).toEqual([])
    expect(seriesBeingDeleted.has('task_root')).toBe(false)
    const entry = entries[0]
    if (!entry) throw new Error('no undo entry')
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 3, entry: null })
    expect(await vault.snapshot()).toEqual(before)
  })

  it('a note linking an occurrence opens the dialog over the chain', async () => {
    await putChain()
    await vault.put('note', noteRecordFixture({ id: 'note_about_plants', body: link('task_root_20260705') }))
    script.stop()
    script = scriptBlockedDialog((request) => ({ action: 'delete', ids: new Set(request.offer?.nodes.keys()) }))
    expect(await runDeleteSeriesFlow(seriesDeps(), later)).toBe('deleted')
    expect(script.seen).toHaveLength(1)
    expect(Object.keys(await vault.snapshot()).filter((path) => /task_root|note_about_plants/u.test(path))).toEqual([])
  })

  it("unchecking that occurrence keeps the root, and the dialog says it can't finish", async () => {
    await putChain()
    await vault.put('note', noteRecordFixture({ id: 'note_about_plants', body: link('task_root_20260705') }))
    script.stop()
    script = scriptBlockedDialog((request, index) => {
      const ids = new Set(request.offer?.nodes.keys())
      ids.delete('note_about_plants')
      return index === 0 ? { action: 'delete', ids } : { action: 'cancel' }
    })
    const deps = seriesDeps()
    expect(await runDeleteSeriesFlow(deps, later)).toBe('cancelled')
    expect(script.seen.length).toBeGreaterThan(1)
    expect(deps.runDelete).not.toHaveBeenCalled()
    expect(Object.keys(await vault.snapshot())).toEqual(expect.arrayContaining([expect.stringContaining('task_root')]))
  })

  it('a late occurrence found by the sweep goes too', async () => {
    await putChain()
    // A tick writes the late occurrence just after the batch's check, before its read of the chain.
    let late = false
    const plain = flowDeps().runDelete
    const deps = {
      ...flowDeps({
        runDelete: vi.fn(async (title: string, set: Parameters<DeleteFlowDeps['runDelete']>[1]) => {
          const ok = await plain(title, set)
          if (!late) {
            late = true
            await vault.put('task', taskRecordFixture({ id: 'task_root_20260707', name: 'Water plants', recurrenceSourceId: 'task_root' }))
          }
          return ok
        }),
      }),
      chainMembers: vi.fn(async () => (late ? [...chain, 'task_root_20260707'] : chain)),
    }
    expect(await runDeleteSeriesFlow(deps, later)).toBe('deleted')
    expect(deps.runDelete).toHaveBeenCalledTimes(2)
    expect(Object.keys(await vault.snapshot()).filter((path) => path.includes('task_root'))).toEqual([])
  })

  it('index unavailable refuses', async () => {
    await putChain()
    const deps = { ...flowDeps(), chainMembers: vi.fn(async () => { throw new Error('no index') }) }
    expect(await runDeleteSeriesFlow(deps, later)).toBe('unknown')
    expect(deps.showMessage).toHaveBeenCalledTimes(1)
    expect(deps.runDelete).not.toHaveBeenCalled()
  })
})
