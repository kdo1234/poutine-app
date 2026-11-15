import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { closedDeleteSet } from '../domain/deleteSelection'
import { seededRandom } from '../domain/seededRandom'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { deleteTestVault } from '../test/deleteTestVault'
import { createDebouncedSave } from './pendingSaves'
import { checkDelete, gatherSelectToo, selectTooResult, type DeleteCheck } from './deleteGate'

type Vault = Awaited<ReturnType<typeof deleteTestVault>>
let vault: Vault
beforeEach(async () => { vault = await deleteTestVault() })
afterEach(() => vault.cleanup())

const task = (id: string, patch = {}) => taskRecordFixture({ id, name: id, ...patch })
const note = (id: string, patch = {}) => noteRecordFixture({ id, ...patch })
const link = (id: string) => `see [x](poutine://object/${id})`
const check = (kind: string, id: string) => checkDelete(vault.gatePorts, [{ kind, id }], `${kind} "${id}"`)
const blockedBy = (result: DeleteCheck) => {
  if (result.status !== 'blocked') throw new Error(`expected blocked, got ${JSON.stringify(result)}`)
  return result.linkers.map((linker) => linker.id)
}
const chatId = 'chat_260601_120000_0a0a'
const otherChatId = 'chat_260601_120000_0b0b'

