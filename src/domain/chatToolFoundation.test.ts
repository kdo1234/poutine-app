import { describe, expect, it } from 'vitest'
import { objectKinds } from './objectKindConfig'
import { peopleContextDescription } from './peopleContext'
import { objectReferenceUrlPrefix } from './objectReferenceLinks'
import {
  chatToolByName,
  chatToolCatalog,
  chatToolObjectKinds,
  chatToolWritableKinds,
  chatToolObjectUrlPrefix,
  offeredChatTools,
} from './chatToolDefinitions'
import { checkJsonSchema } from './chatToolSchemaCheck'
import { ChatToolApprovalGate, approvalActor, approvalHeading, buildToolWritePreview, formatApprovalTimeLeft, consumeWriteApproval, nextUnattendedApprovalAt, previewSnapshot, queuedApprovalsReportNote, routineWriteApprovalNote, writeArgumentError } from './chatToolApproval'
import { stableJsonValue } from './stableJson'
import { at } from '../test/at';

const annotationKeys = ['title', 'readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const

describe('chat tool catalog', () => {
  it('covers every vault kind and the object deep-link prefix', () => {
    expect([...chatToolObjectKinds]).toEqual(objectKinds)
    expect(chatToolObjectUrlPrefix).toBe(objectReferenceUrlPrefix)
    const create = chatToolByName('create_object')
    expect(at(create?.inputSchema.properties ?? {}, 'kind').enum).toEqual(chatToolWritableKinds)
    expect(chatToolWritableKinds).toEqual(chatToolObjectKinds.filter((kind) => !['routine', 'report', 'study', 'learnday', 'learnpack'].includes(kind)))
  })

  it('gives every tool annotations and schemas, and offers the reads and the writes', () => {
    const names = new Set<string>()
    for (const tool of chatToolCatalog()) {
      expect(names.has(tool.name), tool.name).toBe(false)
      names.add(tool.name)
      expect(Object.keys(tool.annotations).sort()).toEqual([...annotationKeys].sort())
      expect(tool.annotations.openWorldHint).toBe(false)
      expect(tool.annotations.readOnlyHint).toBe(tool.effect === 'read')
      expect(tool.annotations.destructiveHint).toBe(tool.effect === 'delete')
      expect(tool.inputSchema.type).toBe('object')
      expect(tool.inputSchema.additionalProperties).toBe(false)
      expect(tool.outputSchema.type).toBe('object')
      expect(tool.outputSchema.properties?.provenance).toBeTruthy()
    }
    expect(offeredChatTools().map((tool) => tool.name)).toEqual([
      'current_date', 'query_tasks', 'query_notes', 'query_people', 'query_projects',
      'query_transcripts', 'query_chats', 'query_browser_history', 'query_day',
      'search_vault', 'list_objects', 'read_object',
      'create_object', 'update_object', 'delete_object', 'link_objects',
      'run_routine', 'list_routine_runs', 'list_message_sources', 'read_source',
      'complete_task', 'reassign_task', 'append_note',
    ])
    expect(offeredChatTools().filter((tool) => tool.effect === 'read').every((tool) => tool.annotations.readOnlyHint)).toBe(true)
    expect(offeredChatTools().some((tool) => tool.annotations.readOnlyHint === false)).toBe(true)
  })

  it('matches the people search sentence and describes task filters', () => {
    expect(chatToolByName('query_people')?.description).toBe(peopleContextDescription)
    const tasks = chatToolByName('query_tasks')
    expect(at(tasks?.inputSchema.properties ?? {}, 'due').enum).toEqual(['all', 'overdue', 'today', 'upcoming', 'none'])
    expect(tasks?.inputSchema.required).toEqual(['query'])
    expect(chatToolByName('query_day')?.description).toMatch(/papers/u)
  })
})

describe('chat tool schemas', () => {
  it('rejects a missing task query, a bad kind, and an extra field', () => {
    const tasks = chatToolByName('query_tasks')!
    expect(checkJsonSchema(tasks.inputSchema, {})).toMatch(/query is required/u)
    expect(checkJsonSchema(tasks.inputSchema, { query: '' })).toMatch(/too short/u)
    expect(checkJsonSchema(tasks.inputSchema, { query: 'harbor', due: 'overdue', limit: 10, offset: 0 })).toBeNull()
    const search = chatToolByName('search_vault')!
    expect(checkJsonSchema(search.inputSchema, { query: 'harbor', kinds: ['nope'] })).toMatch(/must be one of/u)
    expect(checkJsonSchema(search.inputSchema, { query: 'harbor', kinds: ['team', 'source'] })).toBeNull()
    expect(checkJsonSchema(tasks.inputSchema, { query: 'harbor', mergedIds: ['x'] })).toMatch(/not a property/u)
  })
})

describe('chat tool approval', () => {
  it('words the time left as m:ss and never below zero (D-SJ4)', () => {
    expect([120_000, 61_500, 999, 0, -5].map(formatApprovalTimeLeft)).toEqual(['2:00', '1:02', '0:01', '0:00', '0:00'])
  })


  const gateOptions = () => {
    const jobs: Array<{ fn: () => void; cancelled: boolean }> = []
    return {
      jobs,
      schedule(fn: () => void) {
        const job = { fn, cancelled: false }
        jobs.push(job)
        return { cancel: () => { job.cancelled = true } }
      },
    }
  }

  it('shows the tool, the target, and a field diff, and writes only after approve', async () => {
    const update = chatToolByName('update_object')!
    const args = { id: 'task_a', kind: 'task', fields: { status: 'done' } }
    const preview = buildToolWritePreview(update, args, { before: { status: 'open', name: 'Harbor' }, path: 'task/task_a.toml', label: 'Harbor' })
    expect(preview.title).toBe('Update an object')
    expect(preview.target).toMatchObject({ id: 'task_a', kind: 'task', path: 'task/task_a.toml', label: 'Harbor' })
    expect(preview.diff).toContain('- status: "open"')
    expect(preview.diff).toContain('+ status: "done"')
    expect(preview.destructive).toBe(false)

    const clock = gateOptions()
    const gate = new ChatToolApprovalGate({ timeoutMs: 50, schedule: clock.schedule })
    const pending = gate.submit(update, args, { before: { status: 'open' }, path: 'task/task_a.toml', label: 'Harbor' })
    expect(consumeWriteApproval(gate, pending.id, 'update_object', args)).toBe(false)
    gate.resolve(pending.id, 'approve')
    await expect(pending.decision).resolves.toBe('approve')
    expect(consumeWriteApproval(gate, pending.id, 'complete_task', args)).toBe(false)
    expect(consumeWriteApproval(gate, pending.id, 'update_object', { fields: { status: 'done' }, kind: 'task', id: 'task_a' })).toBe(true)
    expect(consumeWriteApproval(gate, pending.id, 'update_object', args)).toBe(false)
  })

  it('labels a delete with the loaded kind and path when the arguments name another kind', () => {
    const remove = chatToolByName('delete_object')!
    const preview = buildToolWritePreview(remove, { id: 'task_1', kind: 'note' }, { kind: 'task', path: 'task/task_1.toml' })
    expect(preview.target).toMatchObject({ id: 'task_1', kind: 'task', path: 'task/task_1.toml' })
    expect(preview.diff).toContain('delete task task_1')
  })

  it('does not grant a write on deny, or on a grant spent after it lapsed', async () => {
    const remove = chatToolByName('delete_object')!
    const args = { id: 'note_a', kind: 'note' }
    const clock = gateOptions()
    const gate = new ChatToolApprovalGate({ timeoutMs: 50, schedule: clock.schedule })
    const denied = gate.submit(remove, args, { label: 'Standup' })
    expect(denied.preview.destructive).toBe(true)
    expect(denied.preview.diff).toContain('delete note note_a')
    gate.resolve(denied.id, 'deny')
    await expect(denied.decision).resolves.toBe('deny')
    expect(consumeWriteApproval(gate, denied.id, 'delete_object', args)).toBe(false)

    // An approved grant nothing spends lapses when its timer runs; a late spend then grants nothing.
    const lapsed = gate.submit(remove, args)
    gate.resolve(lapsed.id, 'approve')
    clock.jobs.at(-1)?.fn()
    expect(consumeWriteApproval(gate, lapsed.id, 'delete_object', args)).toBe(false)
  })

  it('a chat\'s dialog has no expiry: it waits until answered, and only an approved grant gets a timer', async () => {
    const remove = chatToolByName('delete_object')!
    const clock = gateOptions()
    const gate = new ChatToolApprovalGate({ timeoutMs: 120, schedule: clock.schedule })
    const first = gate.submit(remove, { id: 'note_a', kind: 'note' })
    const second = gate.submit(remove, { id: 'note_b', kind: 'note' })
    expect(clock.jobs).toHaveLength(0)
    gate.resolve(first.id, 'approve')
    expect(clock.jobs).toHaveLength(1)
    gate.resolve(second.id, 'deny')
    await expect(second.decision).resolves.toBe('deny')
  })

  it('keeps a grant on one tool and drops it when the run or the timer ends', async () => {
    const remove = chatToolByName('delete_object')!
    const complete = chatToolByName('complete_task')!
    const args = { id: 'task_1' }
    const clock = gateOptions()
    const gate = new ChatToolApprovalGate({ timeoutMs: 50, schedule: clock.schedule })
    const pending = gate.submit(remove, args, {}, 'run-1')
    gate.resolve(pending.id, 'approve')
    expect(gate.findApproved('complete_task', args, 'run-1')).toBeNull()
    expect(gate.findApproved('delete_object', args, 'run-1')).toBe(pending.id)
    expect(consumeWriteApproval(gate, pending.id, 'complete_task', args)).toBe(false)
    expect(consumeWriteApproval(gate, pending.id, 'delete_object', args)).toBe(true)

    const leftover = gate.submit(complete, args, {}, 'run-2')
    gate.resolve(leftover.id, 'approve')
    gate.releaseOwner('run-2')
    expect(consumeWriteApproval(gate, leftover.id, 'complete_task', args)).toBe(false)
    expect(gate.findApproved('complete_task', args)).toBeNull()

    const timed = gate.submit(remove, args, {}, 'run-3')
    gate.resolve(timed.id, 'approve')
    clock.jobs.at(-1)?.fn()
    expect(consumeWriteApproval(gate, timed.id, 'delete_object', args)).toBe(false)

    const other = gate.submit(remove, { id: 'task_2' })
    gate.resolve(other.id, 'approve')
    gate.releaseAll()
    expect(consumeWriteApproval(gate, other.id, 'delete_object', { id: 'task_2' })).toBe(false)
  })

  it('refuses a read-only submit and blocks denied fields before a preview would matter', () => {
    const tasks = chatToolByName('query_tasks')!
    const gate = new ChatToolApprovalGate({ schedule: () => ({ cancel() {} }) })
    expect(() => gate.submit(tasks, { query: 'harbor' })).toThrow(/Read-only/u)
    const update = chatToolByName('update_object')!
    expect(writeArgumentError(update, { id: 'person_a', fields: { mergedIds: ['person_b'] } })).toMatch(/mergedIds/u)
    expect(writeArgumentError(update, { id: 'project_a', fields: { system: true } })).toMatch(/system/u)
    expect(writeArgumentError(update, { id: 'source_a', fields: { assetPath: '../secret' } })).toMatch(/assetPath/u)
    expect(writeArgumentError(update, { id: 'card_a', fields: { fsrsStability: 1 } })).toMatch(/fsrsStability/u)
    expect(writeArgumentError(update, { id: 'task_a', fields: { status: 'done' } })).toBeNull()
    for (const { id, key } of [{ id: 'card_a', key: 'dueDate' }, { id: 'source_a', key: 'chatId' }, { id: 'task_a', key: 'archived' }, { id: 'task_a', key: 'pinned' }]) {
      expect(writeArgumentError(update, { id, fields: { [key]: 'x' } }), key).toBe(`${key} cannot be set by a chat tool`)
    }
    expect(writeArgumentError(update, { id: 'note_a', fields: { body: 'Hello' } })).toBeNull()
    // A key the kind has no policy for is refused, never allowed by default.
    expect(writeArgumentError(update, { id: 'note_a', fields: { body: 'Hello', originalFileName: 'notes.md' } })).toBe('originalFileName cannot be set by a chat tool')
    // A write whose kind can't be told names no field it may set.
    expect(writeArgumentError(update, { id: 'zz_unknown', fields: { body: 'Hello' } })).toBe('body cannot be set by a chat tool')
    const create = chatToolByName('create_object')!
    // A source's descriptor lists originalFileName and mimeType as create fields (design section 2, `[chat] createFields`: attach_file names a file source by them).
    expect(writeArgumentError(create, { kind: 'source', fields: { originalFileName: 'a.txt', mimeType: 'text/plain' } })).toBeNull()
    // Every other machine-set file field stays refused for a chat tool.
    for (const key of ['byteSize', 'contentHash', 'chatId']) {
      expect(writeArgumentError(create, { kind: 'source', fields: { [key]: 'x' } }), key).toBe(`${key} cannot be set by a chat tool`)
    }
    expect(writeArgumentError(create, { kind: 'note', fields: { mimeType: 'text/plain' } })).toBe('mimeType cannot be set by a chat tool')
    const link = chatToolByName('link_objects')!
    expect(writeArgumentError(link, { fromId: 'source_a', toId: 'notes.txt', field: 'originalFileName' })).toMatch(/originalFileName cannot be set/u)
    expect(writeArgumentError(create, { kind: 'source', fields: { originalFileName: 'a/b' } })).toMatch(/file name/u)
    expect(writeArgumentError(create, { kind: 'source', fields: { originalFileName: 'notes.txt' } })).toBeNull()
    const complete = chatToolByName('complete_task')!
    expect(writeArgumentError(complete, { id: 'task_a', completedAt: '2026-02-31' })).toMatch(/calendar day/u)
    expect(writeArgumentError(complete, { id: 'task_a', completedAt: '2026-07-01T00:00:00Z' })).toMatch(/calendar day/u)
    expect(writeArgumentError(complete, { id: 'task_a', completedAt: '2026-07-01' })).toBeNull()
  })

  it('keys a grant by stable JSON, so argument key order does not matter', () => {
    const update = chatToolByName('update_object')!
    const clock = gateOptions()
    const gate = new ChatToolApprovalGate({ timeoutMs: 50, schedule: clock.schedule })
    const pending = gate.submit(update, { id: 'task_a', fields: { b: 1, a: { d: 1, c: 2 } } })
    gate.resolve(pending.id, 'approve')
    expect(stableJsonValue({ b: 1, a: { d: 1, c: 2 } })).toBe(stableJsonValue({ a: { c: 2, d: 1 }, b: 1 }))
    expect(consumeWriteApproval(gate, pending.id, 'update_object', { fields: { a: { c: 2, d: 1 }, b: 1 }, id: 'task_a' })).toBe(true)
  })

  it('B7: a queued schedule write never times out, and a pre-granted one is a single-use grant', async () => {
    const remove = chatToolByName('delete_object')!
    const clock = gateOptions()
    const gate = new ChatToolApprovalGate({ timeoutMs: 50, schedule: clock.schedule })
    const origin = { source: 'routine' as const, routineName: 'Morning briefing', runId: 'agentrun_sched' }
    const queued = gate.submit(remove, { id: 'note_a' }, { label: 'Standup' }, 'agentrun_sched', { delivery: 'queued', origin })
    expect(queued.delivery).toBe('queued')
    expect(approvalActor(queued.origin)).toBe('Morning briefing')
    expect(approvalHeading(queued.preview, queued.origin)).toBe('Morning briefing wants to delete an item')
    expect(clock.jobs).toHaveLength(0)
    clock.jobs.forEach((job) => job.fn())
    gate.timeout(queued.id)
    expect(await Promise.race([queued.decision, Promise.resolve('pending')])).toBe('pending')
    expect(gate.queuedFor('agentrun_sched').map((item) => item.id)).toEqual([queued.id])
    gate.resolve(queued.id, 'approve')
    await expect(queued.decision).resolves.toBe('approve')
    expect(consumeWriteApproval(gate, queued.id, 'delete_object', { id: 'note_a' })).toBe(true)

    const denied = gate.submit(remove, { id: 'note_c' }, {}, 'agentrun_sched', { delivery: 'queued', origin })
    gate.resolve(denied.id, 'deny')
    await expect(denied.decision).resolves.toBe('deny')
    expect(gate.queuedFor('agentrun_sched')).toEqual([])

    const granted = gate.submit(remove, { id: 'note_b' }, {}, 'agentrun_allow', { delivery: 'pregranted', origin })
    await expect(granted.decision).resolves.toBe('approve')
    expect(consumeWriteApproval(gate, granted.id, 'delete_object', { id: 'note_b' })).toBe(true)
    expect(consumeWriteApproval(gate, granted.id, 'delete_object', { id: 'note_b' })).toBe(false)
  })

  it('names 08:00 and the schedule write choice', () => {
    const atFive = new Date(2026, 6, 6, 5, 0, 0)
    const due = new Date(nextUnattendedApprovalAt(atFive))
    expect(due.getHours()).toBe(8)
    expect(due.getDate()).toBe(6)
    const after = new Date(nextUnattendedApprovalAt(new Date(2026, 6, 6, 8, 0, 1)))
    expect(after.getDate()).toBe(7)
    expect(after.getHours()).toBe(8)
    expect(queuedApprovalsReportNote(['Delete an object (Standup)'])).toContain('Delete an object (Standup)')
    expect(queuedApprovalsReportNote([])).toBe('')
    expect(routineWriteApprovalNote({ actionType: 'prompt' })).toBe('')
    expect(routineWriteApprovalNote({ actionType: 'sandbox' })).toMatch(/8:00 AM.*in chat asks right away/)
    expect(routineWriteApprovalNote({ actionType: 'sandbox', writeApproval: 'allow' })).toMatch(/without asking/)
    // The dialog names who asks, never a run id.
    expect(approvalActor(undefined)).toBe('Chat')
    expect(approvalActor({ source: 'chat', runId: 'agentrun_1' })).toBe('Chat')
    expect(approvalActor({ source: 'agent', runId: 'abc33f57-50f8' })).toBe('A coding agent')
    expect(approvalActor({ source: 'agent', runId: 'abc33f57-50f8', agentLabel: 'Claude Code' })).toBe('Claude Code')
    const create = buildToolWritePreview(chatToolByName('create_object')!, { kind: 'task', fields: { name: 'agent test 2' } })
    expect(approvalHeading(create, { source: 'agent', agentLabel: 'Claude Code' })).toBe('Claude Code wants to create a task')
    expect(approvalHeading(buildToolWritePreview(chatToolByName('append_note')!, { id: 'note_a', text: 'x' }), undefined)).toBe('Chat wants to add to a note')
  })
})

describe('preview snapshots', () => {
  const marker = '\u0000absent'

  it('keeps a stored absence marker distinct from a missing field and from an empty string', () => {
    const missing = previewSnapshot({ jobTitle: undefined })
    const stored = previewSnapshot({ jobTitle: marker })
    const escaped = previewSnapshot({ jobTitle: `\u0000/${marker}` })
    const empty = previewSnapshot({ jobTitle: '' })
    expect(missing).not.toBe(stored)
    expect(stored).not.toBe(escaped)
    expect(missing).not.toBe(empty)
    expect(empty).toBe(stableJsonValue({ jobTitle: '' }))
    expect(previewSnapshot({ jobTitle: 'Engineer' })).toBe(stableJsonValue({ jobTitle: 'Engineer' }))
    expect(previewSnapshot({})).toBe('{}')
  })
})
