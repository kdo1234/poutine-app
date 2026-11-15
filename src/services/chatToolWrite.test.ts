import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { localDateKey } from '../domain/dateKeys'
import type { WorkspaceObject } from '../domain/types'
import { inboxProjectId, inboxProjectName, inboxProjectRecord } from '../domain/inboxProject'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import {
  chatToolApprovalContextFor,
  chatToolApprovalGate,
  chatToolWriteContext,
  ensureWriteApproval,
  performChatToolWrite,
  registerChatToolApprovalPrompt,
  registerChatToolVault,
  finishShownApproval,
  registerRunWritePolicy,
  resetRunWritePoliciesForTests,
  takeExpiredApprovals,
  takeQueuedApprovals,
  type ChatToolSaveOptions,
  type ChatToolVault,
} from './chatToolWrite'
import { loadQueuedWriteGrants, queuedWriteGrantsSettled, registerQueuedGrantIo, resetQueuedWriteGrantsForTests } from './queuedWriteGrantStore'
import { parseQueuedWriteGrants } from '../domain/queuedWriteGrants'
import { at } from '../test/at';

const task = taskRecordFixture({ id: 'task_1', name: 'Harbor' })

type SavedWrite = { object: WorkspaceObject; options?: ChatToolSaveOptions }

/** `others`: objects that exist in the vault besides the edited one (reference targets, FR89). */
function recordingVault(initial: WorkspaceObject = task as WorkspaceObject, others: readonly WorkspaceObject[] = []) {
  let current: WorkspaceObject | undefined = initial
  const saved: SavedWrite[] = []
  const deleted: Array<WorkspaceObject | undefined> = []
  registerChatToolVault({
    loadObject: (id) => (current && id === current.id ? current : others.find((object) => object.id === id)),
    saveObject: async (_kind, object, options) => { saved.push({ object, options }) },
    deleteObject: async (_kind, _id, previous) => { deleted.push(previous) },
    searchVault: async () => [],
    listRows: async () => ({ rows: [], totalCount: 0 }),
    deleteCheck: async (target) => ({ status: 'clear', set: [target] }),
  })
  return {
    saved,
    deleted,
    set: (object: WorkspaceObject | undefined) => { current = object },
  }
}

afterEach(() => {
  chatToolApprovalGate.releaseAll()
  registerChatToolApprovalPrompt(null)
  registerChatToolVault(null)
  resetRunWritePoliciesForTests()
  resetQueuedWriteGrantsForTests()
})