describe('K\'s delete rule on a temporary vault and index', () => {
  it('a field link blocks and the message names it', async () => {
    await vault.put('task', task('task_target'))
    await vault.put('note', note('note_linked', { taskId: 'task_target' }))
    const result = await check('task', 'task_target')
    expect(blockedBy(result)).toEqual(['note_linked'])
    expect(result).toMatchObject({ message: 'Can\'t delete task "task_target": 1 note links to it.' })
  })

  it('a link typed in a note blocks, and the index still tells body from field', async () => {
    await vault.put('task', task('task_target'), task('task_field', { parentTaskId: 'task_target' }))
    await vault.put('note', note('note_typed', { body: link('task_target') }))
    expect(blockedBy(await check('task', 'task_target'))).toEqual(['note_typed', 'task_field'])
    const rows = vault.db.all('SELECT "from_id", "body_line", "counts" FROM "object_refs" WHERE "to_id" = ? ORDER BY "from_id"', ['task_target'])
    expect(rows).toEqual([
      { from_id: 'note_typed', body_line: 0, counts: 1 },
      { from_id: 'task_field', body_line: null, counts: 1 },
    ])
  })

  it('an app-written mention in a report body does not count; the report\'s routineId does', async () => {
    await vault.put('task', task('task_mentioned'))
    await vault.put('routine', createBlankObjectRecord('routine', { id: 'routine_daily', name: 'Daily' }))
    await vault.put('report', createBlankObjectRecord('report', { id: 'report_one', title: 'Run', routineId: 'routine_daily', body: `${link('task_mentioned')} and ${link('routine_daily')}` }))
    expect(await check('task', 'task_mentioned')).toMatchObject({ status: 'clear' })
    expect(blockedBy(await check('routine', 'routine_daily'))).toEqual(['report_one'])
    // The merge rewrite still sees the mention: only the delete check skips it.
    expect((await vault.reader.query('objectReferrers', { ids: ['task_mentioned'] })).map((row) => row.id)).toEqual(['report_one'])
  })

  it('Learn data does not count', async () => {
    await vault.put('source', createBlankObjectRecord('source', { id: 'source_book', name: 'Book' } as never))
    await vault.put('card', createBlankObjectRecord('card', { id: 'card_one', front: 'Q', sourceId: 'source_book' } as never))
    expect(await check('source', 'source_book')).toMatchObject({ status: 'clear' })
  })

  it('an archived linker counts and the message says it is archived', async () => {
    await vault.put('task', task('task_target'), task('task_shelved', { parentTaskId: 'task_target', archived: true }))
    await vault.put('note', note('note_a', { taskId: 'task_target' }), note('note_b', { taskId: 'task_target' }))
    const result = await check('task', 'task_target')
    expect(result).toMatchObject({ status: 'blocked', message: 'Can\'t delete task "task_target": 2 notes and 1 archived task link to it.' })
    if (result.status === 'blocked') expect(result.linkers.find((linker) => linker.id === 'task_shelved')?.archived).toBe(true)
  })

  it('a self link and links inside the bulk set are ignored', async () => {
    await vault.put('note', note('note_self', { body: link('note_self') }), note('note_mutual_a', { body: link('note_mutual_b') }), note('note_mutual_b', { body: link('note_mutual_a') }))
    expect(await check('note', 'note_self')).toMatchObject({ status: 'clear' })
    expect(blockedBy(await check('note', 'note_mutual_a'))).toEqual(['note_mutual_b'])
    expect(await checkDelete(vault.gatePorts, [{ kind: 'note', id: 'note_mutual_a' }, { kind: 'note', id: 'note_mutual_b' }], '2 notes')).toMatchObject({ status: 'clear' })
  })

  it('a link typed in a chat message does not count', async () => {
    await vault.put('task', task('task_target'))
    await vault.putChat({ remoteId: chatId, title: 'Chat', messageText: link('task_target') })
    expect(await check('task', 'task_target')).toMatchObject({ status: 'clear' })
  })

  it('a chat filed under a project blocks it (chat.context.projectId), other context does not', async () => {
    await vault.put('project', projectRecordFixture({ id: 'project_home', name: 'Home' }))
    await vault.put('task', task('task_context'))
    await vault.putChat({ remoteId: chatId, title: 'Chat', context: { projectId: 'project_home', taskId: 'task_context' } as never })
    expect(blockedBy(await check('project', 'project_home'))).toEqual([chatId])
    expect(await check('task', 'task_context')).toMatchObject({ status: 'clear' })
    await vault.putChat({ remoteId: chatId, title: 'Chat' })
    expect(await check('project', 'project_home')).toMatchObject({ status: 'clear' })
  })

  describe('chat sources', () => {
    const owned = (id: string, chat = chatId) => createBlankObjectRecord('source', { id, name: id, assetPath: `assets/${id}/a.bin`, chatId: chat } as never)
    beforeEach(async () => {
      await vault.put('source', owned('source_one'))
      await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'] })
    })

    it('go with the chat and do not block it', async () => {
      expect(await check('chat', chatId)).toEqual({ status: 'clear', set: [{ kind: 'chat', id: chatId }, { kind: 'source', id: 'source_one' }] })
    })

    it('a note embedding one keeps it: the chat is clear and the source is not in the set (D5)', async () => {
      await vault.put('note', note('note_embeds', { body: link('source_one') }))
      expect(await check('chat', chatId)).toEqual({ status: 'clear', set: [{ kind: 'chat', id: chatId }] })
    })

    it('another chat holding one does not block: chat rows to attachments do not count (R11)', async () => {
      await vault.putChat({ remoteId: otherChatId, title: 'Other', sourceIds: ['source_one'] })
      expect((await check('chat', chatId)).status).toBe('clear')
    })

    it('a note made from the chat blocks it (origin link)', async () => {
      await vault.put('note', note('note_from_chat', { sourceChatId: chatId } as never))
      expect(blockedBy(await check('chat', chatId))).toEqual(['note_from_chat'])
    })

    it('deleting the attachment alone is clear: its chat does not block (R11)', async () => {
      expect(await check('source', 'source_one')).toEqual({ status: 'clear', set: [{ kind: 'source', id: 'source_one' }] })
    })

    it('a note embedding it still blocks deleting it alone', async () => {
      await vault.put('note', note('note_embeds', { body: link('source_one') }))
      expect(blockedBy(await check('source', 'source_one'))).toEqual(['note_embeds'])
    })

    it('select these too never offers the chat for a source deleted alone', async () => {
      await vault.put('note', note('note_embeds', { body: link('source_one') }))
      const gather = await gatherSelectToo(vault.gatePorts, [{ kind: 'source', id: 'source_one' }])
      if (gather.status !== 'gathered') throw new Error(gather.status)
      expect([...gather.nodes.keys()].sort()).toEqual(['note_embeds', 'source_one'])
    })

    it('a source going with its chat stays when the chat is unchecked', async () => {
      await vault.put('project', projectRecordFixture({ id: 'project_a' }))
      await vault.putChat({ remoteId: chatId, title: 'Chat', sourceIds: ['source_one'], context: { projectId: 'project_a' } })
      const gather = await gatherSelectToo(vault.gatePorts, [{ kind: 'project', id: 'project_a' }])
      if (gather.status !== 'gathered') throw new Error(gather.status)
      expect(gather.nodes.get('source_one')?.ownerChatId).toBe(chatId)
      expect(selectTooResult(gather, new Set(['source_one', 'project_a'])).has('source_one')).toBe(false)
    })
  })

  it('currentUserByVault blocks deleting me, a holder that is not in object_refs', async () => {
    await vault.put('person', createBlankObjectRecord('person', { id: 'person_me', firstName: 'Riley' } as never))
    vault.state.currentUserId = 'person_me'
    expect(await check('person', 'person_me')).toMatchObject({ status: 'blocked', linkers: [], message: 'Can\'t delete person "person_me": It\'s set as you on this device.' })
  })

  it('a person is checked under the ids merged into them', async () => {
    await vault.put('person', createBlankObjectRecord('person', { id: 'person_kept', firstName: 'Avery', mergedIds: ['person_gone'] } as never))
    await vault.put('task', task('task_old', { assignees: ['person_gone'] }))
    const ports = { ...vault.gatePorts, aliasIds: async (target: { id: string }) => target.id === 'person_kept' ? ['person_gone'] : [] }
    const result = await checkDelete(ports, [{ kind: 'person', id: 'person_kept' }], 'person "Avery"')
    expect(blockedBy(result)).toEqual(['task_old'])
    if (result.status === 'blocked') expect(result.linkers[0]?.linksTo).toEqual(['person_kept'])
  })

  it('flushes pending saves and waits for the index, so a just-made link cannot be missed', async () => {
    await vault.put('task', task('task_target'))
    await vault.put('note', note('note_draft'))
    expect(await check('task', 'task_target')).toMatchObject({ status: 'clear' })
    // An edit still in its debounce window: on disk and in the index, nothing links the task yet.
    const save = createDebouncedSave(60_000, () => vault.write('note', note('note_draft', { body: link('task_target') })))
    save.schedule()
    expect((await vault.reader.query('deleteBlockingRefs', { ids: ['task_target'] }))).toEqual([])
    expect(blockedBy(await check('task', 'task_target'))).toEqual(['note_draft'])
    // A link just removed no longer blocks, by the same steps.
    await vault.write('note', note('note_draft'))
    expect(await check('task', 'task_target')).toMatchObject({ status: 'clear' })
  })

  it('fails closed when the index cannot confirm or answer', async () => {
    await vault.put('task', task('task_target'))
    vault.state.indexAnswers = false
    expect(await check('task', 'task_target')).toMatchObject({ status: 'unknown' })
    vault.state.indexAnswers = true
    const broken = { ...vault.gatePorts, blockingRefs: async () => { throw new Error('read model unavailable') } }
    expect(await checkDelete(broken, [{ kind: 'task', id: 'task_target' }], 'task')).toMatchObject({ status: 'unknown', reason: 'read model unavailable' })
  })

  it('an index row whose file is gone does not block (READ-3)', async () => {
    await vault.put('task', task('task_target'))
    await vault.put('note', note('note_gone', { taskId: 'task_target' }))
    await vault.queue.delete('note/note_gone.md')
    expect(await check('task', 'task_target')).toMatchObject({ status: 'clear' })
  })
})

