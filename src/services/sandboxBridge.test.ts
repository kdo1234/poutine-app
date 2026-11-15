import { afterEach, describe, expect, it, vi } from 'vitest'
import { memorySourcePageVault } from '../test/memorySourcePageVault'
import limits from '../../shared/contracts/limits.json' with { type: 'json' }
import { sandboxAgentTools } from './sandboxAgentTools'
import { indexNotReadyMessage } from './readModel/readFailures'
import {
  createSandboxBridgeHandler,
  defaultSandboxWriteQuota,
  sandboxSourceMaxBytes,
  resolveSandboxProxyModel,
  sandboxObjectLookup,
  SandboxBridgeRequestError,
  type SandboxBridgeDeps,
  type SandboxBridgeQueryTools,
} from './sandboxBridge'
import type { ModelConfig, TaskRecord, NoteRecord, PersonRecord, WorkspaceObject } from '../domain/types'
import type { WorkspaceToolInput } from '../domain/workspaceQueryTools'
import { resetMlxAvailabilityForTests, setSandboxOllamaAvailabilityResolver } from '../domain/modelAvailability'
import { fakeObjectRepository } from '../test/fakeObjectRepository'
import { inboxProjectId, inboxProjectRecord } from '../domain/inboxProject'
import { personRecordFixture, projectRecordFixture } from '../test/recordFixtures'
import { personDuplicateSuggestions } from '../domain/personDuplicateSuggestions'
import { chatToolApprovalGate, chatToolWritePreview, registerChatToolApprovalPrompt, registerChatToolVault } from './chatToolWrite'
import { at } from '../test/at';

function fakeQueryTools(): SandboxBridgeQueryTools {
  return {
    queryDayTool: vi.fn((input: WorkspaceToolInput) => ({ date: input, items: [] })),
    queryTaskTool: vi.fn((input: WorkspaceToolInput) => ({ query: input, items: [{ id: 'task_a' }] })),
    queryNoteTool: vi.fn((_input: WorkspaceToolInput) => ({ items: [] })),
    queryPersonTool: vi.fn((_input: WorkspaceToolInput) => ({ items: [] })),
    queryProjectTool: vi.fn((_input: WorkspaceToolInput) => ({ items: [] })),
    queryTranscriptTool: vi.fn((_input: WorkspaceToolInput) => ({ items: [] })),
    queryChatTool: vi.fn(async (_input: WorkspaceToolInput) => ({ items: [] })),
  }
}

const blockedBy = (target: { id: string }, message: string) => ({ status: 'blocked' as const, set: [], holders: [], message, linkers: [{ kind: 'note', id: 'note_cites', title: 'Cites', archived: false, linksTo: [target.id], unreadable: false }] })

function makeDeps(overrides: Partial<SandboxBridgeDeps> = {}) {
  const saved: Array<{ kind: string; object: WorkspaceObject; options?: { createOnly?: boolean; previous?: WorkspaceObject; fromDisk?: (disk: WorkspaceObject | null) => WorkspaceObject | null } }> = []
  const tools = fakeQueryTools()
  const deps: SandboxBridgeDeps = {
    queryTools: () => tools,
    loadObject: () => undefined,
    saveObject: async (kind, object, options) => { saved.push({ kind, object, options }) },
    runModel: vi.fn(async () => ({ text: 'ok', toolCalls: [], usage: { inputTokens: 1, outputTokens: 2 } })),
    now: () => new Date('2026-07-06T12:00:00.000Z'),
    onWriteApproval: async () => 'approve',
    deleteCheck: async (target) => ({ status: 'clear', set: [target] }),
    ...overrides,
  }
  registerChatToolVault({
    loadObject: (id) => deps.loadObject(id),
    saveObject: (kind, object, options) => deps.saveObject(kind, object, options),
    deleteObject: async (kind, id, previous) => {
      if (!previous) throw new Error('previous object missing')
      await deps.deleteObject?.(kind, id, previous)
    },
    searchVault: async () => [],
    listRows: async () => ({ rows: [], totalCount: 0 }),
  })
  return { deps, saved, tools }
}

afterEach(() => {
  chatToolApprovalGate.releaseAll()
  registerChatToolVault(null)
  registerChatToolApprovalPrompt(null)
})

const existingNote: NoteRecord = {
  id: 'note_abc',
  body: 'First paragraph.',
  sequence: 0,
  people: [],
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
  pinned: false,
  archived: false,
} as unknown as NoteRecord

describe('the sandbox source cap', () => {
  it('is the shared maxSourceBytes, and attach_file tells the model the same size (the host sends it to the sidecar)', () => {
    expect(sandboxSourceMaxBytes).toBe(limits.maxSourceBytes)
    const attach = sandboxAgentTools.find((tool) => tool.name === 'attach_file')
    expect(attach?.description).toContain(`At most ${limits.maxSourceBytes / 1_000_000} MB.`)
  })
})

describe('createSandboxBridgeHandler queries', () => {
  it('routes query methods to the workspace query tools', async () => {
    const { deps, tools } = makeDeps()
    const handler = createSandboxBridgeHandler(deps)
    expect(await handler.handle('query_tasks', { query: 'overdue' })).toEqual({ query: { query: 'overdue' }, items: [{ id: 'task_a' }] })
    expect(tools.queryTaskTool).toHaveBeenCalledWith({ query: 'overdue' })
    expect(await handler.handle('query_day', { date: '2026-07-06' })).toEqual({ date: { date: '2026-07-06' }, items: [] })
    expect(tools.queryDayTool).toHaveBeenCalledWith({ date: '2026-07-06' })
    expect(await handler.handle('current_date', {})).toMatchObject({ iso: '2026-07-06T12:00:00.000Z', format: 'YYYY-MM-DD' })
  })

  it('rejects unknown methods and missing params', async () => {
    const { deps } = makeDeps()
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('list_files', {})).rejects.toMatchObject({ code: 'unknown_method' })
    await expect(handler.handle('query_day', {})).resolves.toMatchObject({ ok: false, error: expect.stringContaining('date') })
  })

  it('reports the index as unavailable before the read model is ready', async () => {
    const { deps } = makeDeps({ queryTools: () => null })
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('query_tasks', {})).resolves.toMatchObject({ ok: false, error: indexNotReadyMessage })
  })
})