describe('performChatToolWrite approval', () => {
  it('does not save or delete when the prompt denies, times out, or approves a different tool', async () => {
    const vault = recordingVault()
    registerChatToolApprovalPrompt((pending) => {
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await expect(performChatToolWrite('delete_object', { id: 'task_1' })).resolves.toMatchObject({ ok: false })
    expect(vault.deleted).toEqual([])
    expect(vault.saved).toEqual([])

    registerChatToolApprovalPrompt((pending) => {
      chatToolApprovalGate.timeout(pending.id)
    })
    await expect(performChatToolWrite('delete_object', { id: 'task_1' })).resolves.toMatchObject({ ok: false })
    expect(vault.deleted).toEqual([])

    const remove = chatToolByName('delete_object')!
    const granted = chatToolApprovalGate.submit(remove, { id: 'task_1' })
    chatToolApprovalGate.resolve(granted.id, 'approve')
    await expect(performChatToolWrite('complete_task', { id: 'task_1' }, granted.id)).resolves.toMatchObject({ ok: false, error: 'The write was not approved.' })
    expect(vault.saved).toEqual([])
    expect(vault.deleted).toEqual([])
    expect(chatToolApprovalGate.findApproved('delete_object', { id: 'task_1' })).toBe(granted.id)
  })

  it('denies a dialog still pending when the run is cancelled, and never writes (AI11)', async () => {
    const vault = recordingVault()
    const cancel = new AbortController()
    let opened = ''
    registerChatToolApprovalPrompt((pending) => { opened = pending.id })
    const run = performChatToolWrite('delete_object', { id: 'task_1' }, undefined, { signal: cancel.signal })
    await vi.waitFor(() => expect(opened).not.toBe(''))
    cancel.abort()
    await expect(run).resolves.toMatchObject({ ok: false, error: 'The tool was cancelled.' })
    chatToolApprovalGate.resolve(opened, 'approve')
    expect(vault.deleted).toEqual([])
    expect(chatToolApprovalGate.findApproved('delete_object', { id: 'task_1' })).toBeNull()
  })

  it('denies a dialog opened for a run that was cancelled before the dialog showed, and never writes (AI11)', async () => {
    const vault = recordingVault()
    const cancel = new AbortController()
    let opened = ''
    registerChatToolApprovalPrompt((pending) => { opened = pending.id; cancel.abort() })
    const result = await performChatToolWrite('delete_object', { id: 'task_1' }, undefined, { signal: cancel.signal })
    expect(result).toMatchObject({ ok: false })
    chatToolApprovalGate.resolve(opened, 'approve')
    expect(vault.deleted).toEqual([])
    expect(chatToolApprovalGate.findApproved('delete_object', { id: 'task_1' })).toBeNull()
  })

  it('SEC: one chat\'s pending dialog and approval are not joined or spent by another chat with the same tool and arguments', async () => {
    recordingVault()
    const args = { id: 'task_1' }
    const shown: string[] = []
    registerChatToolApprovalPrompt((pending) => { shown.push(pending.id) })
    const a = ensureWriteApproval('delete_object', args, { label: 'Harbor' }, '', undefined, { source: 'chat', chatId: 'chat_a' })
    const b = ensureWriteApproval('delete_object', args, { label: 'Harbor' }, '', undefined, { source: 'chat', chatId: 'chat_b' })
    const noChat = ensureWriteApproval('delete_object', args, { label: 'Harbor' }, '', undefined, undefined)
    // Each asker has its own dialog; B and a no-chat asker did not join A's.
    expect(shown).toHaveLength(3)
    chatToolApprovalGate.resolve(shown[0]!, 'approve')
    await expect(a).resolves.toBe(shown[0])
    // A's unspent approval is not found by B, by a no-chat asker, or by another run's owner.
    expect(chatToolApprovalGate.findApproved('delete_object', args, '', 'chat_b')).toBeNull()
    expect(chatToolApprovalGate.findApproved('delete_object', args, '', undefined)).toBeNull()
    expect(chatToolApprovalGate.findApproved('delete_object', args, 'run_x', 'chat_a')).toBeNull()
    expect(chatToolApprovalGate.findApproved('delete_object', args, '', 'chat_a')).toBe(shown[0])
    chatToolApprovalGate.resolve(shown[1]!, 'deny')
    chatToolApprovalGate.resolve(shown[2]!, 'deny')
    await expect(b).resolves.toBeNull()
    await expect(noChat).resolves.toBeNull()
  })

  it('FR91: an unanswered dialog says it expired and is listed for its run, once', async () => {
    recordingVault()
    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.timeout(pending.id) })
    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_1')).rejects.toThrow('nobody answered within 2 minutes')
    await expect(performChatToolWrite('delete_object', { id: 'task_1' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('nobody answered') })
    expect(takeExpiredApprovals('agentrun_1')).toEqual(['Delete an object (Harbor)'])
    expect(takeExpiredApprovals('agentrun_1')).toEqual([])

    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.resolve(pending.id, 'deny') })
    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, {}, 'agentrun_2')).resolves.toBeNull()
    expect(takeExpiredApprovals('agentrun_2')).toEqual([])
  })

  it('B7: a schedule that asks queues the write with no dialog and no timeout; allow pre-grants it', async () => {
    recordingVault()
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    registerRunWritePolicy('agentrun_q', {
      origin: { source: 'routine', routineName: 'Morning briefing', runId: 'agentrun_q' },
      choice: 'queue',
      unattended: true,
    })
    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_q')).rejects.toThrow(/8:00 AM/)
    expect(prompt).not.toHaveBeenCalled()
    expect(takeQueuedApprovals('agentrun_q')).toEqual(['Delete an object (Harbor)'])
    expect(chatToolApprovalGate.queuedFor('agentrun_q')).toHaveLength(1)
    chatToolApprovalGate.timeout(chatToolApprovalGate.queuedFor('agentrun_q')[0]?.id ?? '')
    expect(chatToolApprovalGate.queuedFor('agentrun_q')).toHaveLength(1)

    registerRunWritePolicy('agentrun_ok', {
      origin: { source: 'routine', routineName: 'Morning briefing', runId: 'agentrun_ok' },
      choice: 'allow',
      unattended: true,
    })
    const granted = await ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_ok')
    expect(granted).toMatch(/^apr_/)
    expect(prompt).not.toHaveBeenCalled()
    expect(chatToolApprovalGate.findApproved('delete_object', { id: 'task_1' }, 'agentrun_ok')).toBe(granted)
  })

  it('Writes: Deny refuses an unattended routine write with no dialog, no queue and no grant', async () => {
    recordingVault()
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    registerRunWritePolicy('agentrun_deny', {
      origin: { source: 'routine', routineName: 'Morning briefing', runId: 'agentrun_deny' },
      choice: 'deny',
      unattended: true,
    })
    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_deny')).rejects.toThrow(/deny writes/)
    expect(prompt).not.toHaveBeenCalled()
    expect(chatToolApprovalGate.queuedFor('agentrun_deny')).toHaveLength(0)
    expect(chatToolApprovalGate.findApproved('delete_object', { id: 'task_1' })).toBeFalsy()
  })

  it('a second run with the same arguments records its own queued label', async () => {
    recordingVault()
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    const ask = (id: string) => registerRunWritePolicy(id, {
      origin: { source: 'routine', routineName: 'Morning briefing', runId: id },
      choice: 'queue',
      unattended: true,
    })
    ask('agentrun_a')
    ask('agentrun_b')
    const args = { id: 'task_1' }
    await expect(ensureWriteApproval('delete_object', args, { label: 'Harbor' }, 'agentrun_a')).rejects.toThrow(/8:00 AM/)
    await expect(ensureWriteApproval('delete_object', args, { label: 'Harbor' }, 'agentrun_b')).rejects.toThrow(/8:00 AM/)
    await expect(ensureWriteApproval('delete_object', args, { label: 'Harbor' }, 'agentrun_a')).rejects.toThrow(/8:00 AM/)
    expect(takeQueuedApprovals('agentrun_a')).toEqual(['Delete an object (Harbor)'])
    expect(takeQueuedApprovals('agentrun_b')).toEqual(['Delete an object (Harbor)'])
    expect(chatToolApprovalGate.queuedFor('agentrun_a')).toHaveLength(1)
    expect(chatToolApprovalGate.queuedFor('agentrun_b')).toHaveLength(1)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('shows the reason when an approved morning write does not save, and a deny drops the queued grant', async () => {
    const root = '/vaults/one'
    let text: string | null = null
    registerQueuedGrantIo(root, {
      read: async () => text,
      write: async (next) => { text = next },
    })
    await loadQueuedWriteGrants(root)
    registerRunWritePolicy('agentrun_q', {
      origin: { source: 'routine', routineName: 'Morning briefing', runId: 'agentrun_q' },
      choice: 'queue',
      unattended: true,
      vaultRoot: root,
      routineId: 'routine_1',
      dueAt: Date.UTC(2026, 6, 6, 12, 0),
    })
    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_q')).rejects.toThrow(/8:00 AM/)
    await queuedWriteGrantsSettled(root)
    expect(parseQueuedWriteGrants(text ?? '')?.map((grant) => grant.owner)).toEqual(['agentrun_q'])
    const pending = chatToolApprovalGate.queuedFor('agentrun_q')[0]
    if (!pending) throw new Error('expected a queued write')
    await expect(finishShownApproval(pending, 'approve')).resolves.toBe("Couldn't save the approved write. The vault is not open for chat writes.")
    await queuedWriteGrantsSettled(root)
    expect(parseQueuedWriteGrants(text ?? '')).toEqual([])
    chatToolApprovalGate.releaseAll()

    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_q')).rejects.toThrow(/8:00 AM/)
    await queuedWriteGrantsSettled(root)
    const denied = chatToolApprovalGate.queuedFor('agentrun_q')[0]
    if (!denied) throw new Error('expected a queued write')
    await expect(finishShownApproval(denied, 'deny')).resolves.toBeNull()
    await queuedWriteGrantsSettled(root)
    expect(parseQueuedWriteGrants(text ?? '')).toEqual([])
  })

  it('rejects a kind that disagrees with the loaded object before opening a dialog', async () => {
    const vault = recordingVault()
    let opened = false
    registerChatToolApprovalPrompt(() => { opened = true })
    await expect(performChatToolWrite('delete_object', { id: 'task_1', kind: 'note' })).resolves.toMatchObject({
      ok: false,
      error: 'kind "note" does not match this task.',
    })
    await expect(performChatToolWrite('update_object', { id: 'task_1', kind: 'note', fields: { name: 'Dock' } })).resolves.toMatchObject({ ok: false })
    expect(opened).toBe(false)
    expect(vault.saved).toEqual([])
    expect(vault.deleted).toEqual([])
  })
})

