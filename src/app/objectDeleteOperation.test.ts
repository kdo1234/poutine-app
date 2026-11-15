import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { objectKinds } from '../domain/objectKindConfig'
import { noteRecordFixture, recordFixture, taskRecordFixture } from '../test/recordFixtures'
import { applyVaultQueueOp } from '../../electron/vaultQueueApply'
import { deleteTestVault } from '../test/deleteTestVault'
import { checkDelete, gatherSelectToo, selectTooResult, type DeleteTarget } from './deleteGate'
import {
  deleteOperationBound,
  reconcileDeleteOperations,
  removeWithoutUndo,
  runDeleteOperation,
  serializeDeleteOperationManifest,
  undoDeleteOperation,
  type DeleteMemberInput,
  type DeleteOperationEntry,
} from './objectDeleteOperation'
import { loadRoutineRunsToPrune, routineRunRetention } from './routineReadModel'

type Vault = Awaited<ReturnType<typeof deleteTestVault>>
let vault: Vault
beforeEach(async () => { vault = await deleteTestVault() })
afterEach(() => vault.cleanup())

const task = (id: string, patch = {}) => taskRecordFixture({ id, name: id, ...patch })
const note = (id: string, patch = {}) => noteRecordFixture({ id, ...patch })
const report = (id: string, patch = {}) => createBlankObjectRecord('report', { id, title: id, ...patch })
const link = (id: string) => `see [x](poutine://object/${id})`
const chatId = 'chat_260601_120000_0a0a'

function membersOf(targets: readonly DeleteTarget[]): DeleteMemberInput[] {
  return targets.map((target) => target.kind === 'chat' ? vault.chatMember(target.id) : vault.member(target.kind as never, target.id))
}

async function mustDelete(title: string, members: readonly DeleteMemberInput[]): Promise<DeleteOperationEntry> {
  const result = await runDeleteOperation(vault.operationPorts, { title, members })
  if (!result.ok) throw new Error(result.error)
  return result.entry
}

const refCount = () => Number(vault.db.get('SELECT COUNT(*) AS "count" FROM "object_refs"', [])?.count)

