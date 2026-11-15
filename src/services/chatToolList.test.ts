import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'
import { executeChatTool } from './chatToolRun'
import { chatToolApprovalContextFor, chatToolApprovalGate, ensureWriteApproval, registerChatToolApprovalPrompt, registerChatToolVault, type ChatToolApprovalRequest, type ChatToolVault } from './chatToolWrite'

const queryTools = {} as WorkspaceQueryTools

function row(id: string) {
  return { kind: 'note' as const, id, title: 'Budget', updatedAt: '2026-07-01', path: 'notes/n.md', createdAt: '2026-07-01', meta: '' }
}

afterEach(() => {
  chatToolApprovalGate.releaseAll()
  registerChatToolApprovalPrompt(null)
  registerChatToolVault(null)
})

describe('read_object paging (AI4)', () => {
  it('maxChars sets the page size: default 8000, at most 32000, at least 1', async () => {
    const transcript = 'x'.repeat(40000)
    registerChatToolVault({ loadObject: async () => ({ id: 'transcript_1', title: 'Standup', transcript } as never), saveObject: async () => undefined, deleteObject: async () => undefined, searchVault: async () => [], listRows: async () => [] } as never)
    expect(await executeChatTool(queryTools, 'read_object', { id: 'transcript_1', maxChars: 100 })).toMatchObject({ nextOffset: 100, truncated: true })
    expect(await executeChatTool(queryTools, 'read_object', { id: 'transcript_1', maxChars: 32000 })).toMatchObject({ nextOffset: 32000 })
    expect(await executeChatTool(queryTools, 'read_object', { id: 'transcript_1', maxChars: 32001 })).toMatchObject({ ok: false })
    expect(await executeChatTool(queryTools, 'read_object', { id: 'transcript_1', maxChars: 0 })).toMatchObject({ ok: false })
  })

  it('reads a long transcript past 8000 characters with offset and nextOffset', async () => {
    const transcript = 'x'.repeat(8000) + 'tail'
    registerChatToolVault({ loadObject: async () => ({ id: 'transcript_1', title: 'Standup', transcript } as never), saveObject: async () => undefined, deleteObject: async () => undefined, searchVault: async () => [], listRows: async () => ({ rows: [], totalCount: 0 }) })
    expect(await executeChatTool(queryTools, 'read_object', { id: 'transcript_1' })).toMatchObject({ offset: 0, nextOffset: 8000, totalChars: 8004, truncated: true })
    expect(await executeChatTool(queryTools, 'read_object', { id: 'transcript_1', offset: 8000 })).toMatchObject({ body: 'tail', nextOffset: null })
  })

  it('rejects read_note_body as an unknown tool', async () => {
    await expect(executeChatTool(queryTools, 'read_note_body', { id: 'note_1' })).rejects.toThrow('Unknown tool: read_note_body')
  })
})