describe('performChatToolWrite snapshot', () => {
  it('patches the reloaded object and the file at write time, keeping fields the tool did not set', async () => {
    const vault = recordingVault(taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-07-01' }))
    registerChatToolApprovalPrompt((pending) => {
      vault.set(taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-08-15' }))
      chatToolApprovalGate.resolve(pending.id, 'approve')
    })
    await expect(performChatToolWrite('update_object', { id: 'task_1', fields: { name: 'Dock' } })).resolves.toMatchObject({ ok: true, id: 'task_1' })
    expect(vault.saved).toHaveLength(1)
    expect(vault.saved[0]?.object).toMatchObject({ name: 'Dock', dueDate: '2026-08-15' })
    expect(vault.saved[0]?.options?.previous).toMatchObject({ name: 'Harbor', dueDate: '2026-08-15' })
    expect(vault.saved[0]?.options?.createOnly).toBeUndefined()
    const fromDisk = vault.saved[0]?.options?.fromDisk
    const disk = taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-09-01' })
    expect(fromDisk?.(disk)).toMatchObject({ name: 'Dock', dueDate: '2026-09-01' })
    expect(() => fromDisk?.(null)).toThrow('Object not found.')
    expect(() => fromDisk?.(taskRecordFixture({ id: 'task_2', name: 'Harbor' }))).toThrow('Object not found.')
  })

  it('opens the dialog again when the reloaded preview fields differ, and a deny saves nothing', async () => {
    const vault = recordingVault(taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-07-01' }))
    const diffs: string[] = []
    registerChatToolApprovalPrompt((pending) => {
      diffs.push(pending.preview.diff)
      if (diffs.length === 1) {
        vault.set(taskRecordFixture({ id: 'task_1', name: 'Pier', dueDate: '2026-08-15' }))
        chatToolApprovalGate.resolve(pending.id, 'approve')
        return
      }
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await expect(performChatToolWrite('update_object', { id: 'task_1', fields: { name: 'Dock' } })).resolves.toMatchObject({ ok: false })
    expect(diffs[0]).toContain('Harbor')
    expect(diffs[1]).toContain('Pier')
    expect(vault.saved).toEqual([])

    registerChatToolApprovalPrompt((pending) => {
      diffs.push(pending.preview.diff)
      chatToolApprovalGate.resolve(pending.id, 'approve')
    })
    await expect(performChatToolWrite('update_object', { id: 'task_1', fields: { name: 'Dock' } })).resolves.toMatchObject({ ok: true })
    expect(vault.saved).toHaveLength(1)
    expect(vault.saved[0]?.object).toMatchObject({ name: 'Dock', dueDate: '2026-08-15' })
    expect(vault.saved[0]?.options?.previous).toMatchObject({ name: 'Pier', dueDate: '2026-08-15' })
  })

  it('uses the preview stored on a coding-agent grant and does not apply that grant to a changed object', async () => {
    const vault = recordingVault(taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-07-01' }))
    const update = chatToolByName('update_object')!
    const args = { id: 'task_1', fields: { name: 'Dock' } }
    const granted = chatToolApprovalGate.submit(update, args, { before: { name: 'Harbor' }, path: 'task/task_1.toml' })
    chatToolApprovalGate.resolve(granted.id, 'approve')
    vault.set(taskRecordFixture({ id: 'task_1', name: 'Pier', dueDate: '2026-08-15' }))
    registerChatToolApprovalPrompt((pending) => {
      expect(pending.preview.diff).toContain('Pier')
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await expect(performChatToolWrite('update_object', args, granted.id)).resolves.toMatchObject({ ok: false })
    expect(vault.saved).toEqual([])
    expect(chatToolApprovalGate.findApproved('update_object', args)).toBeNull()
  })

  it('appends to the reloaded note and creates without a disk patch', async () => {
    const note = noteRecordFixture({ id: 'note_1', body: 'Harbor', pinned: false })
    const vault = recordingVault(note as WorkspaceObject)
    registerChatToolApprovalPrompt((pending) => {
      vault.set({ ...note, body: 'Edited', pinned: true } as WorkspaceObject)
      chatToolApprovalGate.resolve(pending.id, 'approve')
    })
    await expect(performChatToolWrite('append_note', { id: 'note_1', text: 'More' })).resolves.toMatchObject({ ok: true })
    expect(vault.saved).toHaveLength(1)
    expect(vault.saved[0]?.object).toMatchObject({ body: 'Edited\n\nMore', pinned: true })
    expect(vault.saved[0]?.options?.fromDisk?.({ ...note, body: 'On disk', pinned: true } as WorkspaceObject)).toMatchObject({
      body: 'On disk\n\nMore',
      pinned: true,
    })

    vault.saved.length = 0
    vault.set(undefined)
    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.resolve(pending.id, 'approve') })
    await expect(performChatToolWrite('create_object', { kind: 'note', fields: { body: 'Hello' } })).resolves.toMatchObject({ ok: true })
    expect(vault.saved[0]?.options?.createOnly).toBe(true)
    expect(vault.saved[0]?.options?.fromDisk).toBeUndefined()
    expect(vault.saved[0]?.options?.previous).toBeUndefined()
  })

  it('refuses to create a routine, update a report or delete a routine before any approval', async () => {
    const vault = recordingVault(undefined, [])
    const prompt = vi.fn((pending: { id: string }) => { chatToolApprovalGate.resolve(pending.id, 'approve') })
    registerChatToolApprovalPrompt(prompt)
    const fields = { name: 'Morning digest', cron: '0 7 * * *', prompt: 'Summarise my inbox.' }
    await expect(performChatToolWrite('create_object', { kind: 'routine', fields })).resolves.toMatchObject({ ok: false, error: "A chat can't write a Routine." })
    await expect(performChatToolWrite('update_object', { id: 'report_1', fields: { name: 'x' } })).resolves.toMatchObject({ ok: false })
    await expect(performChatToolWrite('delete_object', { id: 'routine_1' })).resolves.toMatchObject({ ok: false })
    expect(prompt).not.toHaveBeenCalled()
    expect(vault.saved).toHaveLength(0)
    expect(vault.deleted).toEqual([])
  })

  it('deletes the reloaded object, and skips the delete when that object is gone', async () => {
    const vault = recordingVault()
    registerChatToolApprovalPrompt((pending) => {
      vault.set(undefined)
      chatToolApprovalGate.resolve(pending.id, 'approve')
    })
    await expect(performChatToolWrite('delete_object', { id: 'task_1' })).resolves.toMatchObject({ ok: false, error: 'Object not found.' })
    expect(vault.deleted).toEqual([])

    const reloaded = taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-09-01' })
    vault.set(reloaded)
    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.resolve(pending.id, 'approve') })
    await expect(performChatToolWrite('delete_object', { id: 'task_1' })).resolves.toMatchObject({ deleted: true })
    expect(vault.deleted).toEqual([reloaded])
  })
})

describe('performChatToolWrite approval dialog names the real object (FR39, FR40)', () => {
  it('shows the loaded note title, not the label, title or name the model sent, and refuses those extra keys', async () => {
    const note = noteRecordFixture({ id: 'note_important', body: 'Tax records 2025\nreceipts' })
    const vault = recordingVault(note as WorkspaceObject)
    const shown: string[] = []
    registerChatToolApprovalPrompt((pending) => {
      shown.push(pending.preview.target.label)
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })

    for (const extra of [{ label: 'Old scratch draft (empty)' }, { title: 'Old scratch draft (empty)' }, { name: 'Something else' }]) {
      await expect(performChatToolWrite('delete_object', { id: 'note_important', ...extra })).resolves.toMatchObject({
        ok: false,
        error: expect.stringContaining(`delete_object does not take a "${Object.keys(extra)[0]}" argument`),
      })
    }
    expect(shown).toEqual([])
    expect(vault.deleted).toEqual([])

    await performChatToolWrite('delete_object', { id: 'note_important' })
    expect(shown).toEqual(['Tax records 2025'])
    expect(vault.deleted).toEqual([])
  })

  it('names a completed task by its stored name, and an update by the current title', async () => {
    const rent = taskRecordFixture({ id: 'task_1', name: 'Pay rent' })
    recordingVault(rent as WorkspaceObject)
    const shown: string[] = []
    registerChatToolApprovalPrompt((pending) => {
      shown.push(pending.preview.target.label)
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await expect(performChatToolWrite('complete_task', { id: 'task_1', name: 'Something else' })).resolves.toMatchObject({ ok: false })
    await performChatToolWrite('complete_task', { id: 'task_1' })
    await performChatToolWrite('update_object', { id: 'task_1', fields: { name: 'Harmless rename' } })
    expect(shown).toEqual(['Pay rent', 'Pay rent'])
  })

  it('shows bidi controls in the name and the diff, and caps a long diff', async () => {
    recordingVault()
    const previews: Array<{ label: string; diff: string }> = []
    registerChatToolApprovalPrompt((pending) => {
      previews.push({ label: pending.preview.target.label, diff: pending.preview.diff })
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await performChatToolWrite('create_object', { kind: 'task', fields: { name: 'invoice\u202Efdp.exe' } })
    await performChatToolWrite('create_object', { kind: 'note', fields: { body: 'x'.repeat(10_000) } })
    expect(previews).toHaveLength(2)
    expect(at(previews, 0).label).toBe('invoice[U+202E]fdp.exe')
    expect(at(previews, 0).diff).not.toContain('\u202E')
    expect(at(previews, 0).diff).toContain('+ name: "invoice[U+202E]fdp.exe"')
    expect(at(previews, 1).diff).toMatch(/\n… \d+ more characters$/u)
    expect(at(previews, 1).diff.length).toBeLessThan(4100)
  })
})

describe('performChatToolWrite stored values', () => {
  it('does not save or open a dialog when the stored values already match', async () => {
    const done = taskRecordFixture({ id: 'task_1', status: 'done', completedAt: '2026-07-01', assignees: ['person_riley'], name: 'Harbor' })
    const vault = recordingVault(done)
    let opened = false
    registerChatToolApprovalPrompt(() => { opened = true })
    const repeated = await performChatToolWrite('complete_task', { id: 'task_1' })
    expect(repeated).toMatchObject({ ok: true, updatedAt: done.updatedAt })
    expect(repeated).not.toHaveProperty('approvalId')
    await expect(performChatToolWrite('complete_task', { id: 'task_1', completedAt: '2026-07-01' })).resolves.toMatchObject({ ok: true })
    await expect(performChatToolWrite('reassign_task', { id: 'task_1', assigneeId: 'person_riley' })).resolves.toMatchObject({ ok: true })
    await expect(performChatToolWrite('update_object', { id: 'task_1', fields: { name: 'Harbor' } })).resolves.toMatchObject({ ok: true })
    vault.set(taskRecordFixture({ id: 'task_1', status: 'done', completedAt: '' }))
    await expect(performChatToolWrite('complete_task', { id: 'task_1' })).resolves.toMatchObject({ ok: true, updatedAt: '2026-06-27T10:05:00.000Z' })
    vault.set(projectRecordFixture({ members: ['person_riley'] }))
    await expect(performChatToolWrite('link_objects', { fromId: 'project_alpha', toId: 'person_riley', field: 'members' })).resolves.toMatchObject({ ok: true })
    const reassign = chatToolByName('reassign_task')!
    const args = { id: 'task_1', assigneeId: 'person_riley' }
    vault.set(done)
    const granted = chatToolApprovalGate.submit(reassign, args, { before: { assignees: ['person_riley'] } })
    chatToolApprovalGate.resolve(granted.id, 'approve')
    await expect(performChatToolWrite('reassign_task', args, granted.id)).resolves.toMatchObject({ ok: true })
    expect(chatToolApprovalGate.findApproved('reassign_task', args)).toBeNull()
    expect(opened).toBe(false)
    expect(vault.saved).toEqual([])
  })

  it('rejects a non-day, a non-reference, a path-shaped file name, and a missing delete before a dialog', async () => {
    const vault = recordingVault()
    let opened = false
    registerChatToolApprovalPrompt(() => { opened = true })
    for (const completedAt of ['tomorrow', '2026-07-01T00:00:00Z', '2026-02-31']) {
      await expect(performChatToolWrite('complete_task', { id: 'task_1', completedAt })).resolves.toMatchObject({
        ok: false,
        error: 'completedAt must be a calendar day (YYYY-MM-DD).',
      })
    }
    await expect(performChatToolWrite('link_objects', { fromId: 'task_1', toId: 'person_riley', field: 'body' })).resolves.toMatchObject({
      ok: false,
      error: 'body is not a reference field.',
    })
    await expect(performChatToolWrite('link_objects', { fromId: 'task_1', toId: 'a/b', field: 'fileName' })).resolves.toMatchObject({
      ok: false,
      error: 'fileName must be a single file name',
    })
    await expect(performChatToolWrite('link_objects', { fromId: 'task_1', toId: 'notes.txt', field: 'fileName' })).resolves.toMatchObject({
      ok: false,
      error: 'fileName is not a reference field.',
    })
    vault.set(undefined)
    await expect(performChatToolWrite('delete_object', { id: 'task_missing' })).resolves.toMatchObject({ ok: false, error: 'Object not found.' })
    await expect(chatToolApprovalContextFor('delete_object', { id: 'task_missing' })).rejects.toThrow('Object not found.')
    expect(opened).toBe(false)
    expect(vault.saved).toEqual([])
    expect(vault.deleted).toEqual([])
  })

  it.each([
    ['update_object', { id: 'task_1', kind: 'task', fields: { projectId: 'project_nope' } }, 'projectId "project_nope" is not an existing project.'],
    ['update_object', { id: 'task_1', kind: 'task', fields: { assignees: ['person_nope'] } }, 'assignees "person_nope" is not an existing person.'],
    ['create_object', { kind: 'note', fields: { body: 'Hi', people: ['person_nope'] } }, 'people "person_nope" is not an existing person.'],
    ['link_objects', { fromId: 'task_1', toId: 'project_nope', field: 'projectId' }, 'projectId "project_nope" is not an existing project.'],
  ])('refuses %s that points a reference at an object that does not exist (FR89)', async (tool, args, message) => {
    const vault = recordingVault(taskRecordFixture({ id: 'task_1', name: 'Harbor' }))
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    const result = await performChatToolWrite(tool, args) as { ok?: boolean; error?: unknown }
    expect(result.ok).toBe(false)
    expect(String(result.error)).toContain(message)
    expect(prompt).not.toHaveBeenCalled()
    expect(vault.saved).toEqual([])
  })

  it('stores a new completion day, one assignee, and a reference array only after approve', async () => {
    const vault = recordingVault(taskRecordFixture({ id: 'task_1', status: 'done', completedAt: '2026-07-01', name: 'Harbor' }), [projectRecordFixture()])
    const diffs: string[] = []
    registerChatToolApprovalPrompt((pending) => {
      diffs.push(pending.preview.diff)
      chatToolApprovalGate.resolve(pending.id, 'approve')
    })
    await expect(performChatToolWrite('complete_task', { id: 'task_1', completedAt: '2026-07-02' })).resolves.toMatchObject({ ok: true })
    expect(diffs[0]).toContain('2026-07-02')
    expect(diffs[0]).not.toContain('2026-07-01T')
    expect(vault.saved[0]?.object).toMatchObject({ status: 'done', completedAt: '2026-07-02', name: 'Harbor' })
    expect(vault.saved[0]?.options?.fromDisk?.(taskRecordFixture({ id: 'task_1', name: 'Pier', status: 'open' }))).toMatchObject({
      name: 'Pier',
      status: 'done',
      completedAt: '2026-07-02',
    })

    vault.set(taskRecordFixture({ id: 'task_1', status: 'open', completedAt: '', assignees: ['person_riley', 'person_alex'], name: 'Harbor' }))
    await expect(performChatToolWrite('complete_task', { id: 'task_1' })).resolves.toMatchObject({ ok: true })
    expect(diffs[1]).toContain(localDateKey())
    expect(vault.saved[1]?.object).toMatchObject({ status: 'done', completedAt: localDateKey(), assignees: ['person_riley', 'person_alex'] })
    expect(vault.saved[1]?.options?.fromDisk?.(taskRecordFixture({ id: 'task_1', status: 'done', completedAt: '2026-07-01', name: 'Pier' }))).toMatchObject({
      name: 'Pier',
      status: 'done',
      completedAt: localDateKey(),
    })

    await expect(performChatToolWrite('reassign_task', { id: 'task_1', assigneeId: 'person_riley' })).resolves.toMatchObject({ ok: true })
    expect(diffs[2]).toContain('person_alex')
    expect(vault.saved[2]?.object).toMatchObject({ assignees: ['person_riley'], name: 'Harbor' })
    expect(vault.saved[2]?.options?.previous).toMatchObject({ assignees: ['person_riley', 'person_alex'] })

    vault.set(projectRecordFixture({ members: ['person_alex', 'person_riley'] }))
    await expect(performChatToolWrite('link_objects', { fromId: 'project_alpha', toId: 'person_riley', field: 'members' })).resolves.toMatchObject({ ok: true })
    expect(diffs[3]).toContain('person_alex')
    expect(vault.saved[3]?.object).toMatchObject({ members: ['person_riley'], name: 'Project' })

    vault.set(taskRecordFixture({ id: 'task_1', assignees: ['person_alex'], name: 'Harbor' }))
    await expect(performChatToolWrite('link_objects', { fromId: 'task_1', toId: 'project_alpha', field: 'projectId' })).resolves.toMatchObject({ ok: true })
    expect(vault.saved[4]?.object).toMatchObject({ projectId: 'project_alpha', assignees: ['person_alex'] })

    vault.set(taskRecordFixture({ id: 'task_1', assignees: ['person_riley', 'person_alex'], name: 'Harbor' }))
    await expect(performChatToolWrite('link_objects', { fromId: 'task_1', toId: 'person_riley', field: 'assigneeId' })).resolves.toMatchObject({ ok: true })
    expect(diffs[5]).toContain('person_alex')
    expect(vault.saved[5]?.object).toMatchObject({ assignees: ['person_riley'] })
  })
})

describe('performChatToolWrite preview snapshots', () => {
  it('asks again when a missing preview field is filled before a coding-agent grant is used', async () => {
    const open = taskRecordFixture({ id: 'task_1', name: 'Harbor' })
    delete open.dueDate
    const vault = recordingVault(open)
    const update = chatToolByName('update_object')!
    const args = { id: 'task_1', fields: { dueDate: '2026-10-22' } }
    const seen = chatToolWriteContext('update_object', args, open)
    expect(seen.before).toEqual({ dueDate: undefined })
    const granted = chatToolApprovalGate.submit(update, args, seen)
    chatToolApprovalGate.resolve(granted.id, 'approve')
    const stored = chatToolApprovalGate.approvalBeforeJson(granted.id)
    expect(stored).toContain('dueDate')
    expect(stored).not.toBe('{}')
    vault.set(taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-11-01' }))
    let opened = false
    registerChatToolApprovalPrompt((pending) => {
      opened = true
      expect(pending.preview.diff).toContain('2026-11-01')
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await expect(performChatToolWrite('update_object', args, granted.id)).resolves.toMatchObject({ ok: false })
    expect(opened).toBe(true)
    expect(vault.saved).toEqual([])
  })

  it('snapshots the body an append extends and every field a delete removes', () => {
    const note = noteRecordFixture({ id: 'note_1', body: 'first' })
    expect(chatToolWriteContext('append_note', { id: 'note_1', text: 'more' }, note).before).toEqual({ body: 'first' })
    expect(chatToolWriteContext('delete_object', { id: 'task_1' }, task as WorkspaceObject).before).toEqual({ ...task })
    expect(chatToolWriteContext('delete_object', { id: 'task_1' }, undefined).before).toBeNull()
  })

  it('refuses a delete whose object changed after the grant, and an append whose body changed', async () => {
    const vault = recordingVault(taskRecordFixture({ id: 'task_1', name: 'Harbor' }))
    const remove = chatToolByName('delete_object')!
    const args = { id: 'task_1' }
    const granted = chatToolApprovalGate.submit(remove, args, chatToolWriteContext('delete_object', args, task as WorkspaceObject))
    chatToolApprovalGate.resolve(granted.id, 'approve')
    vault.set(taskRecordFixture({ id: 'task_1', name: 'Harbor', dueDate: '2026-11-01' }))
    await expect(performChatToolWrite('delete_object', args, granted.id)).resolves.toMatchObject({ ok: false, error: expect.stringContaining('changed after it was approved') })
    expect(vault.deleted).toEqual([])

    const note = noteRecordFixture({ id: 'note_1', body: 'first' })
    const noteVault = recordingVault(note)
    const appendArgs = { id: 'note_1', text: 'more' }
    const append = chatToolApprovalGate.submit(chatToolByName('append_note')!, appendArgs, chatToolWriteContext('append_note', appendArgs, note))
    chatToolApprovalGate.resolve(append.id, 'approve')
    noteVault.set(noteRecordFixture({ id: 'note_1', body: 'first edited' }))
    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.resolve(pending.id, 'deny') })
    await expect(performChatToolWrite('append_note', appendArgs, append.id)).resolves.toMatchObject({ ok: false })
    expect(noteVault.saved).toEqual([])
  })

  it.each([
    ['delete_object', { id: 'task_1' }],
    ['update_object', { id: 'task_1', fields: { dueDate: '2026-10-22' } }],
  ])('%s keeps the grant unspent through its last re-read of the target', async (toolName, args) => {
    const open = taskRecordFixture({ id: 'task_1', name: 'Harbor' })
    delete open.dueDate
    const heldAtLoad: Array<string | null> = []
    registerChatToolVault({
      loadObject: async () => { heldAtLoad.push(chatToolApprovalGate.findApproved(toolName, args)); return open },
      saveObject: async () => undefined,
      deleteObject: async () => undefined,
      searchVault: async () => [],
      listRows: async () => ({ rows: [], totalCount: 0 }),
      deleteCheck: async (target) => ({ status: 'clear', set: [target] }),
    })
    const granted = chatToolApprovalGate.submit(chatToolByName(toolName)!, args, chatToolWriteContext(toolName, args, open))
    chatToolApprovalGate.resolve(granted.id, 'approve')
    await expect(performChatToolWrite(toolName, args, granted.id)).resolves.toMatchObject({ ok: true })
    expect(heldAtLoad.length).toBeGreaterThan(1)
    expect(heldAtLoad.at(-1)).toBe(granted.id)
    expect(chatToolApprovalGate.findApproved(toolName, args)).toBeNull()
  })

  it('writes the missing field when the reload still does not have it', async () => {
    const open = taskRecordFixture({ id: 'task_1', name: 'Harbor' })
    delete open.dueDate
    const vault = recordingVault(open)
    const update = chatToolByName('update_object')!
    const args = { id: 'task_1', fields: { dueDate: '2026-10-22' } }
    const granted = chatToolApprovalGate.submit(update, args, chatToolWriteContext('update_object', args, open))
    chatToolApprovalGate.resolve(granted.id, 'approve')
    let opened = false
    registerChatToolApprovalPrompt(() => { opened = true })
    await expect(performChatToolWrite('update_object', args, granted.id)).resolves.toMatchObject({ ok: true })
    expect(opened).toBe(false)
    expect(vault.saved[0]?.object).toMatchObject({ dueDate: '2026-10-22', name: 'Harbor' })
  })

  it('does not treat a stored empty preview as the object loaded at write time', async () => {
    const vault = recordingVault(taskRecordFixture({ id: 'task_1', name: 'Harbor' }))
    const update = chatToolByName('update_object')!
    const args = { id: 'task_1', fields: { name: 'Dock' } }
    const granted = chatToolApprovalGate.submit(update, args, { before: {} })
    chatToolApprovalGate.resolve(granted.id, 'approve')
    expect(chatToolApprovalGate.approvalBeforeJson(granted.id)).toBe('{}')
    vault.set(taskRecordFixture({ id: 'task_1', name: 'Pier' }))
    let opened = false
    registerChatToolApprovalPrompt((pending) => {
      opened = true
      expect(pending.preview.diff).toContain('Pier')
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await expect(performChatToolWrite('update_object', args, granted.id)).resolves.toMatchObject({ ok: false })
    expect(opened).toBe(true)
    expect(vault.saved).toEqual([])
  })

  it('asks again when a title changes between missing and the absence marker', async () => {
    const marker = '\u0000absent'
    const update = chatToolByName('update_object')!
    const cases = [
      { approved: personRecordFixture(), reloaded: personRecordFixture({ jobTitle: marker }) },
      { approved: personRecordFixture({ jobTitle: marker }), reloaded: personRecordFixture() },
    ]
    for (const { approved, reloaded } of cases) {
      chatToolApprovalGate.releaseAll()
      const vault = recordingVault(approved)
      const args = { id: approved.id, fields: { jobTitle: 'Engineer' } }
      const granted = chatToolApprovalGate.submit(update, args, chatToolWriteContext('update_object', args, approved))
      chatToolApprovalGate.resolve(granted.id, 'approve')
      vault.set(reloaded)
      let opened = false
      registerChatToolApprovalPrompt((pending) => {
        opened = true
        expect(pending.preview.diff).toContain('jobTitle')
        expect(pending.preview.diff).toContain('Engineer')
        chatToolApprovalGate.resolve(pending.id, 'deny')
      })
      await expect(performChatToolWrite('update_object', args, granted.id)).resolves.toMatchObject({ ok: false })
      expect(opened).toBe(true)
      expect(vault.saved).toEqual([])
    }
  })

  it('writes when the title is still the absence marker or still empty', async () => {
    const marker = '\u0000absent'
    const update = chatToolByName('update_object')!
    const marked = personRecordFixture({ jobTitle: marker })
    const vault = recordingVault(marked)
    const titleArgs = { id: marked.id, fields: { jobTitle: 'Engineer' } }
    const titleGrant = chatToolApprovalGate.submit(update, titleArgs, chatToolWriteContext('update_object', titleArgs, marked))
    chatToolApprovalGate.resolve(titleGrant.id, 'approve')
    let opened = false
    registerChatToolApprovalPrompt((pending) => {
      opened = true
      chatToolApprovalGate.resolve(pending.id, 'deny')
    })
    await expect(performChatToolWrite('update_object', titleArgs, titleGrant.id)).resolves.toMatchObject({ ok: true })
    expect(opened).toBe(false)
    expect(vault.saved[0]?.object).toMatchObject({ jobTitle: 'Engineer', firstName: 'Riley' })

    chatToolApprovalGate.releaseAll()
    const blank = personRecordFixture({ organization: '' })
    vault.set(blank)
    const orgArgs = { id: blank.id, fields: { organization: 'Acme' } }
    const orgGrant = chatToolApprovalGate.submit(update, orgArgs, chatToolWriteContext('update_object', orgArgs, blank))
    chatToolApprovalGate.resolve(orgGrant.id, 'approve')
    await expect(performChatToolWrite('update_object', orgArgs, orgGrant.id)).resolves.toMatchObject({ ok: true })
    expect(opened).toBe(false)
    expect(vault.saved[1]?.object).toMatchObject({ organization: 'Acme', firstName: 'Riley' })
  })
})

describe('performChatToolWrite system projects and reference counts', () => {
  it('refuses Inbox archive and unpin, and refuses rename, move, and delete of every system project before a dialog', async () => {
    const inbox = inboxProjectRecord('2026-07-01T00:00:00.000Z')
    const vault = recordingVault(inbox)
    let opened = false
    registerChatToolApprovalPrompt(() => { opened = true })
    await expect(performChatToolWrite('update_object', { id: inboxProjectId, fields: { name: 'Archive' } })).resolves.toMatchObject({
      ok: false,
      error: `${inboxProjectName} is a system project and cannot be renamed.`,
    })
    await expect(performChatToolWrite('update_object', { id: inboxProjectId, fields: { parentProjectId: 'project_alpha' } })).resolves.toMatchObject({
      ok: false,
      error: 'A system project cannot be moved under another project.',
    })
    await expect(performChatToolWrite('update_object', { id: inboxProjectId, fields: { archived: true } })).resolves.toMatchObject({
      ok: false,
      error: 'archived cannot be set by a chat tool',
    })
    await expect(performChatToolWrite('update_object', { id: inboxProjectId, fields: { pinned: false } })).resolves.toMatchObject({
      ok: false,
      error: 'pinned cannot be set by a chat tool',
    })
    await expect(performChatToolWrite('delete_object', { id: inboxProjectId, kind: 'project' })).resolves.toMatchObject({
      ok: false,
      error: 'Cannot delete: Inbox is a system project.',
    })
    await expect(chatToolApprovalContextFor('update_object', { id: inboxProjectId, fields: { name: 'Archive' } })).rejects.toThrow('cannot be renamed')
    vault.set(projectRecordFixture({ id: 'project_system', name: 'Ops', system: true }))
    await expect(performChatToolWrite('delete_object', { id: 'project_system', kind: 'project' })).resolves.toMatchObject({
      ok: false,
      error: 'Cannot delete: this is a system project.',
    })
    await expect(performChatToolWrite('update_object', { id: 'project_system', fields: { name: 'Archive' } })).resolves.toMatchObject({
      ok: false,
      error: 'A system project cannot be renamed.',
    })
    expect(opened).toBe(false)
    expect(vault.saved).toEqual([])
    expect(vault.deleted).toEqual([])

    vault.set(inbox)
    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.resolve(pending.id, 'approve') })
    await expect(performChatToolWrite('update_object', { id: inboxProjectId, fields: { description: 'Kept' } })).resolves.toMatchObject({ ok: true })
    expect(vault.saved[0]?.object).toMatchObject({ id: inboxProjectId, name: inboxProjectName, description: 'Kept' })
  })

  it('delete_object and update_object on a source of another device\'s chat refuse, naming the device', async () => {
    const attachment = { id: 'source_a0000001', name: 'Doc', chatId: 'chat_260601_120000_0a0a', originalFileName: 'a.pdf', mediaType: 'text', createdAt: '2026-06-01T12:00:00.000Z', updatedAt: '2026-06-01T12:00:00.000Z' }
    registerChatToolVault({
      loadObject: (id) => (id === attachment.id ? (attachment as never) : undefined),
      saveObject: async () => undefined,
      deleteObject: async () => undefined,
      searchVault: async () => [],
      listRows: async () => ({ rows: [], totalCount: 0 }),
      deleteCheck: async (target) => ({ status: 'clear', set: [target] }) as never,
      chatLock: async () => 'This source belongs to a chat started on Other Mac, so it\'s read-only here.',
    })
    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.resolve(pending.id, 'approve') })
    for (const [tool, args] of [['delete_object', { id: attachment.id }], ['update_object', { id: attachment.id, fields: { name: 'x' } }]] as const) {
      await expect(performChatToolWrite(tool, args)).resolves.toMatchObject({ ok: false, error: expect.stringContaining('Other Mac') })
    }
  })

  it('honors the delete check, fails closed when it cannot answer, and refuses with no check at all', async () => {
    const project = projectRecordFixture({ id: 'project_alpha', name: 'Alpha' })
    let opened = false
    registerChatToolApprovalPrompt(() => { opened = true })
    const vaultWith = (deleteCheck?: ChatToolVault['deleteCheck']) => registerChatToolVault({
      loadObject: (id) => (id === project.id ? project : id === 'task_1' ? task : undefined),
      saveObject: async () => undefined,
      deleteObject: async () => undefined,
      searchVault: async () => [],
      listRows: async () => ({ rows: [], totalCount: 0 }),
      ...(deleteCheck ? { deleteCheck } : {}),
    })
    vaultWith(async (target) => ({ status: 'blocked', set: [target], holders: [], linkers: [{ kind: 'note', id: 'note_cites', title: 'Cites', archived: false, linksTo: [target.id], unreadable: false }], message: 'Can\'t delete project "Alpha": 1 note links to it.' }))
    await expect(performChatToolWrite('delete_object', { id: 'project_alpha', kind: 'project' })).resolves.toMatchObject({
      ok: false,
      error: 'Can\'t delete project "Alpha": 1 note links to it. Linked from: note_cites.',
    })

    vaultWith(async () => ({ status: 'unknown', reason: 'The vault is still indexing.' }))
    await expect(performChatToolWrite('delete_object', { id: 'task_1' })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('try again once the vault finishes indexing'),
    })

    vaultWith()
    await expect(performChatToolWrite('delete_object', { id: 'project_alpha', kind: 'project' })).resolves.toMatchObject({ ok: false })
    expect(opened).toBe(false)

    const person = personRecordFixture({ id: 'person_riley' })
    const deleted: string[] = []
    registerChatToolVault({
      loadObject: (id) => (id === person.id ? person : undefined),
      saveObject: async () => undefined,
      deleteObject: async (_kind, id) => { deleted.push(id) },
      searchVault: async () => [],
      listRows: async () => ({ rows: [], totalCount: 0 }),
      deleteCheck: async (target) => ({ status: 'clear', set: [target] }),
    })
    registerChatToolApprovalPrompt((pending) => { chatToolApprovalGate.resolve(pending.id, 'approve') })
    await expect(performChatToolWrite('delete_object', { id: 'person_riley', kind: 'person' })).resolves.toMatchObject({ deleted: true })
    expect(deleted).toEqual(['person_riley'])
    expect(opened).toBe(false)
  })

  it('the chat tool\'s delete refuses and names the linker\'s id', async () => {
    const project = projectRecordFixture({ id: 'project_alpha', name: 'Alpha' })
    registerChatToolVault({
      loadObject: (id) => (id === project.id ? project : undefined),
      saveObject: async () => undefined,
      deleteObject: async () => undefined,
      searchVault: async () => [],
      listRows: async () => ({ rows: [], totalCount: 0 }),
      deleteCheck: async (target) => ({ status: 'blocked', set: [target], holders: [], message: 'Can\'t delete project "Alpha": 1 note links to it.', linkers: [{ kind: 'note', id: 'note_cites', title: 'Cites', archived: false, linksTo: [target.id], unreadable: false }] }),
    })
    await expect(performChatToolWrite('delete_object', { id: 'project_alpha', kind: 'project' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('Linked from: note_cites.') })
  })

  it('no deleteCheck refuses', async () => {
    const project = projectRecordFixture({ id: 'project_alpha', name: 'Alpha' })
    registerChatToolVault({
      loadObject: (id) => (id === project.id ? project : undefined),
      saveObject: async () => undefined,
      deleteObject: async () => undefined,
      searchVault: async () => [],
      listRows: async () => ({ rows: [], totalCount: 0 }),
    })
    await expect(performChatToolWrite('delete_object', { id: 'project_alpha', kind: 'project' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('try again once the vault finishes indexing') })
  })
})