describe('one delete, one undo, on a temporary vault with the real queue', () => {
  it('a routine with its reports: blocked, select these too, one job, one undo, bytes back', async () => {
    await vault.put('routine', createBlankObjectRecord('routine', { id: 'routine_daily', name: 'Daily' }))
    await vault.put('report', report('report_one', { routineId: 'routine_daily' }), report('report_pinned', { routineId: 'routine_daily', pinned: true }))
    const before = await vault.snapshot()
    const refsBefore = refCount()

    expect(await checkDelete(vault.gatePorts, [{ kind: 'routine', id: 'routine_daily' }], 'routine "Daily"')).toMatchObject({ status: 'blocked' })
    const gather = await gatherSelectToo(vault.gatePorts, [{ kind: 'routine', id: 'routine_daily' }])
    if (gather.status !== 'gathered') throw new Error(gather.status)
    const ids = selectTooResult(gather, new Set(gather.nodes.keys()))
    const set = [...gather.nodes.values()].filter((node) => ids.has(node.id))
    expect(await checkDelete(vault.gatePorts, set, '3 items')).toMatchObject({ status: 'clear' })

    vault.state.jobs = 0
    const entry = await mustDelete('Daily and 2 runs', membersOf(set))
    expect(vault.state.jobs).toBe(1)
    expect(await vault.exists('routine/routine_daily.toml')).toBe(false)
    expect(Object.keys(await vault.snapshot()).some((path) => path.startsWith('report/'))).toBe(false)
    expect(refCount()).toBe(0)
    expect(entry.manifest.members).toHaveLength(3)

    const undone = await undoDeleteOperation(vault.operationPorts, entry)
    expect(undone).toMatchObject({ restored: 3, alreadyBack: 0, failed: [], entry: null })
    expect(await vault.snapshot()).toEqual(before)
    expect(refCount()).toBe(refsBefore)
    expect(await vault.trashFolders()).toEqual([])
  })

  it('a recurring series: first occurrence blocked, a later one free, whole series with done and archived, one undo', async () => {
    const root = task('task_root0001', { status: 'done', recurrence: 'daily' })
    await vault.put('task', root, task('task_root0001_20260602', { recurrenceSourceId: 'task_root0001', archived: true }), task('task_root0001_20260603', { recurrenceSourceId: 'task_root0001', status: 'done' }), task('task_root0001_20260604', { recurrenceSourceId: 'task_root0001' }))
    await vault.put('task', task('task_other'))
    const before = await vault.snapshot()

    expect(await checkDelete(vault.gatePorts, [{ kind: 'task', id: 'task_root0001' }], 'task')).toMatchObject({ status: 'blocked' })
    expect(await checkDelete(vault.gatePorts, [{ kind: 'task', id: 'task_root0001_20260604' }], 'task')).toMatchObject({ status: 'clear' })

    // What "delete whole series" gathers: the chain's members, root first, done and archived included (C7a-2 adds the caller).
    const series: DeleteTarget[] = (await vault.reader.query('recurringChainMembers', { rootId: 'task_root0001' })).map((id) => ({ kind: 'task', id }))
    expect(series.map((member) => member.id)).toEqual(['task_root0001', 'task_root0001_20260602', 'task_root0001_20260603', 'task_root0001_20260604'])
    expect(await checkDelete(vault.gatePorts, series, 'whole series')).toMatchObject({ status: 'clear' })

    const entry = await mustDelete('Series', membersOf(series))
    expect(Object.keys(await vault.snapshot()).filter((path) => path.startsWith('task/'))).toEqual(['task/task_other.toml'])
    expect(await vault.reader.query('recurringChainMembers', { rootId: 'task_root0001' })).toEqual([])
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 4, entry: null })
    expect(await vault.snapshot()).toEqual(before)
    expect(await vault.reader.query('recurringChainMembers', { rootId: 'task_root0001' })).toHaveLength(4)
  })

  it('a chat with its attachment, record and binary, and one undo', async () => {
    const attachment = createBlankObjectRecord('source', { id: 'source_one', name: 'a', originalFileName: 'a.bin', chatId })
    await vault.put('source', attachment)
    await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'], messageText: 'hi' })
    const assetDir = vault.member('source', 'source_one').assets[0]!
    await vault.writeAsset(`${assetDir}/a.bin`, new Uint8Array([0, 255, 1, 254]))
    const before = await vault.snapshot()

    const check = await checkDelete(vault.gatePorts, [{ kind: 'chat', id: chatId }], 'chat "Chat"')
    if (check.status !== 'clear') throw new Error(check.status)
    const entry = await mustDelete('Chat', membersOf(check.set))
    expect(Object.keys(await vault.snapshot()).filter((path) => !path.startsWith('project/'))).toEqual([])
    expect(await vault.exists(`${entry.trashDir}/moved/${assetDir}/a.bin`)).toBe(true)

    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 2, entry: null })
    expect(await vault.snapshot()).toEqual(before)
    expect((await vault.reader.query('objectReferrers', { ids: ['source_one'] })).map((row) => row.id)).toEqual([chatId])
  })

  it('an attachment deleted alone: one undo brings its record and its file back, and the chat\'s two files never change', async () => {
    await vault.put('source', createBlankObjectRecord('source', { id: 'source_one', name: 'a', originalFileName: 'a.bin', chatId }))
    await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'], messageText: 'hi' })
    const assetDir = vault.member('source', 'source_one').assets[0]!
    await vault.writeAsset(`${assetDir}/a.bin`, new Uint8Array([0, 255, 1, 254]))
    const chatFiles = vault.chatMember(chatId).files
    const bytes = async () => Promise.all(chatFiles.map((path) => vault.read(path)))
    const before = await bytes()
    const snapshot = await vault.snapshot()

    const entry = await mustDelete('Attachment', [vault.member('source', 'source_one')])
    expect(await bytes()).toEqual(before)
    expect(await vault.exists(`${assetDir}/a.bin`)).toBe(false)
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 1, entry: null })
    expect(await bytes()).toEqual(before)
    expect(await vault.snapshot()).toEqual(snapshot)
  })

  it.each(objectKinds)('every kind\'s delete is one entry: %s', async (kind) => {
    const object = recordFixture(kind, { id: `${kind}_every0001` } as never)
    await vault.put(kind, object)
    const before = await vault.snapshot()
    const entry = await mustDelete(kind, [vault.member(kind, object.id)])
    expect((await vault.trashFolders()).length).toBe(1)
    expect(await reconcileDeleteOperations(vault.operationPorts)).toHaveLength(1)
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 1, entry: null })
    expect(await vault.snapshot()).toEqual(before)
  })

  it('a note with an image folder moves both to the trash and one undo brings the bytes back (FR77)', async () => {
    const note = recordFixture('note', { id: 'note_images01' } as never)
    await vault.put('note', note)
    const assetDir = vault.member('note', note.id).assets[0]!
    await vault.writeAsset(`${assetDir}/pic.bin`, new Uint8Array([9, 0, 255, 7]))
    const before = await vault.snapshot()
    const entry = await mustDelete('Note', [vault.member('note', note.id)])
    expect(await vault.exists(`${assetDir}/pic.bin`)).toBe(false)
    expect(await vault.exists(`${entry.trashDir}/moved/${assetDir}/pic.bin`)).toBe(true)
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 1, entry: null })
    expect(await vault.exists(`${assetDir}/pic.bin`)).toBe(true)
    expect(await vault.snapshot()).toEqual(before)
  })

  it('a chat\'s delete is one entry', async () => {
    await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: [], messageText: 'hi' })
    const before = await vault.snapshot()
    const entry = await mustDelete('Chat', [vault.chatMember(chatId)])
    expect((await vault.trashFolders()).length).toBe(1)
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 1, entry: null })
    expect(await vault.snapshot()).toEqual(before)
  })

  describe('failure partway', () => {
    const three = () => vault.put('note', note('note_a'), note('note_b'), note('note_c'))
    const members = () => ['note_a', 'note_b', 'note_c'].map((id) => vault.member('note', id))

    it('a delete whose third move fails changes nothing: no member gone, no entry, no manifest left', async () => {
      await three()
      const before = await vault.snapshot()
      vault.state.failOn = (op) => op.type === 'move' && op.from === 'note/note_c.md'
      const result = await runDeleteOperation(vault.operationPorts, { title: 'x', members: members() })
      expect(result.ok).toBe(false)
      expect(await vault.snapshot()).toEqual(before)
      vault.state.failOn = null
      expect(await reconcileDeleteOperations(vault.operationPorts)).toEqual([])
      expect(await vault.trashFolders()).toEqual([])
    })

    it('an undo that fails on one member restores the rest, says so, keeps that one, and a retry finishes', async () => {
      await three()
      const before = await vault.snapshot()
      const entry = await mustDelete('x', members())
      vault.state.failOn = (op) => op.type === 'move' && op.to === 'note/note_b.md'
      const first = await undoDeleteOperation(vault.operationPorts, entry)
      expect(first).toMatchObject({ restored: 2, alreadyBack: 0 })
      expect(first.failed.map((member) => member.id)).toEqual(['note_b'])
      expect(await vault.exists('note/note_a.md')).toBe(true)
      expect(await vault.exists('note/note_b.md')).toBe(false)
      vault.state.failOn = null
      const [rebuilt] = await reconcileDeleteOperations(vault.operationPorts)
      expect(rebuilt?.manifest.members.map((member) => member.id)).toEqual(['note_b'])
      expect(await undoDeleteOperation(vault.operationPorts, first.entry!)).toMatchObject({ restored: 1, entry: null })
      expect(await vault.snapshot()).toEqual(before)
    })

    it('a member already back is kept as it is, never overwritten', async () => {
      await three()
      const entry = await mustDelete('x', members())
      await vault.put('note', note('note_b', { body: 'edited after the delete' }))
      const edited = await vault.read('note/note_b.md')
      expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 2, alreadyBack: 1, entry: null })
      expect(await vault.read('note/note_b.md')).toBe(edited)
    })

    it('a crash mid batch: what moved is one undo entry, what did not stays, and an asset of a member still in place goes back', async () => {
      const attachment = (id: string) => createBlankObjectRecord('source', { id, name: id, originalFileName: 'a.bin' })
      await vault.put('source', attachment('source_a'), attachment('source_b'))
      const assetA = vault.member('source', 'source_a').assets[0]!
      const assetB = vault.member('source', 'source_b').assets[0]!
      await vault.writeAsset(`${assetA}/a.bin`, new Uint8Array([1]))
      await vault.writeAsset(`${assetB}/a.bin`, new Uint8Array([2]))
      const before = await vault.snapshot()
      const trashDir = '.poutine/delete-undo/1000-op'
      const manifest = { opId: 'op', deletedAt: '2026-11-01T00:00:00.000Z', title: 'x', members: [vault.member('source', 'source_a'), vault.member('source', 'source_b')] as never }
      // The process died after these ops of the batch: no undo ran, as a crash leaves it.
      await applyVaultQueueOp(vault.root, { type: 'write', path: `${trashDir}/manifest.json`, content: serializeDeleteOperationManifest(manifest) })
      for (const path of [assetA, 'source/source_a.toml', assetB]) await applyVaultQueueOp(vault.root, { type: 'move', from: path, to: `${trashDir}/moved/${path}` })

      const [entry, ...rest] = await reconcileDeleteOperations(vault.operationPorts)
      expect(rest).toEqual([])
      expect(entry?.manifest.members.map((member) => member.id)).toEqual(['source_a'])
      expect(await vault.exists(`${assetB}/a.bin`)).toBe(true)
      await undoDeleteOperation(vault.operationPorts, entry!)
      expect(await vault.snapshot()).toEqual(before)
    })

    it('an asset whose move back fails stays in the folder, which is not purged, and the next reconcile returns it', async () => {
      await vault.put('source', createBlankObjectRecord('source', { id: 'source_a', name: 'source_a', originalFileName: 'a.bin' }))
      const assetA = vault.member('source', 'source_a').assets[0]!
      await vault.writeAsset(`${assetA}/a.bin`, new Uint8Array([1]))
      const trashDir = '.poutine/delete-undo/1000-op'
      const manifest = { opId: 'op', deletedAt: '2026-11-01T00:00:00.000Z', title: 'x', members: [vault.member('source', 'source_a')] as never }
      await applyVaultQueueOp(vault.root, { type: 'write', path: `${trashDir}/manifest.json`, content: serializeDeleteOperationManifest(manifest) })
      // The crash left the object in place and its asset in the folder.
      await applyVaultQueueOp(vault.root, { type: 'move', from: assetA, to: `${trashDir}/moved/${assetA}` })
      vault.state.failOn = (op) => op.type === 'move' && op.to === assetA
      await reconcileDeleteOperations(vault.operationPorts)
      expect(await vault.exists(`${trashDir}/moved/${assetA}/a.bin`)).toBe(true)
      vault.state.failOn = null
      expect(await reconcileDeleteOperations(vault.operationPorts)).toEqual([])
      expect(await vault.exists(`${assetA}/a.bin`)).toBe(true)
      expect(await vault.trashFolders()).toEqual([])
    })

    it('a crash before any move leaves nothing deleted and nothing listed', async () => {
      await three()
      const trashDir = '.poutine/delete-undo/1000-op'
      const manifest = { opId: 'op', deletedAt: '2026-11-01T00:00:00.000Z', title: 'x', members: members() as never }
      await applyVaultQueueOp(vault.root, { type: 'write', path: `${trashDir}/manifest.json`, content: serializeDeleteOperationManifest(manifest) })
      expect(await reconcileDeleteOperations(vault.operationPorts)).toEqual([])
      expect(await vault.trashFolders()).toEqual([])
    })
  })

  it('a restart rebuilds one entry per operation and keeps the newest 20 operations', async () => {
    const notes = Array.from({ length: deleteOperationBound + 5 }, (_, index) => note(`note_n${index}`))
    await vault.put('note', ...notes, note('note_pair_a'), note('note_pair_b'))
    let tick = Date.UTC(2026, 0, 1)
    const ports = { ...vault.operationPorts, now: () => new Date(tick += 1000) }
    for (const item of notes) await runDeleteOperation(ports, { title: item.id, members: [vault.member('note', item.id)] })
    const pair = await runDeleteOperation(ports, { title: 'pair', members: [vault.member('note', 'note_pair_a'), vault.member('note', 'note_pair_b')] })
    expect(pair.ok).toBe(true)
    const entries = await reconcileDeleteOperations(vault.operationPorts)
    expect(entries).toHaveLength(deleteOperationBound)
    expect(entries[0]?.manifest.title).toBe('pair')
    expect(entries[0]?.manifest.members).toHaveLength(2)
    expect((await vault.trashFolders()).length).toBe(deleteOperationBound)
  })
})