describe('select these too', () => {
  it('follows all links, keeps the edges, and unselecting keeps what it links to', async () => {
    await vault.put('routine', createBlankObjectRecord('routine', { id: 'routine_daily', name: 'Daily' }))
    await vault.put('report', createBlankObjectRecord('report', { id: 'report_pinned', routineId: 'routine_daily', pinned: true } as never), createBlankObjectRecord('report', { id: 'report_linked', routineId: 'routine_daily' } as never))
    await vault.put('note', note('note_about_run', { body: link('report_linked') }))
    const gather = await gatherSelectToo(vault.gatePorts, [{ kind: 'routine', id: 'routine_daily' }])
    if (gather.status !== 'gathered') throw new Error(gather.status)
    expect([...gather.nodes.keys()].sort()).toEqual(['note_about_run', 'report_linked', 'report_pinned', 'routine_daily'])
    expect([...selectTooResult(gather, new Set(gather.nodes.keys()))].sort()).toEqual(['note_about_run', 'report_linked', 'report_pinned', 'routine_daily'])
    // Keeping the note keeps the report it links and so the routine; the pinned report may still go.
    expect([...selectTooResult(gather, new Set(['report_linked', 'report_pinned', 'routine_daily']))].sort()).toEqual(['report_pinned'])
  })

  it('stops at the cap and terminates on a cycle', async () => {
    await vault.put('note', note('note_a', { body: link('note_b') }), note('note_b', { body: link('note_c') }), note('note_c', { body: link('note_a') }))
    expect(await gatherSelectToo(vault.gatePorts, [{ kind: 'note', id: 'note_a' }], 2)).toEqual({ status: 'overCap', cap: 2 })
    const gather = await gatherSelectToo(vault.gatePorts, [{ kind: 'note', id: 'note_a' }])
    if (gather.status !== 'gathered') throw new Error(gather.status)
    expect(selectTooResult(gather, new Set(gather.nodes.keys())).size).toBe(3)
  })

  it('an undeletable holder drops out with everything that depends on it', async () => {
    await vault.put('person', createBlankObjectRecord('person', { id: 'person_me', firstName: 'Riley' } as never), createBlankObjectRecord('person', { id: 'person_other', firstName: 'Other' } as never))
    await vault.put('task', task('task_mine', { assignees: ['person_me'] }))
    vault.state.currentUserId = 'person_me'
    const gather = await gatherSelectToo(vault.gatePorts, [{ kind: 'task', id: 'task_mine' }, { kind: 'person', id: 'person_me' }])
    if (gather.status !== 'gathered') throw new Error(gather.status)
    expect(selectTooResult(gather, new Set(gather.nodes.keys())).has('person_me')).toBe(false)
  })

  it('property: no result has a linker outside it', () => {
    const rng = seededRandom(20261102)
    const random = rng.next
    for (let round = 0; round < 200; round += 1) {
      const ids = Array.from({ length: rng.int(2, 12) }, (_, index) => `n${index}`)
      const linksTo = new Map<string, Set<string>>()
      for (const from of ids) {
        const targets = new Set(ids.filter((to) => to !== from && random() < 0.25))
        if (targets.size > 0) linksTo.set(from, targets)
      }
      const selected = new Set(ids.filter(() => random() < 0.7))
      const undeletable = new Set(ids.filter(() => random() < 0.1))
      const result = closedDeleteSet(selected, linksTo, undeletable)
      for (const id of result) {
        expect(selected.has(id) && !undeletable.has(id)).toBe(true)
        for (const [from, targets] of linksTo) if (targets.has(id)) expect(result.has(from)).toBe(true)
      }
    }
  })

  it('the fixed point on its own: chain, cycle, outside linker', () => {
    const links = new Map([['a', new Set(['b'])], ['b', new Set(['c'])], ['x', new Set(['a'])]])
    expect([...closedDeleteSet(new Set(['a', 'b', 'c']), links)]).toEqual([])
    expect([...closedDeleteSet(new Set(['a', 'b', 'c', 'x']), links)].sort()).toEqual(['a', 'b', 'c', 'x'])
    expect([...closedDeleteSet(new Set(['a', 'b']), new Map([['a', new Set(['b'])], ['b', new Set(['a'])]]))].sort()).toEqual(['a', 'b'])
  })
})