describe('createSandboxBridgeHandler writes', () => {
  it('creates a schema-valid task through the injected write path', async () => {
    const { deps, saved } = makeDeps()
    const handler = createSandboxBridgeHandler(deps)
    const result = await handler.handle('create_object', { kind: 'task', fields: { name: 'Review briefing' } }) as { id: string }
    expect(result.id).toMatch(/^task_/)
    expect(saved).toHaveLength(1)
    const object = at(saved, 0).object as TaskRecord
    expect(object.name).toBe('Review briefing')
    expect(object.createdAt).toBe('2026-07-06T12:00:00.000Z')
  })

  it('cancels a write approval when the run aborts', async () => {
    let submitted = false
    registerChatToolApprovalPrompt(() => { submitted = true })
    const { deps, saved } = makeDeps({ onWriteApproval: undefined })
    const handler = createSandboxBridgeHandler(deps)
    const controller = new AbortController()
    const pending = handler.handle('create_object', { kind: 'task', fields: { name: 'Review briefing' } }, controller.signal)
    await vi.waitFor(() => { expect(submitted).toBe(true) })
    controller.abort()
    await expect(pending).rejects.toThrow('The tool was cancelled.')
    expect(saved).toHaveLength(0)
  })

  it('rejects unknown fields, reserved fields, and schema violations', async () => {
    const { deps, saved } = makeDeps()
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('create_object', { kind: 'task', fields: { name: 'x', nonsense: true } }))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(handler.handle('create_object', { kind: 'task', fields: { name: 'x', id: 'task_evil' } }))
      .rejects.toMatchObject({ code: 'invalid' })
    // Missing required name.
    await expect(handler.handle('create_object', { kind: 'task', fields: {} }))
      .rejects.toMatchObject({ code: 'invalid' })
    expect(saved).toHaveLength(0)
  })

  it('refuses schedule/settings-class kinds', async () => {
    const { deps } = makeDeps()
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('create_object', { kind: 'routine', fields: { name: 'x' } }))
      .rejects.toMatchObject({ code: 'invalid' })
  })

  it('patches an existing object and stamps updatedAt', async () => {
    const { deps, saved } = makeDeps({ loadObject: (id) => (id === 'note_abc' ? existingNote : undefined) })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('patch_object', { id: 'note_abc', patch: { body: 'Rewritten body.' } })
    expect(saved).toHaveLength(1)
    const object = at(saved, 0).object as NoteRecord
    expect(object.body).toBe('Rewritten body.')
    expect(object.people).toEqual([])
    expect(object.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(object.updatedAt).not.toBe(existingNote.updatedAt)
  })

  it('applies the approved patch onto the note as it is when the write runs', async () => {
    let note = { ...existingNote }
    let seenBefore: Record<string, unknown> | null | undefined
    const { deps, saved } = makeDeps({
      loadObject: () => note,
      onWriteApproval: async (_tool, _args, context) => {
        seenBefore = context.before
        note = { ...note, body: 'Edited while waiting.' }
        return 'approve'
      },
    })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('patch_object', { id: 'note_abc', patch: { sourceQuoteText: 'A quote' } })
    expect(seenBefore).toEqual({ sourceQuoteText: undefined })
    expect(saved).toHaveLength(1)
    expect(at(saved, 0).object).toMatchObject({ sourceQuoteText: 'A quote', body: 'Edited while waiting.' })
    expect(at(saved, 0).options?.previous).toMatchObject({ body: 'Edited while waiting.' })
    const disk = { ...existingNote, body: 'On disk.' }
    expect(at(saved, 0).options?.fromDisk?.(disk)).toMatchObject({ sourceQuoteText: 'A quote', body: 'On disk.', people: [] })
    expect(() => at(saved, 0).options?.fromDisk?.(null)).toThrow('Object not found.')
  })

  it('refuses Inbox archive, system-project rename, move, and delete, and referenced deletes before a dialog', async () => {
    const inbox = inboxProjectRecord('2026-07-01T00:00:00.000Z')
    const project = projectRecordFixture({ id: 'project_alpha', name: 'Alpha' })
    const system = projectRecordFixture({ id: 'project_system', name: 'Ops', system: true })
    let approvals = 0
    const { deps, saved } = makeDeps({
      loadObject: (id) => (id === inbox.id ? inbox : id === project.id ? project : id === system.id ? system : undefined),
      onWriteApproval: async () => { approvals += 1; return 'approve' },
      deleteCheck: async (target) => target.id === 'project_alpha' ? blockedBy(target, 'Can\'t delete project "Alpha": 2 notes link to it.') : { status: 'clear', set: [target] },
    })
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('patch_object', { id: inboxProjectId, patch: { name: 'Archive' } })).rejects.toThrow('Inbox is a system project and cannot be renamed.')
    await expect(handler.handle('patch_object', { id: inboxProjectId, patch: { archived: true } })).rejects.toThrow('Inbox cannot be archived.')
    await expect(handler.handle('patch_object', { id: inboxProjectId, patch: { parentProjectId: 'project_alpha' } })).rejects.toThrow('A system project cannot be moved under another project.')
    await expect(handler.handle('delete_object', { id: inboxProjectId })).rejects.toThrow('Cannot delete: Inbox is a system project.')
    await expect(handler.handle('patch_object', { id: 'project_system', patch: { name: 'Archive' } })).rejects.toThrow('A system project cannot be renamed.')
    await expect(handler.handle('delete_object', { id: 'project_system' })).rejects.toThrow('Cannot delete: this is a system project.')
    await expect(handler.handle('delete_object', { id: 'project_alpha' })).rejects.toThrow('Can\'t delete project "Alpha": 2 notes link to it.')
    expect(approvals).toBe(0)
    expect(saved).toHaveLength(0)
    expect(handler.writesUsed()).toBe(0)

    await handler.handle('patch_object', { id: inboxProjectId, patch: { description: 'Kept' } })
    expect(approvals).toBe(1)
    expect(saved[0]?.object).toMatchObject({ name: 'Inbox', description: 'Kept' })
    expect(saved[0]?.options?.fromDisk).toEqual(expect.any(Function))
  })

  it('appends to a note body with paragraph spacing', async () => {
    const { deps, saved } = makeDeps({ loadObject: (id) => (id === 'note_abc' ? existingNote : undefined) })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('append_note', { id: 'note_abc', text: 'Second paragraph.' })
    expect((at(saved, 0).object as NoteRecord).body).toBe('First paragraph.\n\nSecond paragraph.')
    expect(at(saved, 0).options?.fromDisk?.({ ...existingNote, body: 'On disk.' })).toMatchObject({ body: 'On disk.\n\nSecond paragraph.' })
  })

  it('enforces the per-run write quota and counts writes', async () => {
    const { deps } = makeDeps({ writeQuota: 2 })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('create_object', { kind: 'task', fields: { name: 'one' } })
    await handler.handle('create_object', { kind: 'task', fields: { name: 'two' } })
    await expect(handler.handle('create_object', { kind: 'task', fields: { name: 'three' } }))
      .rejects.toMatchObject({ code: 'quota' })
    expect(handler.writesUsed()).toBe(2)
    expect(defaultSandboxWriteQuota).toBe(50)
  })
})