describe('half-finished moves', () => {
  const three = () => vault.put('note', note('note_a'), note('note_b'), note('note_c'))
  const members = () => ['note_a', 'note_b', 'note_c'].map((id) => vault.member('note', id))
  const trashDir = '.poutine/delete-undo/1000-op'
  const heldInTrash = (path: string) => `${trashDir}/moved/${path}`
  const moveToTrash = (path: string) => applyVaultQueueOp(vault.root, { type: 'move', from: path, to: heldInTrash(path) })

  it('a move that linked but couldn\'t unlink: the delete fails, every member stays, no entry, and no stray copy stays in the trash', async () => {
    await three()
    const before = await vault.snapshot()
    vault.state.partialOn = (op) => op.type === 'move' && op.from === 'note/note_b.md'
    const result = await runDeleteOperation(vault.operationPorts, { title: 'x', members: members() })
    expect(result.ok).toBe(false)
    vault.state.partialOn = null
    expect(await vault.snapshot()).toEqual(before)
    expect(await vault.trashFolders()).toEqual([])
    expect(await reconcileDeleteOperations(vault.operationPorts)).toEqual([])
  })

  it('a move back that fails during a failed batch\'s undo: the stranded file returns right after, no entry', async () => {
    await three()
    const before = await vault.snapshot()
    let failedBack = false
    vault.state.failOn = (op) => {
      if (op.type !== 'move') return false
      if (op.from === 'note/note_c.md') return true
      if (op.to === 'note/note_a.md' && !failedBack) { failedBack = true; return true }
      return false
    }
    const result = await runDeleteOperation(vault.operationPorts, { title: 'x', members: members() })
    expect(result.ok).toBe(false)
    expect(failedBack).toBe(true)
    vault.state.failOn = null
    expect(await vault.snapshot()).toEqual(before)
    expect(await vault.trashFolders()).toEqual([])
  })

  it('when the stranded file can\'t go back, the folder stays; the next reconcile restores it and removes the folder', async () => {
    await three()
    const before = await vault.snapshot()
    vault.state.failOn = (op) => op.type === 'move' && (op.from === 'note/note_c.md' || op.to === 'note/note_a.md')
    const result = await runDeleteOperation(vault.operationPorts, { title: 'x', members: members() })
    expect(result).toMatchObject({ ok: false })
    expect(!result.ok && result.error).toContain('try again')
    expect(await vault.exists('note/note_a.md')).toBe(false)
    expect((await vault.trashFolders()).length).toBe(1)
    vault.state.failOn = null
    expect(await reconcileDeleteOperations(vault.operationPorts)).toEqual([])
    expect(await vault.snapshot()).toEqual(before)
    expect(await vault.trashFolders()).toEqual([])
  })

  it('an undo whose move linked but couldn\'t unlink: that member counts as already back, the others are restored, the folder goes', async () => {
    await three()
    const before = await vault.snapshot()
    const entry = await mustDelete('x', members())
    vault.state.partialOn = (op) => op.type === 'move' && op.to === 'note/note_b.md'
    const result = await undoDeleteOperation(vault.operationPorts, entry)
    vault.state.partialOn = null
    expect(result).toMatchObject({ restored: 2, alreadyBack: 1, failed: [], entry: null })
    expect(await vault.snapshot()).toEqual(before)
    expect(await vault.trashFolders()).toEqual([])
  })

  it('an asset still in the folder returns when its object is back already, and is never purged', async () => {
    await vault.put('source', createBlankObjectRecord('source', { id: 'source_one', name: 'a', originalFileName: 'a.bin' }))
    const assetDir = vault.member('source', 'source_one').assets[0]!
    await vault.writeAsset(`${assetDir}/a.bin`, new Uint8Array([7]))
    const entry = await mustDelete('x', [vault.member('source', 'source_one')])
    await vault.put('source', createBlankObjectRecord('source', { id: 'source_one', name: 'a', originalFileName: 'a.bin' }))
    expect(await undoDeleteOperation(vault.operationPorts, entry)).toMatchObject({ restored: 0, alreadyBack: 1, entry: null })
    expect(await vault.exists(`${assetDir}/a.bin`)).toBe(true)
    expect(await vault.trashFolders()).toEqual([])
  })

  it('a folder with no manifest: a file whose path is taken is kept in the folder, one whose path is free goes back', async () => {
    await vault.put('note', note('note_a'), note('note_b'))
    const bBytes = await vault.read('note/note_b.md')
    await moveToTrash('note/note_a.md')
    await moveToTrash('note/note_b.md')
    await vault.put('note', note('note_a', { body: 'written after' }))
    const current = await vault.read('note/note_a.md')
    expect(await reconcileDeleteOperations(vault.operationPorts)).toEqual([])
    expect(await vault.read('note/note_a.md')).toBe(current)
    expect(await vault.read('note/note_b.md')).toBe(bBytes)
    expect(await vault.trashFolders()).toHaveLength(1)
  })

  it('an unreadable folder is kept: unknown never deletes', async () => {
    await three()
    const entry = await mustDelete('x', members())
    const unreadable = { ...vault.operationPorts, readText: async () => { throw new Error('EIO: planted') } }
    expect(await reconcileDeleteOperations(unreadable)).toEqual([])
    expect(await vault.exists(entry.trashDir)).toBe(true)
    expect(await reconcileDeleteOperations(vault.operationPorts)).toHaveLength(1)
  })
})