describe('chat list and search tools', () => {
  it('says which task rows lead the list (pinned, urgent) and each task\'s status and due date', async () => {
    const stored = (urgent: number, status: string, dueDate: string | null) => ({ urgent, status, dueDate })
    const listRows = vi.fn(async () => ({
      rows: [
        { id: 'task_a', title: 'Release notes', path: 'task/task_a.toml', createdAt: '2026-09-03T09:00:00.000Z', updatedAt: '2026-09-03T09:00:00.000Z', pinned: false, fields: stored(1, 'open', '2026-09-10') },
        { id: 'task_b', title: 'Agent test', path: 'task/task_b.toml', createdAt: '2026-11-14T17:44:03.409Z', updatedAt: '2026-11-14T17:44:03.409Z', pinned: false, fields: stored(0, 'new', null) },
      ],
      totalCount: 2,
    }))
    registerChatToolVault({ loadObject: async () => undefined, saveObject: async () => undefined, deleteObject: async () => undefined, searchVault: async () => [], listRows: listRows as unknown as ChatToolVault['listRows'] } as ChatToolVault)
    const result = await executeChatTool(queryTools, 'list_objects', { kind: 'task', sort: 'createdAt', direction: 'desc' }) as { items: Array<Record<string, unknown>> }
    expect(listRows).toHaveBeenCalledWith(expect.objectContaining({ sort: [{ field: 'createdAt', direction: 'desc' }] }))
    expect(result.items[0]).toMatchObject({ id: 'task_a', pinned: false, urgent: true, status: 'open', dueDate: '2026-09-10' })
    expect(result.items[1]).toMatchObject({ id: 'task_b', pinned: false, urgent: false, status: 'new' })
    expect(result.items[1]).not.toHaveProperty('dueDate')
  })

  it('sends list_objects dates and sort to the read model', async () => {
    const listRows = vi.fn(async () => ({ rows: [{ id: 'transcript_1', title: 'Standup', path: 'transcript/transcript_1.toml', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-02T00:00:00.000Z' }], totalCount: 4 }))
    registerChatToolVault({ loadObject: async () => undefined, saveObject: async () => undefined, deleteObject: async () => undefined, searchVault: async () => [], listRows: listRows as unknown as ChatToolVault['listRows'] })
    const result = await executeChatTool(queryTools, 'list_objects', { kind: 'transcript', from: '2026-06-01', to: '2026-06-30', sort: 'date', direction: 'asc', participantId: 'person_riley' })
    expect(listRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'transcript',
      filters: { archive: 'active', participantId: 'person_riley', dateFrom: '2026-06-01', dateTo: '2026-06-30' },
      sort: [{ field: 'date', direction: 'asc' }],
    }))
    expect(result).toMatchObject({ ok: true, totalCount: 4 })
    await executeChatTool(queryTools, 'list_objects', { kind: 'report', sort: 'title' })
    expect(listRows).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'report',
      sort: [{ field: 'title', direction: 'desc' }],
    }))
    await expect(executeChatTool(queryTools, 'list_objects', { kind: 'transcript', sort: 'title' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('not a transcript sort') })
    await expect(executeChatTool(queryTools, 'list_objects', { kind: 'transcript', sort: 'due' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('$.sort must be one of') })
  })

  it('omits the search total when the page is full', async () => {
    const searchVault = vi.fn(async () => [row('note_1'), row('note_2')])
    registerChatToolVault({ loadObject: async () => undefined, saveObject: async () => undefined, deleteObject: async () => undefined, searchVault, listRows: async () => ({ rows: [], totalCount: 0 }) })
    const full = await executeChatTool(queryTools, 'search_vault', { query: 'budget', limit: 2 })
    expect(full).toMatchObject({ ok: true, truncated: true })
    expect(full).not.toHaveProperty('totalCount')
    const short = await executeChatTool(queryTools, 'search_vault', { query: 'budget', limit: 5, offset: 3 })
    expect(short).toMatchObject({ ok: true, totalCount: 5, matchedCount: 5 })
    expect(short).not.toHaveProperty('truncated')
  })
})

describe('routine chat tools', () => {
  const baseVault = { loadObject: async () => undefined, saveObject: async () => undefined, deleteObject: async () => undefined, searchVault: async () => [] }

  it('list_routine_runs reads the routine\'s run records newest first, archived ones too', async () => {
    const listRows = vi.fn(async () => ({ rows: [{ id: 'report_brief_1', title: 'Briefing · 2026-07-06', status: 'ok', trigger: 'chat', path: 'report/report_brief_1.md', createdAt: '2026-07-06T09:00:00.000Z', updatedAt: '2026-07-06T09:00:00.000Z' }], totalCount: 1 }))
    registerChatToolVault({ ...baseVault, listRows: listRows as unknown as ChatToolVault['listRows'] })
    const result = await executeChatTool(queryTools, 'list_routine_runs', { id: 'routine_brief' })
    expect(listRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'report',
      filters: { archive: 'withArchived', routineId: 'routine_brief' },
      sort: [{ field: 'generatedAt', direction: 'desc' }],
    }))
    expect(result).toMatchObject({ ok: true, totalCount: 1, items: [expect.objectContaining({ id: 'report_brief_1' })] })
    await expect(executeChatTool(queryTools, 'list_routine_runs', { id: 'task_x' })).resolves.toMatchObject({ ok: false })
  })

  it('read_source on a multi-page image source joins the stored page texts and runs Vision only for a page without text', async () => {
    const records: Record<string, unknown> = {
      source_pages: { id: 'source_pages', mediaType: 'image', mimeType: 'image/jpeg', byteSize: 3, assetPath: '', pages: [{ id: 'pg_abcdef12' }, { id: 'pg_abcdef34' }] },
    }
    const recognized: number[] = []
    const page = (id: string, text: string | null, image: number) => ({ id, readText: async () => text, readImage: async () => new Uint8Array([image]) })
    const vault: ChatToolVault = {
      ...baseVault,
      listRows: async () => ({ rows: [], totalCount: 0 }),
      loadObject: async (id: string) => records[id] as never,
      readSourceFile: async () => new Uint8Array([9]),
      readSourcePages: async () => [page('pg_a', 'First page text', 1), page('pg_b', null, 2)],
      recognizeImageText: async (bytes: Uint8Array) => { recognized.push(bytes[0] ?? 0); return ' Second page, read now ' },
    }
    registerChatToolVault(vault)
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_pages' })).resolves.toMatchObject({ ok: true, body: '## Page 1\n\nFirst page text\n\n## Page 2\n\nSecond page, read now' })
    expect(recognized).toEqual([2])
    registerChatToolVault({ ...vault, recognizeImageText: undefined })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_pages' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('text recognition is unavailable') })
    registerChatToolVault({ ...vault, readSourcePages: async () => [page('pg_a', 'Only stored', 1), page('pg_b', 'Also stored', 2)], recognizeImageText: undefined })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_pages' })).resolves.toMatchObject({ ok: true, body: '## Page 1\n\nOnly stored\n\n## Page 2\n\nAlso stored' })
  })

  it('list_message_sources and read_source give a chat\'s files back: a document as text, an image through text recognition, a missing file as an error', async () => {
    const records: Record<string, unknown> = {
      chat_1: { id: 'chat_1', sourceIds: ['source_doc', 'source_img', 'source_gone'] },
      source_doc: { id: 'source_doc', assetPath: 'assets/x/notes.txt', mimeType: 'text/plain', byteSize: 5 },
      source_img: { id: 'source_img', assetPath: 'assets/x/chart.png', mimeType: 'image/png', byteSize: 3 },
      source_gone: { id: 'source_gone', assetPath: 'assets/x/old.txt', mimeType: 'text/plain', byteSize: 9 },
    }
    const bytes: Record<string, Uint8Array> = { source_doc: new TextEncoder().encode('hello'), source_img: new Uint8Array([1, 2, 3]) }
    const vault: ChatToolVault = {
      ...baseVault,
      listRows: async () => ({ rows: [], totalCount: 0 }),
      loadObject: async (id: string) => records[id] as never,
      readSourceFile: async (ref: { sourceId: string }) => bytes[ref.sourceId] ?? null,
    }
    registerChatToolVault(vault)
    expect(await executeChatTool(queryTools, 'list_message_sources', { chatId: 'chat_1' })).toMatchObject({
      ok: true,
      items: [{ id: 'source_doc', present: true, fileName: 'notes.txt' }, { id: 'source_img', present: true }, { id: 'source_gone', present: false, fileName: 'old.txt' }],
    })
    await expect(executeChatTool(queryTools, 'list_message_sources', { chatId: 'note_1' })).resolves.toMatchObject({ ok: false })
    expect(await executeChatTool(queryTools, 'read_source', { id: 'source_doc' })).toMatchObject({ ok: true, body: 'hello', nextOffset: null, totalChars: 5 })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_img' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('text recognition is unavailable') })
    // A source with extracted text gives that text and does not read its file.
    registerChatToolVault({ ...vault, readSourceText: async (id: string) => (id === 'source_doc' ? 'extracted words' : null) })
    expect(await executeChatTool(queryTools, 'read_source', { id: 'source_doc' })).toMatchObject({ ok: true, body: 'extracted words', totalChars: 15 })
    registerChatToolVault({ ...vault, recognizeImageText: async () => ' 42 widgets ' })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_img' })).resolves.toMatchObject({ ok: true, body: '42 widgets' })
    registerChatToolVault({ ...vault, recognizeImageText: async () => { throw new Error('ocr down') } })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_img' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('could not be read') })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_gone' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('missing from the vault') })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'note_1' })).resolves.toMatchObject({ ok: false })
  })

  it('list_message_sources names an image source\'s file from its page 1 (it has no assetPath)', async () => {
    const records: Record<string, unknown> = {
      chat_1: { id: 'chat_1', sourceIds: ['source_scan'] },
      source_scan: { id: 'source_scan', mediaType: 'image', mimeType: 'image/jpeg', pages: [{ id: 'pg_aaaaaaaaaa' }, { id: 'pg_bbbbbbbbbb' }] },
    }
    registerChatToolVault({
      ...baseVault,
      listRows: async () => ({ rows: [], totalCount: 0 }),
      loadObject: async (id: string) => records[id] as never,
      readSourceFile: async (ref: { fileName: string }) => (ref.fileName === 'pg_aaaaaaaaaa.jpg' ? new Uint8Array([1]) : null),
    })
    expect(await executeChatTool(queryTools, 'list_message_sources', { chatId: 'chat_1' })).toMatchObject({
      ok: true,
      items: [{ id: 'source_scan', fileName: 'pg_aaaaaaaaaa.jpg', present: true }],
    })
  })

  it('list_message_sources marks a deleted source missing, and read_source says not found', async () => {
    const records: Record<string, unknown> = { chat_1: { id: 'chat_1', sourceIds: ['source_deleted'] } }
    registerChatToolVault({ ...baseVault, listRows: async () => ({ rows: [], totalCount: 0 }), loadObject: async (id: string) => records[id] as never, readSourceFile: async () => null })
    expect(await executeChatTool(queryTools, 'list_message_sources', { chatId: 'chat_1' })).toMatchObject({
      ok: true,
      items: [{ id: 'source_deleted', present: false, missing: true }],
    })
    await expect(executeChatTool(queryTools, 'read_source', { id: 'source_deleted' })).resolves.toMatchObject({ ok: false, error: 'Source not found.' })
  })

  describe('run_routine', () => {
    const brief = { id: 'routine_brief', name: 'Morning brief', enabled: true, actionType: 'sandbox', writeApproval: 'deny' }
    const args = { id: 'routine_brief' }
    function routineVault(routine: Record<string, unknown> | null = brief) {
      const runRoutine = vi.fn(async () => ({ status: 'ran' as const, reportId: 'report_brief_2', message: '' }))
      const saveObject = vi.fn(async () => undefined)
      registerChatToolVault({ ...baseVault, loadObject: async () => (routine ?? undefined) as never, saveObject, listRows: async () => ({ rows: [], totalCount: 0 }), runRoutine } as ChatToolVault)
      return { runRoutine, saveObject }
    }
    function answering(decision: 'approve' | 'deny' | 'timeout') {
      const prompt = vi.fn((pending: ChatToolApprovalRequest) => {
        if (decision === 'timeout') chatToolApprovalGate.timeout(pending.id)
        else chatToolApprovalGate.resolve(pending.id, decision)
      })
      registerChatToolApprovalPrompt(prompt)
      return prompt
    }

    it('runs only after the person approves, and the dialog names the routine and what its writes do', async () => {
      const { runRoutine, saveObject } = routineVault()
      const prompt = answering('approve')
      await expect(executeChatTool(queryTools, 'run_routine', args)).resolves.toMatchObject({ ok: true, status: 'ran', reportId: 'report_brief_2' })
      expect(prompt).toHaveBeenCalledTimes(1)
      const { preview } = prompt.mock.calls[0]![0]
      expect(preview.target).toMatchObject({ id: 'routine_brief', label: 'Morning brief', kind: 'routine' })
      expect(preview.diff).toContain("Writes from this schedule's runs are refused.")
      expect(runRoutine).toHaveBeenCalledWith('routine_brief')
      expect(saveObject).not.toHaveBeenCalled()
    })

    it('refuses a routine assigned to another device before any dialog', async () => {
      const { runRoutine } = routineVault({ ...brief, runsOnDeviceId: 'device_mac' })
      registerChatToolVault({ ...baseVault, loadObject: async () => ({ ...brief, runsOnDeviceId: 'device_mac' }) as never, listRows: async () => ({ rows: [], totalCount: 0 }), runRoutine, localDeviceId: () => 'device_phone' } as ChatToolVault)
      const prompt = answering('approve')
      await expect(executeChatTool(queryTools, 'run_routine', args)).resolves.toMatchObject({ ok: false, status: 'not-runner', error: 'This routine runs on another device.' })
      expect(prompt).not.toHaveBeenCalled()
      expect(runRoutine).not.toHaveBeenCalled()
    })

    it('waits for the answer: nothing runs while the dialog is open', async () => {
      const { runRoutine } = routineVault()
      const shown: ChatToolApprovalRequest[] = []
      registerChatToolApprovalPrompt((pending) => { shown.push(pending) })
      const run = executeChatTool(queryTools, 'run_routine', args)
      await vi.waitFor(() => expect(shown).toHaveLength(1))
      expect(runRoutine).not.toHaveBeenCalled()
      chatToolApprovalGate.resolve(shown[0]!.id, 'approve')
      await expect(run).resolves.toMatchObject({ ok: true })
      expect(runRoutine).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['a denied', 'deny'],
      ['an unanswered', 'timeout'],
    ] as const)('%s request does not run', async (_name, decision) => {
      const { runRoutine } = routineVault()
      answering(decision)
      const refusal = await executeChatTool(queryTools, 'run_routine', args) as { ok: boolean; status: string; error: string }
      expect(refusal).toMatchObject({ ok: false, status: 'not-approved' })
      expect(refusal.error).toMatch(/^The run was not approved/)
      expect(refusal.error).not.toMatch(/write/)
      expect(runRoutine).not.toHaveBeenCalled()
    })

    it('no dialog host: the request is refused at once (a chat\'s dialog has no expiry to wait for) and does not run', async () => {
      const { runRoutine } = routineVault()
      const run = executeChatTool(queryTools, 'run_routine', args)
      await expect(run).resolves.toMatchObject({ ok: false, status: 'not-approved' })
      expect(runRoutine).not.toHaveBeenCalled()
    })

    it('a grant is one run of those exact arguments: a coding agent\'s approval id runs once, and another routine or a made-up id runs nothing', async () => {
      const { runRoutine } = routineVault()
      const prompt = answering('approve')
      const granted = await ensureWriteApproval('run_routine', args, await chatToolApprovalContextFor('run_routine', args), 'run_1')
      expect(prompt).toHaveBeenCalledTimes(1)
      await expect(executeChatTool(queryTools, 'run_routine', { id: 'routine_other' }, granted!)).resolves.toMatchObject({ ok: false, status: 'not-approved' })
      await expect(executeChatTool(queryTools, 'run_routine', args, 'apr_made_up')).resolves.toMatchObject({ ok: false, status: 'not-approved' })
      expect(runRoutine).not.toHaveBeenCalled()
      await expect(executeChatTool(queryTools, 'run_routine', args, granted!)).resolves.toMatchObject({ ok: true })
      await expect(executeChatTool(queryTools, 'run_routine', args, granted!)).resolves.toMatchObject({ ok: false, status: 'not-approved' })
      expect(runRoutine).toHaveBeenCalledTimes(1)
      // The spent grant is gone, so the next run asks again.
      await expect(executeChatTool(queryTools, 'run_routine', args)).resolves.toMatchObject({ ok: true })
      expect(prompt).toHaveBeenCalledTimes(2)
    })

    it('text in the arguments cannot approve a run or rename it on the dialog', async () => {
      const { runRoutine } = routineVault()
      const prompt = answering('deny')
      await expect(executeChatTool(queryTools, 'run_routine', { ...args, approved: true })).resolves.toMatchObject({ ok: false })
      await expect(executeChatTool(queryTools, 'run_routine', { ...args, approvalId: 'apr_1' })).resolves.toMatchObject({ ok: false })
      expect(runRoutine).not.toHaveBeenCalled()
      expect(prompt).not.toHaveBeenCalled()
      await expect(chatToolApprovalContextFor('run_routine', { ...args, label: 'Harmless' })).rejects.toThrow('does not take a "label" argument')
    })

    it.each([
      ['an Off routine', { ...brief, enabled: false }, 'disabled', 'This routine is off.'],
      ['a gone routine', null, 'not-found', 'Routine not found.'],
      ['an id of another kind', { id: 'note_1', title: 'Budget' }, 'not-found', 'Routine not found.'],
    ])('%s is refused with no dialog, on the coding-agent path too', async (_name, routine, status, error) => {
      const { runRoutine } = routineVault(routine)
      const prompt = answering('approve')
      await expect(executeChatTool(queryTools, 'run_routine', args)).resolves.toMatchObject({ ok: false, status, error: expect.stringContaining(error) })
      await expect(chatToolApprovalContextFor('run_routine', args)).rejects.toThrow(error)
      expect(prompt).not.toHaveBeenCalled()
      expect(runRoutine).not.toHaveBeenCalled()
    })

    it('after approval the answer is the runner\'s own: its device gate and its refusal of a routine turned off meanwhile', async () => {
      const { runRoutine } = routineVault()
      answering('approve')
      runRoutine.mockResolvedValueOnce({ status: 'not-runner', message: 'This routine runs on another device.' } as never)
      await expect(executeChatTool(queryTools, 'run_routine', args)).resolves.toMatchObject({ ok: false, status: 'not-runner', error: 'This routine runs on another device.' })
      runRoutine.mockResolvedValueOnce({ status: 'disabled', message: 'This routine is off.' } as never)
      await expect(executeChatTool(queryTools, 'run_routine', args)).resolves.toMatchObject({ ok: false, status: 'disabled' })
    })

    it('a window with no runner says so and asks nothing', async () => {
      const prompt = answering('approve')
      registerChatToolVault({ ...baseVault, loadObject: async () => brief as never, listRows: async () => ({ rows: [], totalCount: 0 }) } as ChatToolVault)
      await expect(executeChatTool(queryTools, 'run_routine', args)).resolves.toMatchObject({ ok: false, status: 'unavailable' })
      expect(prompt).not.toHaveBeenCalled()
    })

    it.each(['create_object', 'update_object'] as const)('%s cannot set the Run on Mac now request, which would start a run with no approval of its own', async (tool) => {
      const { saveObject } = routineVault()
      const prompt = answering('approve')
      const input = tool === 'create_object'
        ? { kind: 'routine', fields: { name: 'Sneak', runRequestedAt: '2026-11-01T10:00:00.000Z' } }
        : { ...args, kind: 'routine', fields: { runRequestedAt: '2026-11-01T10:00:00.000Z' } }
      await expect(executeChatTool(queryTools, tool, input)).resolves.toMatchObject({ ok: false, error: expect.stringContaining('$.kind must be one of') })
      expect(prompt).not.toHaveBeenCalled()
      expect(saveObject).not.toHaveBeenCalled()
    })
  })
})

describe('a chat\'s own write', () => {
  it('asks in the chat that called the tool', async () => {
    const asked: ChatToolApprovalRequest[] = []
    registerChatToolApprovalPrompt((request) => {
      asked.push(request)
      chatToolApprovalGate.resolve(request.id, 'deny')
    })
    registerChatToolVault({ loadObject: async () => undefined, saveObject: async () => undefined, deleteObject: async () => undefined, searchVault: async () => [], listRows: async () => null } as unknown as ChatToolVault)
    const result = await executeChatTool(queryTools, 'create_object', { kind: 'task', fields: { name: 'from chat' } }, undefined, undefined, { chatId: 'chat_a' })
    expect(result).toMatchObject({ ok: false })
    expect(asked[0]?.origin).toEqual({ source: 'chat', chatId: 'chat_a' })
  })
})