describe('createSandboxBridgeHandler direct writes (A2)', () => {
  const existingTask = {
    id: 'task_t1', name: 'Existing', createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z', pinned: false, archived: false,
  } as unknown as WorkspaceObject
  const existingSource = { id: 'source_a1', name: 'Chart', originalFileName: 'chart.pdf' } as unknown as WorkspaceObject
  const routineObject = { id: 'routine_s1', name: 'Daily' } as unknown as WorkspaceObject
  const objects = new Map<string, WorkspaceObject>([
    ['note_abc', existingNote], ['task_t1', existingTask], ['source_a1', existingSource], ['routine_s1', routineObject],
  ])

  function writeDeps(overrides: Partial<SandboxBridgeDeps> = {}) {
    const events: string[] = []
    const base = makeDeps({
      loadObject: (id) => objects.get(id),
      claimPaths: async (paths) => { events.push(`claim ${paths.join(' ')}`) },
      saveObject: async (kind, object, options) => { events.push(`save ${kind} ${object.id}${options?.createOnly ? ' createOnly' : ''}`) },
      deleteObject: async (kind, id) => { events.push(`delete ${kind} ${id}`) },
      storeSource: async (source, assetPath, bytes) => { events.push(`attach ${source.originalFileName} ${source.mimeType} ${bytes.byteLength} ${source.taskId ?? ''} ${assetPath}`) },
      ...overrides,
    })
    return { ...base, events }
  }

  it('does not save when the write is denied', async () => {
    const { deps, events } = writeDeps({ onWriteApproval: async () => 'deny' })
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('create_object', { kind: 'task', fields: { name: 'New' } })).rejects.toMatchObject({ code: 'invalid' })
    expect(events).toEqual([])
    expect(chatToolApprovalGate.findApproved('create_object', { kind: 'task', fields: { name: 'New' } })).toBeNull()
  })

  it('creates objects create-if-absent, claiming the file for the run before writing', async () => {
    const { deps, events } = writeDeps()
    const handler = createSandboxBridgeHandler(deps)
    const { id } = await handler.handle('create_object', { kind: 'task', fields: { name: 'New' } }) as { id: string }
    expect(events).toEqual([`claim task/${id}.toml`, `save task ${id} createOnly`])
  })

  it('tags every write it makes with its run id, so main takes only those for the agent\'s (FR87)', async () => {
    const tagged: string[] = []
    const { deps } = writeDeps({
      agentRunId: 'agentrun_0001',
      saveObject: async (kind, object, options) => { tagged.push(`save ${kind} ${object.id} ${options?.agentRunId ?? 'untagged'}`) },
    })
    const handler = createSandboxBridgeHandler(deps)
    const { id } = await handler.handle('create_object', { kind: 'task', fields: { name: 'New' } }) as { id: string }
    await handler.handle('patch_object', { id: 'task_t1', patch: { name: 'Renamed' } })
    await handler.handle('append_note', { id: 'note_abc', text: 'More.' })
    expect(tagged).toEqual([`save task ${id} agentrun_0001`, 'save task task_t1 agentrun_0001', 'save note note_abc agentrun_0001'])
  })

  it('claims the object file before a patch or an append', async () => {
    const { deps, events } = writeDeps()
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('patch_object', { id: 'task_t1', patch: { name: 'Renamed' } })
    await handler.handle('append_note', { id: 'note_abc', text: 'More.' })
    expect(events).toEqual(['claim task/task_t1.toml', 'save task task_t1', 'claim note/note_abc.md', 'save note note_abc'])
  })

  it('a patch that gives a person another person\'s address writes only that person, merges and deletes nothing (FR90)', async () => {
    const ann = personRecordFixture({ id: 'person_ann', firstName: 'Ann', emails: ['ann@x.com'] })
    const bea = personRecordFixture({ id: 'person_bea', firstName: 'Bea', emails: ['bea@x.com'] })
    const people = new Map<string, WorkspaceObject>([[ann.id, ann], [bea.id, bea]])
    const written: WorkspaceObject[] = []
    const { deps, events } = writeDeps({
      loadObject: (id) => people.get(id) ?? objects.get(id),
      saveObject: async (kind, object) => { events.push(`save ${kind} ${object.id}`); written.push(object) },
    })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('patch_object', { id: 'person_bea', patch: { emails: ['ann@x.com'] } })
    expect(events).toEqual(['claim person/person_bea.toml', 'save person person_bea'])
    expect(people.get('person_ann')).toBe(ann)
    // The shared address is at most a suggestion the user may accept through the manual merge.
    expect(personDuplicateSuggestions([ann, written[0] as PersonRecord])).toEqual([{ reason: 'same-email', key: 'ann@x.com', personIds: ['person_ann', 'person_bea'] }])
  })

  it('deletes objects through the app delete path, claiming their files and assets', async () => {
    const { deps, events } = writeDeps()
    const handler = createSandboxBridgeHandler(deps)
    expect(await handler.handle('delete_object', { id: 'task_t1' })).toMatchObject({ id: 'task_t1', deleted: true })
    await handler.handle('delete_object', { id: 'source_a1' })
    expect(events).toEqual([
      'claim task/task_t1.toml', 'delete task task_t1',
      'claim source/source_a1.toml assets/source_a1', 'delete source source_a1',
    ])
    await expect(handler.handle('delete_object', { id: 'routine_s1' })).rejects.toMatchObject({ code: 'invalid' })
    await expect(handler.handle('delete_object', { id: 'task_missing' })).rejects.toThrow('Object not found.')
    expect(handler.writesUsed()).toBe(2)
  })

  it('deletes the object it re-read after the dialog and refuses one that changed while the dialog was open', async () => {
    let current: WorkspaceObject = existingTask
    const previous: Array<WorkspaceObject | undefined> = []
    const same = writeDeps({
      loadObject: (id) => (id === 'task_t1' ? current : objects.get(id)),
      deleteObject: async (_kind, _id, object) => { previous.push(object) },
    })
    await createSandboxBridgeHandler(same.deps).handle('delete_object', { id: 'task_t1' })
    expect(previous).toEqual([existingTask])

    previous.length = 0
    const changed = writeDeps({
      loadObject: (id) => (id === 'task_t1' ? current : objects.get(id)),
      deleteObject: async (_kind, _id, object) => { previous.push(object) },
      onWriteApproval: async () => {
        current = { ...existingTask, name: 'Renamed while asking' } as unknown as WorkspaceObject
        return 'approve'
      },
    })
    const handler = createSandboxBridgeHandler(changed.deps)
    await expect(handler.handle('delete_object', { id: 'task_t1' })).rejects.toThrow('changed after it was approved')
    expect(previous).toEqual([])
    expect(changed.events).toEqual([])
    expect(handler.writesUsed()).toBe(0)
    expect(chatToolApprovalGate.findApproved('delete_object', { id: 'task_t1', kind: 'task' })).toBeNull()
  })

  it('skips a delete when a reference or a system flag appears during the dialog', async () => {
    let notes = 0
    const referenced = writeDeps({
      deleteCheck: async (target) => target.id === 'task_t1' && notes ? blockedBy(target, 'Can\'t delete task "t1": 1 note links to it.') : { status: 'clear', set: [target] },
      onWriteApproval: async () => { notes = 1; return 'approve' },
    })
    const referencedHandler = createSandboxBridgeHandler(referenced.deps)
    await expect(referencedHandler.handle('delete_object', { id: 'task_t1' })).rejects.toThrow('Can\'t delete task "t1": 1 note links to it.')
    expect(referenced.events).toEqual([])
    expect(referencedHandler.writesUsed()).toBe(0)

    const project = projectRecordFixture({ id: 'project_live', name: 'Live' })
    let current: WorkspaceObject = project
    const flagged = writeDeps({
      loadObject: (id) => (id === project.id ? current : objects.get(id)),
      onWriteApproval: async () => {
        current = { ...project, system: true }
        return 'approve'
      },
    })
    const flaggedHandler = createSandboxBridgeHandler(flagged.deps)
    await expect(flaggedHandler.handle('delete_object', { id: project.id })).rejects.toThrow('Cannot delete: this is a system project.')
    expect(flagged.events).toEqual([])
    expect(flaggedHandler.writesUsed()).toBe(0)

    const gone = writeDeps({
      onWriteApproval: async () => {
        objects.delete('task_t1')
        return 'approve'
      },
    })
    const goneHandler = createSandboxBridgeHandler(gone.deps)
    try {
      await expect(goneHandler.handle('delete_object', { id: 'task_t1' })).rejects.toThrow('Object not found.')
      expect(gone.events).toEqual([])
      expect(goneHandler.writesUsed()).toBe(0)
    } finally {
      objects.set('task_t1', existingTask)
    }
  })

  it('stores an image as a one-page image source through the page store, tagged with the run', async () => {
    const vault = memorySourcePageVault({ recognize: async () => ({ engine: 'apple-vision', text: 'Chart title', markdown: 'Chart title', blocks: [] }) })
    const tags: string[] = []
    const { deps, events } = writeDeps({
      agentRunId: 'agentrun_0001',
      storeImageSource: async (planned, bytes, attribution) => {
        tags.push(attribution.agentRunId ?? 'untagged')
        return vault.store.createImageSource({ pages: [{ bytes, width: 4, height: 3, mimeType: 'image/jpeg' }], id: planned.id, name: planned.name, originalFileName: planned.originalFileName, links: { taskId: planned.taskId } })
      },
    })
    const handler = createSandboxBridgeHandler(deps)
    const result = await handler.handle('store_source', { fileName: 'chart.png', dataBase64: btoa('\x89PNG\r\n\x1a\n fake'), taskId: 'task_t1' }) as { id: string; path: string; byteSize: number }
    const saved = vault.source(result.id)
    expect(saved).toMatchObject({ mediaType: 'image', taskId: 'task_t1', originalFileName: 'chart.png', readableText: 'Chart title', pageCount: 1 })
    expect(result.path).toBe(`assets/${result.id}/${saved.pages?.[0]?.id}.jpg`)
    expect(tags).toEqual(['agentrun_0001'])
    expect(events).toEqual([`claim source/${result.id}.toml assets/${result.id}`])
    expect(handler.writesUsed()).toBe(1)
  })

  it('refuses an image when the page store is unavailable, before anything is written', async () => {
    const { deps, events } = writeDeps()
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('store_source', { fileName: 'chart.png', dataBase64: btoa('\x89PNG\r\n\x1a\n fake'), taskId: 'task_t1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(events).toEqual([])
  })

  it('stores a scratch file as a source (bytes + metadata), linked to an existing task', async () => {
    const { deps, events } = writeDeps()
    const handler = createSandboxBridgeHandler(deps)
    const data = btoa('%PDF-fake')
    const result = await handler.handle('store_source', { fileName: 'chart.pdf', dataBase64: data, taskId: 'task_t1' }) as { id: string; path: string }
    expect(result.id).toMatch(/^source_/)
    expect(result.path).toBe(`assets/${result.id}/chart.pdf`)
    expect(events).toEqual([
      `claim source/${result.id}.toml assets/${result.id}`,
      `attach chart.pdf application/pdf 9 task_t1 assets/${result.id}/chart.pdf`,
    ])
    const refused = writeDeps()
    const approvals = vi.fn(async () => 'approve' as const)
    const refusedHandler = createSandboxBridgeHandler({ ...refused.deps, onWriteApproval: approvals })
    await expect(refusedHandler.handle('store_source', { fileName: '../../etc/chart.pdf', dataBase64: data, taskId: 'task_t1' })).rejects.toMatchObject({ code: 'invalid' })
    expect(approvals).not.toHaveBeenCalled()
    expect(refused.events).toEqual([])
    await expect(handler.handle('store_source', { fileName: 'x.png', dataBase64: data, taskId: 'task_nope' })).rejects.toMatchObject({ code: 'invalid' })
    await expect(handler.handle('store_source', { fileName: 'x.png' })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('the approval preview names the stored source and its links, and skips the write if a link disappears', async () => {
    const project = projectRecordFixture({ id: 'project_alpha', name: 'Alpha' })
    objects.set(project.id, project)
    const rawName = 'a\nb.pdf'
    let approved: Record<string, unknown> | undefined
    const stored: Array<{ originalFileName: string; mimeType: string; projectId?: string; taskId?: string; name: string }> = []
    const { deps, events } = writeDeps({
      onWriteApproval: async (_tool, args) => {
        approved = args
        return 'approve'
      },
      storeSource: async (source) => { stored.push(source) },
    })
    const handler = createSandboxBridgeHandler(deps)
    try {
      const data = btoa('%PDF-bytes')
      const result = await handler.handle('store_source', {
        fileName: rawName,
        dataBase64: data,
        taskId: 'task_t1',
        projectId: project.id,
        title: 'Chart',
      }) as { id: string; path: string }
      expect(approved).toEqual({
        kind: 'source',
        fileName: 'a_b.pdf',
        fields: { originalFileName: 'a_b.pdf', mimeType: 'application/pdf', projectId: project.id, taskId: 'task_t1', name: 'Chart' },
      })
      expect(result.path).toBe(`assets/${result.id}/a_b.pdf`)
      expect(stored).toEqual([expect.objectContaining({
        originalFileName: 'a_b.pdf', mimeType: 'application/pdf', projectId: project.id, taskId: 'task_t1', name: 'Chart',
      })])
      expect(events.some((event) => event.includes(rawName))).toBe(false)
      const preview = chatToolWritePreview('create_object', approved ?? {}, { label: 'Chart' })
      const shown = [preview.title, preview.target.label, preview.target.kind, preview.target.path, preview.diff, preview.preview].filter((part) => part).join('\n')
      expect(shown).toContain('a_b.pdf')
      expect(shown).toContain('application/pdf')
      expect(shown).toContain('task_t1')
      expect(shown).toContain(project.id)
      expect(shown).not.toContain('a\nb.png')
      expect(shown).not.toContain('a\\nb.png')
    } finally {
      objects.delete(project.id)
    }

    const dropped = writeDeps({
      onWriteApproval: async () => {
        objects.delete('task_t1')
        return 'approve'
      },
    })
    const droppedHandler = createSandboxBridgeHandler(dropped.deps)
    try {
      await expect(droppedHandler.handle('store_source', { fileName: 'chart.pdf', dataBase64: btoa('x'), taskId: 'task_t1' })).rejects.toThrow('taskId "task_t1" is not an existing task.')
      expect(dropped.events).toEqual([])
      expect(droppedHandler.writesUsed()).toBe(0)
    } finally {
      objects.set('task_t1', existingTask)
    }
  })

  it('loads a project link and a task link together, and a single link alone', async () => {
    const project = projectRecordFixture({ id: 'project_alpha', name: 'Alpha' })
    objects.set(project.id, project)
    const pending: Array<(value: WorkspaceObject | undefined) => void> = []
    const calls: string[] = []
    try {
      const { deps } = writeDeps({
        loadObject: (id) => new Promise((resolve) => {
          calls.push(id)
          pending.push(resolve)
        }),
        onWriteApproval: async () => 'deny',
      })
      const handler = createSandboxBridgeHandler(deps)
      const both = handler.handle('store_source', {
        fileName: 'chart.pdf',
        dataBase64: btoa('x'),
        projectId: project.id,
        taskId: 'task_t1',
      })
      await vi.waitFor(() => expect(calls).toEqual([project.id, 'task_t1']))
      at(pending, 0)(objects.get(project.id))
      at(pending, 1)(objects.get('task_t1'))
      await expect(both).rejects.toMatchObject({ code: 'invalid' })

      calls.length = 0
      pending.length = 0
      const one = handler.handle('store_source', { fileName: 'chart.pdf', dataBase64: btoa('x'), taskId: 'task_t1' })
      await vi.waitFor(() => expect(calls).toEqual(['task_t1']))
      expect(pending).toHaveLength(1)
      at(pending, 0)(objects.get('task_t1'))
      await expect(one).rejects.toMatchObject({ code: 'invalid' })
    } finally {
      objects.delete(project.id)
    }

    const { deps } = writeDeps()
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('store_source', {
      fileName: 'chart.pdf',
      dataBase64: btoa('x'),
      projectId: 'project_missing',
      taskId: 'task_missing',
    })).rejects.toThrow('projectId "project_missing" is not an existing project.')
  })

  it('refuses sources over the size limit before decoding them', async () => {
    const { deps, events } = writeDeps()
    const handler = createSandboxBridgeHandler(deps)
    const tooBig = 'A'.repeat(Math.ceil((sandboxSourceMaxBytes + 3) / 3) * 4)
    await expect(handler.handle('store_source', { fileName: 'big.bin', dataBase64: tooBig })).rejects.toMatchObject({ code: 'invalid' })
    expect(events).toEqual([])
  })

  it('the sandbox cannot set a source\'s machine fields: store_source derives them, create_object and patch_object refuse them (SEC-1)', async () => {
    const stored: Array<{ byteSize: number; contentHash: string; assetPath: string; extractionStatus?: string }> = []
    const { deps, events } = writeDeps({ storeSource: async (source) => { stored.push(source) } })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('store_source', { fileName: 'a.csv', dataBase64: btoa('a,b'), byteSize: 1, contentHash: 'evil', assetPath: '../x', extractionStatus: 'ready' })
    expect(stored).toEqual([expect.objectContaining({ byteSize: 3, contentHash: expect.stringMatching(/^[0-9a-f]{64}$/u), assetPath: expect.stringMatching(/^assets\/source_[^/]+\/a\.csv$/u) })])
    expect(stored[0]?.contentHash).not.toBe('evil')
    const before = events.length
    for (const field of ['byteSize', 'contentHash', 'assetPath']) {
      await expect(handler.handle('create_object', { kind: 'source', fields: { name: 'x', [field]: field === 'byteSize' ? 1 : 'x' } })).rejects.toMatchObject({ code: 'invalid' })
      await expect(handler.handle('patch_object', { id: 'source_a1', patch: { [field]: field === 'byteSize' ? 1 : 'x' } })).rejects.toMatchObject({ code: 'invalid' })
    }
    await expect(handler.handle('create_object', { kind: 'source', fields: { name: 'x', originalFileName: 'a/b.txt' } })).rejects.toMatchObject({ code: 'invalid' })
    expect(events.length).toBe(before)
  })

  it('a source is deleted only through the delete check and the chat lock', async () => {
    const chatSource = { id: 'source_chat1', name: 'From chat', chatId: 'chat_other' } as unknown as WorkspaceObject
    objects.set('source_chat1', chatSource)
    try {
      const referenced = writeDeps({ deleteCheck: async (target) => blockedBy(target, 'Can\'t delete source "Chart": 1 note links to it.') })
      await expect(createSandboxBridgeHandler(referenced.deps).handle('delete_object', { id: 'source_a1' })).rejects.toThrow('1 note links to it')
      expect(referenced.events).toEqual([])
      const locked = writeDeps({ chatLock: async (chatId) => chatId === 'chat_other' ? 'That chat belongs to another device.' : null })
      await expect(createSandboxBridgeHandler(locked.deps).handle('delete_object', { id: 'source_chat1' })).rejects.toThrow('another device')
      expect(locked.events).toEqual([])
      await createSandboxBridgeHandler(locked.deps).handle('delete_object', { id: 'source_a1' })
      expect(locked.events).toContain('delete source source_a1')
    } finally {
      objects.delete('source_chat1')
    }
  })

  it('counts deletes and sources against the per-run write quota', async () => {
    const { deps } = writeDeps({ writeQuota: 1 })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('delete_object', { id: 'task_t1' })
    await expect(handler.handle('store_source', { fileName: 'a.csv', dataBase64: btoa('a,b') })).rejects.toMatchObject({ code: 'quota' })
  })
})

describe('createSandboxBridgeHandler reads', () => {
  const routineObject = { id: 'routine_x', name: 'Daily briefing' } as unknown as WorkspaceObject

  it('returns a readable-kind object by id', async () => {
    const source = { id: 'source_abc', name: 'Doc' } as unknown as WorkspaceObject
    const { deps } = makeDeps({ loadObject: (id) => (id === 'source_abc' ? source : undefined) })
    const handler = createSandboxBridgeHandler(deps)
    expect(await handler.handle('read_object', { id: 'source_abc' })).toMatchObject({ ok: true, id: 'source_abc', title: 'Doc', kind: 'source' })
  })

  it('rejects read_note_body as an unknown bridge method', async () => {
    const { deps } = makeDeps()
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('read_note_body', { id: 'note_abc' })).rejects.toThrow('Unknown bridge method "read_note_body".')
  })

  it('reads objects of every kind — agents read the whole vault', async () => {
    const { deps } = makeDeps({ loadObject: (id) => (id === 'routine_x' ? routineObject : undefined) })
    const handler = createSandboxBridgeHandler(deps)
    expect(await handler.handle('read_object', { id: 'routine_x' })).toMatchObject({ ok: true, id: 'routine_x', kind: 'routine' })
    await expect(handler.handle('read_object', { id: 'routine_missing' })).resolves.toMatchObject({ ok: false, error: 'Object not found.' })
  })

  it('searches the whole vault through the read model', async () => {
    const searchVault = vi.fn(() => [{ kind: 'note' as const, id: 'note_1', title: 'Budget', updatedAt: '2026-07-01', path: 'notes/n.md', meta: '' }])
    const { deps } = makeDeps({ searchVault })
    const handler = createSandboxBridgeHandler(deps)
    expect(await handler.handle('search_vault', { query: 'budget', kinds: ['note'], limit: 50 }))
      .toMatchObject({ ok: true, limit: 50, offset: 0, totalCount: 1, matchedCount: 1, items: [{ kind: 'note', id: 'note_1', title: 'Budget', path: 'notes/n.md' }] })
    await expect(handler.handle('search_vault', { query: 'budget', kinds: ['note'], limit: 5000 })).resolves.toMatchObject({ ok: false })
    expect(searchVault).toHaveBeenCalledWith('budget', { kinds: ['note'], limit: 50, offset: 0, archive: 'active' })
    await expect(handler.handle('search_vault', { query: 'budget', kinds: ['note', 'bogus'] })).resolves.toMatchObject({ ok: false })
    expect(searchVault).toHaveBeenCalledTimes(1)
    await expect(handler.handle('search_vault', {})).resolves.toMatchObject({ ok: false })
  })

  it('pages through every object of a kind through the read model', async () => {
    const listObjects = vi.fn(() => ({ rows: [{ id: 'task_1' }], totalCount: 7 }))
    const { deps } = makeDeps({ listObjects })
    const handler = createSandboxBridgeHandler(deps)
    expect(await handler.handle('list_objects', { kind: 'task', offset: 5, limit: 2, query: 'x' }))
      .toMatchObject({ ok: true, totalCount: 7, offset: 5, limit: 2, items: [{ id: 'task_1', kind: 'task' }] })
    expect(listObjects).toHaveBeenCalledWith({ kind: 'task', search: 'x', limit: 2, offset: 5, archive: 'active', filters: { archive: 'active' } })
    await expect(handler.handle('list_objects', { kind: 'chat' })).resolves.toMatchObject({ ok: false })
  })

  it('forwards transcript dates and sort, and omits a search total when the page is full', async () => {
    const listObjects = vi.fn(() => ({ rows: [], totalCount: 0 }))
    const searchVault = vi.fn(() => Array.from({ length: 2 }, (_, index) => ({ kind: 'note' as const, id: `note_${index}`, title: 'Budget', updatedAt: '2026-07-01', path: 'notes/n.md', meta: '' })))
    const { deps } = makeDeps({ listObjects, searchVault })
    const handler = createSandboxBridgeHandler(deps)
    await handler.handle('list_objects', { kind: 'transcript', from: '2026-06-01', to: '2026-06-30', sort: 'date', participantId: 'person_riley' })
    expect(listObjects).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'transcript',
      archive: 'active',
      filters: { archive: 'active', participantId: 'person_riley', dateFrom: '2026-06-01', dateTo: '2026-06-30' },
      sort: [{ field: 'date', direction: 'desc' }],
    }))
    await expect(handler.handle('list_objects', { kind: 'transcript', sort: 'due' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('$.sort must be one of') })
    await expect(handler.handle('list_objects', { kind: 'transcript', sort: 'title' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('not a transcript sort') })
    expect(listObjects).toHaveBeenCalledTimes(1)
    const full = await handler.handle('search_vault', { query: 'budget', limit: 2 })
    expect(full).toMatchObject({ ok: true, truncated: true })
    expect(full).not.toHaveProperty('totalCount')
  })

  it('does not treat a failed or loading list as an empty page', async () => {
    const failed = makeDeps({ listObjects: () => ({ rows: [], totalCount: 0, error: 'index down' }) })
    await expect(createSandboxBridgeHandler(failed.deps).handle('list_objects', { kind: 'task' })).resolves.toMatchObject({
      ok: false,
      error: 'index down',
    })
    const loading = makeDeps({ listObjects: () => ({ rows: [], totalCount: 0, loading: true }) })
    await expect(createSandboxBridgeHandler(loading.deps).handle('list_objects', { kind: 'task' })).resolves.toMatchObject({
      ok: false,
      error: 'The read model is still loading.',
    })
    const empty = makeDeps({ listObjects: () => ({ rows: [], totalCount: 0 }) })
    await expect(createSandboxBridgeHandler(empty.deps).handle('list_objects', { kind: 'task' })).resolves.toMatchObject({
      ok: true,
      totalCount: 0,
      items: [],
    })
  })

  it('refuses a delete when the check cannot answer, and allows one when it finds nothing', async () => {
    const loadObject = (id: string) => (id === 'task_t1' ? { id: 'task_t1', name: 'Existing' } as unknown as WorkspaceObject : undefined)
    const blocked = makeDeps({
      loadObject,
      deleteObject: async () => undefined,
      deleteCheck: async () => ({ status: 'unknown', reason: 'The vault is still indexing.' }),
    })
    await expect(createSandboxBridgeHandler(blocked.deps).handle('delete_object', { id: 'task_t1' })).rejects.toThrow('try again once the vault finishes indexing')
    expect(blocked.saved).toHaveLength(0)

    const missing = makeDeps({ loadObject, deleteObject: async () => undefined, deleteCheck: undefined })
    await expect(createSandboxBridgeHandler(missing.deps).handle('delete_object', { id: 'task_t1' })).rejects.toThrow('try again once the vault finishes indexing')

    const open = makeDeps({ loadObject, deleteObject: async () => undefined })
    await expect(createSandboxBridgeHandler(open.deps).handle('delete_object', { id: 'task_t1' })).resolves.toMatchObject({ id: 'task_t1', deleted: true })
  })

  it('the chat tool\'s delete refuses and names the linker\'s id', async () => {
    const loadObject = (id: string) => (id === 'task_t1' ? { id: 'task_t1', name: 'Existing' } as unknown as WorkspaceObject : undefined)
    const blocked = makeDeps({ loadObject, deleteObject: async () => undefined, deleteCheck: async (target) => blockedBy(target, 'Can\'t delete task "Existing": 1 note links to it.') })
    await expect(createSandboxBridgeHandler(blocked.deps).handle('delete_object', { id: 'task_t1' })).rejects.toThrow('Linked from: note_cites.')
  })

  it('no deleteCheck refuses', async () => {
    const loadObject = (id: string) => (id === 'task_t1' ? { id: 'task_t1', name: 'Existing' } as unknown as WorkspaceObject : undefined)
    const none = makeDeps({ loadObject, deleteObject: async () => undefined, deleteCheck: undefined })
    await expect(createSandboxBridgeHandler(none.deps).handle('delete_object', { id: 'task_t1' })).rejects.toThrow('try again once the vault finishes indexing')
  })

  it('reports whole-vault reads as unavailable before the index is ready', async () => {
    const { deps } = makeDeps({ searchVault: () => null, listObjects: () => null })
    const handler = createSandboxBridgeHandler(deps)
    await expect(handler.handle('search_vault', { query: 'x' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("can't list") })
    await expect(handler.handle('list_objects', { kind: 'task' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("can't list") })
  })

  it('read_object pages a long body from offset', async () => {
    const body = 'abcdefghij'.repeat(1000)
    const { deps } = makeDeps({ loadObject: (id) => (id === 'note_abc' ? { ...existingNote, body } as unknown as WorkspaceObject : undefined) })
    const handler = createSandboxBridgeHandler(deps)
    expect(await handler.handle('read_object', { id: 'note_abc' })).toMatchObject({ ok: true, offset: 0, nextOffset: 8000, totalChars: 10000, body: body.slice(0, 8000) })
    expect(await handler.handle('read_object', { id: 'note_abc', offset: 8000 })).toMatchObject({ offset: 8000, nextOffset: null, body: body.slice(8000) })
  })
})

describe('run_model proxy helpers', () => {
  afterEach(() => {
    resetMlxAvailabilityForTests()
  })

  it('resolves the proxy model from hint, selection, then fallback — never recursively', () => {
    const anthropic: ModelConfig = { provider: 'anthropic', model: 'claude-sonnet-4-6' }
    const ollama: ModelConfig = { provider: 'ollama', model: 'llama3.2:3b' }
    const agent: ModelConfig = { provider: 'agent', model: 'poutine-agent-python' }
    expect(resolveSandboxProxyModel({ provider: 'anthropic' }, ollama, [anthropic, ollama])).toEqual(anthropic)
    expect(resolveSandboxProxyModel(undefined, ollama, [anthropic])).toEqual(ollama)
    expect(resolveSandboxProxyModel({ provider: 'agent' }, agent, [anthropic])).toEqual(anthropic)
    expect(resolveSandboxProxyModel({ provider: 'copilot' }, { provider: 'copilot', model: 'copilot' }, [anthropic])).toEqual(anthropic)
    expect(resolveSandboxProxyModel({ provider: 'codex' }, { provider: 'codex', model: 'codex' }, [anthropic])).toEqual(anthropic)
    expect(() => resolveSandboxProxyModel(undefined, agent, [agent]))
      .toThrow(SandboxBridgeRequestError)
  })

  it('skips an unprobed MLX row for an Ollama model that can run when the selection is an agent', () => {
    const mlx: ModelConfig = { provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' }
    const missing: ModelConfig = { provider: 'ollama', model: 'gemma4:12b' }
    const ollama: ModelConfig = { provider: 'ollama', model: 'llama3.2:3b' }
    const agent: ModelConfig = { provider: 'agent', model: 'poutine-agent-python' }
    setSandboxOllamaAvailabilityResolver((model) => (
      model.model === ollama.model
        ? { kind: 'installed', label: 'Installed', detail: '' }
        : { kind: 'missing', label: 'Missing', detail: '' }
    ))
    expect(resolveSandboxProxyModel({ provider: 'agent' }, agent, [mlx, missing, ollama])).toEqual(ollama)
  })

  it('never lets the untrusted sidecar pick a model outside the configured list', () => {
    const ollama: ModelConfig = { provider: 'ollama', model: 'llama3.2:3b' }
    const anthropic: ModelConfig = { provider: 'anthropic', model: 'claude-sonnet-4-6' }
    expect(resolveSandboxProxyModel({ provider: 'anthropic', model: 'claude-opus-most-expensive' }, ollama, [ollama, anthropic])).toEqual(ollama)
    expect(resolveSandboxProxyModel({ provider: 'openai', model: 'gpt-anything' }, ollama, [ollama])).toEqual(ollama)
  })

  it('routes run_model to the injected model runner with the call\'s abort signal', async () => {
    const { deps } = makeDeps()
    const handler = createSandboxBridgeHandler(deps)
    const controller = new AbortController()
    const result = await handler.handle('run_model', { messages: [{ role: 'user', content: 'hi' }] }, controller.signal)
    expect(result).toEqual({ text: 'ok', toolCalls: [], usage: { inputTokens: 1, outputTokens: 2 } })
    expect(deps.runModel).toHaveBeenCalledWith({ messages: [{ role: 'user', content: 'hi' }] }, controller.signal)
    await expect(handler.handle('run_model', {})).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('sandboxObjectLookup', () => {
  it('finds a loaded object by id and only re-indexes when the object list changes', async () => {
    const first = [{ id: 'task_a' }, { id: 'routine_b' }] as unknown as WorkspaceObject[]
    let current = first
    let reads = 0
    const repository = fakeObjectRepository()
    const lookup = sandboxObjectLookup(() => {
      reads += 1
      return current
    }, repository)
    expect(await lookup('routine_b')).toBe(first[1])
    expect(await lookup('task_a')).toBe(first[0])
    expect(await lookup('note_missing')).toBeUndefined()
    expect(reads).toBe(3)
    current = [{ id: 'note_c' }] as unknown as WorkspaceObject[]
    expect(await lookup('note_c')).toBe(current[0])
    expect(await lookup('task_a')).toBeUndefined()
  })

  it('reads an object the window has not loaded from its file, and fails when the file cannot be read', async () => {
    const unloaded = { id: 'task_unloaded', name: 'From the file' } as unknown as WorkspaceObject
    const lookup = sandboxObjectLookup(() => [], fakeObjectRepository([unloaded], { unparseable: ['note_broken'] }))

    expect(await lookup('task_unloaded')).toMatchObject({ id: 'task_unloaded', name: 'From the file' })
    await expect(lookup('note_broken')).rejects.toMatchObject({ code: 'unavailable' })
  })
})