describe('deletes outside the operation', () => {
  it('routine prune skips linked reports, they do not count toward the 30, and it writes no undo', async () => {
    const count = routineRunRetention + 6
    const generatedAt = (index: number) => new Date(Date.UTC(2026, 0, 1 + count - index)).toISOString()
    await vault.put('report', ...Array.from({ length: count }, (_, index) => report(`report_r${index}`, { routineId: 'routine_daily', generatedAt: generatedAt(index), pinned: index === 1 })))
    // The linked ones: one inside the newest 30 (spared anyway, and not counted) and one past them.
    await vault.put('note', note('note_keep', { body: `${link('report_r2')} ${link(`report_r${count - 1}`)}` }))
    // A mention another report's body makes doesn't spare it.
    await vault.put('report', report('report_r3', { routineId: 'routine_daily', generatedAt: generatedAt(3), body: link(`report_r${count - 2}`) }))
    const prune = await loadRoutineRunsToPrune(vault.reader, 'routine_daily')
    // 36 runs less 1 pinned less 2 linked = 33 unlinked; the oldest 3 of them go. r35 is linked.
    expect(prune).toEqual(['report_r32', 'report_r33', 'report_r34'])
    expect(await removeWithoutUndo(vault.operationPorts, prune!.map((id) => vault.member('report', id)))).toEqual({ ok: true })
    expect(await vault.exists('report/report_r34.toml')).toBe(false)
    expect(await vault.trashFolders()).toEqual([])
  })

  it('prune with a read model that cannot answer skips everything', async () => {
    expect(await loadRoutineRunsToPrune(null, 'routine_daily')).toBeNull()
  })

  it('checkbox-promote rollback removes the parent and its subtasks in one batch, whatever links them, with no undo entry', async () => {
    await vault.put('task', task('task_parent'), task('task_sub1', { parentTaskId: 'task_parent' }), task('task_sub2', { parentTaskId: 'task_parent' }))
    // The rule on the parent alone would leave orphans: this is why rollback doesn't take that path.
    expect(await checkDelete(vault.gatePorts, [{ kind: 'task', id: 'task_parent' }], 'task')).toMatchObject({ status: 'blocked' })
    vault.state.jobs = 0
    expect(await removeWithoutUndo(vault.operationPorts, ['task_parent', 'task_sub1', 'task_sub2'].map((id) => vault.member('task', id)))).toEqual({ ok: true })
    expect(vault.state.jobs).toBe(1)
    expect(Object.keys(await vault.snapshot()).filter((path) => path.startsWith('task/'))).toEqual([])
    expect(await vault.trashFolders()).toEqual([])
  })

  it('a delete with no undo refuses asset folders', async () => {
    expect((await removeWithoutUndo(vault.operationPorts, [vault.member('source', 'source_one')])).ok).toBe(false)
  })
})
