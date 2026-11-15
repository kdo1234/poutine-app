import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { AgentBridgeRequest, AgentBridgeResponse, AgentEvent } from '../platform/agentPlatformTypes'
import type { ModelConfig, WorkspaceObject } from '../domain/types'
import { useSandboxAgentBridge, type UseSandboxAgentBridgeDeps } from './useSandboxAgentBridge'
import { type SaveObjectRequest, makeEmptyObjectMutationReport } from './objectMutationCoordinator'
import { resetChatToolApprovalHostForTests, setChatToolApprovalRearmMsForTests } from '../platform/chatToolApprovalHost'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { chatToolApprovalGate, chatToolVault } from '../services/chatToolWrite'
import { inboxProjectId, inboxProjectRecord } from '../domain/inboxProject'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'
import { fakeObjectRepository } from '../test/fakeObjectRepository'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

const toolTurn = vi.hoisted(() => ({ calls: [] as Array<{ config: unknown; request: unknown; signal?: AbortSignal }> }))

vi.mock('../services/ai', () => ({
  runModelToolTurn: vi.fn((config: unknown, request: unknown, signal?: AbortSignal) => {
    toolTurn.calls.push({ config, request, signal })
    return new Promise(() => {})
  }),
}))

function fakePlatform() {
  const requestListeners = new Set<(request: AgentBridgeRequest) => void>()
  const eventListeners = new Set<(event: AgentEvent) => void>()
  const cancelListeners = new Set<(event: { requestId: string; callId?: number }) => void>()
  const responses: AgentBridgeResponse[] = []
  const api: PlatformApi = testPlatformApi({
    onAgentBridgeRequest: (callback) => { requestListeners.add(callback); return () => requestListeners.delete(callback) },
    onAgentEvent: (callback) => { eventListeners.add(callback); return () => eventListeners.delete(callback) },
    onAgentBridgeCancel: (callback) => { cancelListeners.add(callback); return () => cancelListeners.delete(callback) },
    agentBridgeRespond: async (response) => { responses.push(response); return { ok: true } },
  })
  initPlatformApi(api)
  return {
    responses,
    request: (request: AgentBridgeRequest) => requestListeners.forEach((listener) => listener(request)),
    event: (event: AgentEvent) => eventListeners.forEach((listener) => listener(event)),
    cancel: (event: { requestId: string; callId?: number }) => cancelListeners.forEach((listener) => listener(event)),
  }
}

const anthropic: ModelConfig = { provider: 'anthropic', model: 'claude-sonnet-4-6' }

function renderBridge(overrides: Partial<UseSandboxAgentBridgeDeps> = {}) {
  return renderHook(() => useSandboxAgentBridge({
    enabled: true,
    vaultPath: '/vault',
    queryTools: {} as never,
    loadedObjects: () => [],
    objectRepository: fakeObjectRepository(),
    readModel: fakeReadModelReader({
      listRows: () => ({ rows: [], totalCount: 0, page: { limit: 1, offset: 0 } }),
      globalSearchRows: () => [],
      countRowsWhereEquals: () => 0,
      personMergedReferrerCount: () => 0,
    }),
    saveObjectMutation: async () => makeEmptyObjectMutationReport(),
    saveManyObjectMutations: async () => makeEmptyObjectMutationReport(),
    runDeleteSet: async () => true,
    deleteGatePorts: () => ({ settleWrites: async () => {}, indexCaughtUp: async () => true, blockingRefs: async () => [], readLinker: async () => ({ status: 'absent' }), otherHolders: async () => [] }),
    selectedModel: { provider: 'agent', model: 'poutine-agent-python' },
    availableModels: [anthropic],
    ...overrides,
  }))
}

async function approveOpenDialog() {
  await vi.waitFor(() => {
    const buttons = [...document.querySelectorAll('button')].filter((entry) => entry.textContent === 'Approve')
    expect(buttons.length).toBeGreaterThan(0)
  })
  // A shown dialog ignores clicks until it re-arms (FR41); these tests shorten that wait (testRearmMs) and wait it out.
  const shownAt = performance.now()
  await vi.waitFor(() => expect(performance.now() - shownAt).toBeGreaterThanOrEqual(testRearmMs), { timeout: 2000, interval: 5 })
  const buttons = [...document.querySelectorAll('button')].filter((entry) => entry.textContent === 'Approve')
  buttons.at(-1)?.click()
}

async function waitForModelCall(count: number) {
  await vi.waitFor(() => expect(toolTurn.calls.length).toBeGreaterThanOrEqual(count))
  return at(toolTurn.calls, count - 1)
}

function callWithPrompt(prompt: string) {
  return toolTurn.calls.find((call) => JSON.stringify(call.request).includes(prompt))
}

type CodingAgentToolRequest = { requestId: string; callId: string; name: string; input: Record<string, unknown>; vaultRoot?: string; approvalId?: string }

function installCodingAgentTools() {
  const results: Array<{ ok: boolean; output?: string; error?: string }> = []
  const listeners = new Set<(request: CodingAgentToolRequest) => void>()
  const exits = new Set<(event: { requestId: string; kind: 'exit'; code: number | null }) => void>()
  initPlatformApi(testPlatformApi({
    onCodingAgentTool: (callback) => { listeners.add(callback); return () => listeners.delete(callback) },
    codingAgentToolResult: async (result) => { results.push(result); return { ok: true } },
    onCodingAgentEvent: (callback) => { exits.add(callback); return () => exits.delete(callback) },
  }))
  return {
    results,
    deliver(request: CodingAgentToolRequest) {
      for (const listener of listeners) listener(request)
    },
    exit(requestId: string) {
      for (const listener of exits) listener({ requestId, kind: 'exit', code: null })
    },
  }
}

const testRearmMs = 20

beforeEach(() => {
  setChatToolApprovalRearmMsForTests(testRearmMs)
})

afterEach(() => {
  toolTurn.calls = []
  chatToolApprovalGate.releaseAll()
  resetChatToolApprovalHostForTests()
  initPlatformApi(null as never)
})

describe('useSandboxAgentBridge', () => {
  it('shows the loaded object in the coding-agent dialog and rejects a disagreeing kind', async () => {
    const results: Array<{ error?: string }> = []
    const approveListeners = new Set<(request: { requestId: string; callId: string; name: string; input: Record<string, unknown> }) => void>()
    initPlatformApi(testPlatformApi({
      onCodingAgentApproveWrite: (callback) => { approveListeners.add(callback); return () => approveListeners.delete(callback) },
      codingAgentApproveWriteResult: async (result) => { results.push(result); return { ok: true } },
    }))
    const shell = document.createElement('div')
    shell.className = 'app-shell'
    document.body.append(shell)
    renderBridge({ loadedObjects: () => [taskRecordFixture({ id: 'task_1', name: 'Harbor' })] })
    for (const listener of approveListeners) listener({ requestId: 'run-1', callId: 'c1', name: 'delete_object', input: { id: 'task_1', kind: 'note' } })
    await vi.waitFor(() => expect(results.some((result) => result.error?.includes('does not match'))).toBe(true))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    for (const listener of approveListeners) listener({ requestId: 'run-2', callId: 'c2', name: 'delete_object', input: { id: 'task_1' } })
    await vi.waitFor(() => expect(document.body.textContent).toContain('delete task task_1'))
    expect(document.body.textContent).toContain('task/task_1.toml')
    shell.remove()
  })

  it('registers the platform text recognition in the chat-tool vault, so read_source can read an image', async () => {
    const recognizePage = vi.fn(async () => ({ engine: 'apple-vision' as const, text: 'Invoice 4821', markdown: 'Invoice 4821', blocks: [] }))
    initPlatformApi(testPlatformApi({ recognizePage }))
    renderBridge()
    await expect(chatToolVault()?.recognizeImageText?.(new Uint8Array([1]), 'image/png')).resolves.toBe('Invoice 4821')
  })

  it('persists a chat-tool patch with the reloaded object as previous', async () => {
    const requests: SaveObjectRequest[] = []
    const hook = renderBridge({
      saveObjectMutation: async (request: SaveObjectRequest) => {
        requests.push(request)
        return makeEmptyObjectMutationReport()
      },
    })
    const previous = taskRecordFixture({ name: 'Pier', dueDate: '2026-08-15' })
    const object = taskRecordFixture({ name: 'Dock', dueDate: '2026-08-15' })
    await chatToolVault()?.saveObject('task', object, {
      previous,
      fromDisk: (disk) => (disk ? { ...disk, name: 'Dock' } : null),
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.previous).toBe(previous)
    expect(requests[0]?.fromDisk?.(taskRecordFixture({ name: 'Pier', dueDate: '2026-09-01' }))).toMatchObject({
      name: 'Dock',
      dueDate: '2026-09-01',
    })
    expect(requests[0]?.createOnly).toBeUndefined()
    hook.unmount()
  })

  it('drops an unused coding-agent grant when the run ends or the main process rejects it', async () => {
    const approveListeners = new Set<(request: { requestId: string; callId: string; name: string; input: Record<string, unknown> }) => void>()
    const exitListeners = new Set<(event: { requestId: string; kind: 'exit'; code: number | null }) => void>()
    let accepted = false
    initPlatformApi(testPlatformApi({
      onCodingAgentApproveWrite: (callback) => { approveListeners.add(callback); return () => approveListeners.delete(callback) },
      codingAgentApproveWriteResult: async () => (accepted ? { ok: true as const } : { ok: false as const, reason: 'not-pending' as const }),
      onCodingAgentEvent: (callback) => { exitListeners.add(callback); return () => exitListeners.delete(callback) },
    }))
    renderBridge({ loadedObjects: () => [taskRecordFixture({ id: 'task_1', name: 'Harbor' })] })
    const args = { id: 'task_1' }
    for (const listener of approveListeners) listener({ requestId: 'run-1', callId: 'c1', name: 'delete_object', input: args })
    await approveOpenDialog()
    await vi.waitFor(() => expect(chatToolApprovalGate.findApproved('delete_object', args, 'run-1')).toBeNull())

    accepted = true
    for (const listener of approveListeners) listener({ requestId: 'run-2', callId: 'c2', name: 'delete_object', input: args })
    await approveOpenDialog()
    await vi.waitFor(() => expect(chatToolApprovalGate.findApproved('delete_object', args, 'run-2')).toBeTruthy())
    expect(chatToolApprovalGate.findApproved('complete_task', args, 'run-2')).toBeNull()
    for (const listener of exitListeners) listener({ requestId: 'run-2', kind: 'exit', code: null })
    expect(chatToolApprovalGate.findApproved('delete_object', args, 'run-2')).toBeNull()
  })

  it('closes a coding-agent write dialog main withdraws because the agent gave up on the call', async () => {
    const approveListeners = new Set<(request: { requestId: string; callId: string; name: string; input: Record<string, unknown> }) => void>()
    const cancelListeners = new Set<(cancel: { requestId: string; callId: string }) => void>()
    const results: Array<{ callId: string; approvalId?: string; error?: string }> = []
    initPlatformApi(testPlatformApi({
      onCodingAgentApproveWrite: (callback) => { approveListeners.add(callback); return () => approveListeners.delete(callback) },
      onCodingAgentApproveWriteCancel: (callback) => { cancelListeners.add(callback); return () => cancelListeners.delete(callback) },
      codingAgentApproveWriteResult: async (result) => { results.push(result); return { ok: false as const, reason: 'not-pending' as const } },
    }))
    renderBridge({ loadedObjects: () => [taskRecordFixture({ id: 'task_1', name: 'Harbor' })] })
    const args = { id: 'task_1' }
    for (const listener of approveListeners) listener({ requestId: 'run-1', callId: 'c1', name: 'delete_object', input: args })
    const approveButtons = () => [...document.querySelectorAll('button')].filter((entry) => entry.textContent === 'Approve')
    await vi.waitFor(() => expect(approveButtons().length).toBeGreaterThan(0))
    for (const listener of cancelListeners) listener({ requestId: 'run-1', callId: 'c1' })
    await vi.waitFor(() => expect(approveButtons()).toHaveLength(0))
    await vi.waitFor(() => expect(results).toHaveLength(1))
    expect(results[0]).toMatchObject({ callId: 'c1' })
    expect(results[0]?.approvalId ?? '').toBe('')
    expect(chatToolApprovalGate.findApproved('delete_object', args)).toBeNull()
  })

  it('serves run_model as ONE native-tool turn with the sidecar\'s tools', async () => {
    const platform = fakePlatform()
    renderBridge()
    const tools = [{ name: 'run_python', description: 'Run code', inputSchema: { type: 'object' } }]
    platform.request({ requestId: 'r1', callId: 1, method: 'run_model', params: { messages: [{ role: 'user', content: 'hi' }], tools } })
    const call = await waitForModelCall(1)
    expect(call.config).toEqual(anthropic)
    expect(call.request).toEqual({ messages: [{ role: 'user', content: 'hi' }], tools })
  })

  it('aborts an in-flight model call when main cancels that call', async () => {
    const platform = fakePlatform()
    renderBridge()
    platform.request({ requestId: 'r1', callId: 7, method: 'run_model', params: { messages: [] } })
    const call = await waitForModelCall(1)
    expect(call.signal?.aborted).toBe(false)
    platform.cancel({ requestId: 'r1', callId: 7 })
    expect(call.signal?.aborted).toBe(true)
  })

  it('aborts every in-flight model call of a run when the run ends', async () => {
    const platform = fakePlatform()
    renderBridge()
    platform.request({ requestId: 'r1', callId: 1, method: 'run_model', params: { messages: [{ role: 'user', content: 'one' }] } })
    platform.request({ requestId: 'r2', callId: 2, method: 'run_model', params: { messages: [{ role: 'user', content: 'two' }] } })
    await waitForModelCall(2)
    const first = callWithPrompt('one')
    const second = callWithPrompt('two')
    platform.event({ requestId: 'r1', kind: 'exit', code: 0 })
    expect(first?.signal?.aborted).toBe(true)
    expect(second?.signal?.aborted).toBe(false)
    platform.cancel({ requestId: 'r2' })
    expect(second?.signal?.aborted).toBe(true)
  })

  it('answers bridge calls for a run that already ended with an error', async () => {
    const platform = fakePlatform()
    renderBridge()
    platform.event({ requestId: 'r9', kind: 'exit', code: 0 })
    platform.request({ requestId: 'r9', callId: 3, method: 'current_date', params: {} })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(platform.responses[0]).toMatchObject({ requestId: 'r9', callId: 3, ok: false })
  })

  it('deletes through the app\'s one delete operation (A2)', async () => {
    const platform = fakePlatform()
    const task = { id: 'task_1', name: 'Old' } as unknown as WorkspaceObject
    const runDeleteSet = vi.fn(async () => true)
    renderBridge({ loadedObjects: () => [task], runDeleteSet })
    platform.request({ requestId: 'r1', callId: 1, method: 'delete_object', params: { id: 'task_1' } })
    await approveOpenDialog()
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(platform.responses[0]).toMatchObject({ ok: true, result: { id: 'task_1', deleted: true } })
    expect(runDeleteSet).toHaveBeenCalledWith(expect.any(String), [{ kind: 'task', id: 'task_1', title: 'Old' }], { agentRunId: 'r1' })
  })

  // docs/sandboxed-agents-design.md promises whole-vault reads: an object the window has not
  // loaded is read from its file by id, never answered "not found".
  it('reads, patches and deletes an object the window has not loaded, from its file by id', async () => {
    const platform = fakePlatform()
    const note = { id: 'note_unloaded', body: 'From the file', createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z' } as unknown as WorkspaceObject
    const runDeleteSet = vi.fn(async () => true)
    renderBridge({ objectRepository: fakeObjectRepository([note]), runDeleteSet })

    platform.request({ requestId: 'r1', callId: 1, method: 'read_object', params: { id: 'note_unloaded' } })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(platform.responses[0]).toMatchObject({ ok: true, result: { id: 'note_unloaded', body: 'From the file' } })

    platform.request({ requestId: 'r1', callId: 2, method: 'delete_object', params: { id: 'note_unloaded' } })
    await approveOpenDialog()
    await vi.waitFor(() => expect(platform.responses).toHaveLength(2))
    expect(platform.responses[1]).toMatchObject({ ok: true })
    expect(runDeleteSet).toHaveBeenCalledWith(expect.any(String), [expect.objectContaining({ kind: 'note', id: 'note_unloaded' })], { agentRunId: 'r1' })
  })

  it('reports an object whose file cannot be read as unavailable, never as not found (READ-2)', async () => {
    const platform = fakePlatform()
    renderBridge({ objectRepository: fakeObjectRepository([], { unparseable: ['note_broken'] }) })

    platform.request({ requestId: 'r1', callId: 1, method: 'read_object', params: { id: 'note_broken' } })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(platform.responses[0]).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  })

  it('serves list_objects and search_vault through the read model, and reports an unloaded index as not ready', async () => {
    const platform = fakePlatform()
    const listRows = vi.fn(({ input }: { input: { kind: string; page: { limit: number; offset: number } } }) => ({ rows: [{ id: 'task_1' }], totalCount: 7, page: input.page }) as never)
    const { unmount } = renderBridge({ readModel: fakeReadModelReader({ listRows, globalSearchRows: () => [] }) })
    platform.request({ requestId: 'r1', callId: 1, method: 'list_objects', params: { kind: 'task', query: 'x', limit: 2, offset: 5 } })
    platform.request({ requestId: 'r1', callId: 2, method: 'search_vault', params: { query: 'budget' } })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(2))
    expect(listRows).toHaveBeenCalledWith({ input: { kind: 'task', search: 'x', page: { limit: 2, offset: 5 }, filters: { archive: 'active' } } }, expect.anything())
    expect(platform.responses.find((response) => response.callId === 1)).toMatchObject({ ok: true, result: { items: [{ id: 'task_1' }], totalCount: 7 } })
    expect(platform.responses.find((response) => response.callId === 2)).toMatchObject({ ok: true, result: { items: [] } })
    unmount()

    renderBridge({ readModel: testReadModelReader(null) })
    platform.request({ requestId: 'r2', callId: 3, method: 'list_objects', params: { kind: 'task' } })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(3))
    expect(platform.responses[2]).toMatchObject({ ok: true, result: { ok: false, error: expect.stringContaining("can't list") } })
  })

  it('reports a failed or loading list instead of an empty page', async () => {
    const platform = fakePlatform()
    const listRows = (args: { input: { kind: string; page: { limit: number; offset: number } } }) => {
      const page = args.input.page
      if (args.input.kind === 'task') return { rows: [], totalCount: 0, error: 'index down', page }
      if (args.input.kind === 'note') return { rows: [], totalCount: 0, loading: true, page }
      return { rows: [], totalCount: 0, page }
    }
    renderBridge({ readModel: fakeReadModelReader({ listRows, globalSearchRows: () => [] }) })
    platform.request({ requestId: 'r1', callId: 1, method: 'list_objects', params: { kind: 'task' } })
    platform.request({ requestId: 'r1', callId: 2, method: 'list_objects', params: { kind: 'note' } })
    platform.request({ requestId: 'r1', callId: 3, method: 'list_objects', params: { kind: 'project' } })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(3))
    expect(platform.responses.find((response) => response.callId === 1)).toMatchObject({ ok: true, result: { ok: false, error: 'index down' } })
    expect(platform.responses.find((response) => response.callId === 2)).toMatchObject({ ok: true, result: { ok: false, error: 'The read model is still loading.' } })
    expect(platform.responses.find((response) => response.callId === 3)).toMatchObject({ ok: true, result: { ok: true, totalCount: 0, items: [] } })
  })

  it('patches through the approval dialog and saves only that patch over the later file', async () => {
    const platform = fakePlatform()
    const note = noteRecordFixture({ id: 'note_1', body: 'Hello', sourceQuoteText: 'Old quote' })
    let current = note
    const requests: SaveObjectRequest[] = []
    renderBridge({
      loadedObjects: () => [current],
      saveObjectMutation: async (request) => {
        requests.push(request)
        return makeEmptyObjectMutationReport()
      },
    })
    platform.request({ requestId: 'r1', callId: 1, method: 'patch_object', params: { id: 'note_1', patch: { sourceQuoteText: 'New quote' } } })
    await vi.waitFor(() => expect(document.body.textContent).toContain('New quote'))
    current = { ...note, body: 'Hello SYNC' }
    await approveOpenDialog()
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(platform.responses[0]).toMatchObject({ ok: true, result: { id: 'note_1' } })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.previous).toMatchObject({ body: 'Hello SYNC', sourceQuoteText: 'Old quote' })
    expect(requests[0]?.object).toMatchObject({ body: 'Hello SYNC', sourceQuoteText: 'New quote' })
    expect(requests[0]?.fromDisk?.(noteRecordFixture({ id: 'note_1', body: 'On disk', sourceQuoteText: 'Old quote' }))).toMatchObject({
      body: 'On disk',
      sourceQuoteText: 'New quote',
    })
  })

  it('refuses an Inbox rename and a referenced project delete before the dialog', async () => {
    const platform = fakePlatform()
    const inbox = inboxProjectRecord('2026-07-01T00:00:00.000Z')
    const project = projectRecordFixture({ id: 'project_alpha', name: 'Alpha' })
    const saves: SaveObjectRequest[] = []
    renderBridge({
      loadedObjects: () => [inbox, project],
      saveObjectMutation: async (request) => { saves.push(request); return makeEmptyObjectMutationReport() },
      deleteGatePorts: () => ({
        ...(({ settleWrites: async () => {}, indexCaughtUp: async () => true, blockingRefs: async () => [], readLinker: async () => ({ status: 'absent' }), otherHolders: async () => [] })),
        blockingRefs: async (ids) => ids.includes('project_alpha') ? [{ fromKind: 'note', fromId: 'note_a', toId: 'project_alpha' }, { fromKind: 'note', fromId: 'note_b', toId: 'project_alpha' }] : [],
        readLinker: async (_kind, id) => ({ status: 'present', title: id, archived: false }),
      }),
    })
    platform.request({ requestId: 'r1', callId: 1, method: 'patch_object', params: { id: inboxProjectId, patch: { name: 'Archive' } } })
    platform.request({ requestId: 'r1', callId: 2, method: 'delete_object', params: { id: 'project_alpha' } })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(2))
    expect(platform.responses.find((response) => response.callId === 1)).toMatchObject({
      ok: false,
      error: { message: 'Inbox is a system project and cannot be renamed.' },
    })
    expect(platform.responses.find((response) => response.callId === 2)?.error?.message).toMatch(/2 notes link to it/)
    expect(document.body.textContent ?? '').not.toContain('Approve')
    expect(saves).toEqual([])
  })

  it('stores a source: asset bytes first, then the metadata create-if-absent (A2)', async () => {
    const platform = fakePlatform()
    const writes: string[] = []
    const writeBinaryFile = vi.fn(async (path: string, bytes: Uint8Array) => { writes.push(`${path} ${bytes.byteLength}`) })
    Object.assign((await import('../platform/platformApi')).platformApi() ?? {}, { writeBinaryFile })
    const saves: SaveObjectRequest[] = []
    renderBridge({ saveObjectMutation: async (request) => { saves.push(request); return makeEmptyObjectMutationReport() } })
    platform.request({ requestId: 'r1', callId: 1, method: 'store_source', params: { fileName: 'chart.pdf', dataBase64: btoa('%PDF') } })
    await approveOpenDialog()
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    const { id } = at(platform.responses, 0).result as { id: string }
    expect(writes).toEqual([`/vault/assets/${id}/chart.pdf 4`])
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ kind: 'source', createOnly: true, agentRunId: 'r1', object: { id, originalFileName: 'chart.pdf', mimeType: 'application/pdf', byteSize: 4 } })
    // Both writes are tagged as run r1's own (FR87).
    expect(writeBinaryFile).toHaveBeenCalledWith(expect.any(String), expect.any(Uint8Array), { agentRunId: 'r1' })
  })

  it('removes the asset again when the source metadata cannot be saved (A2)', async () => {
    const platform = fakePlatform()
    const deleteFile = vi.fn(async () => undefined)
    Object.assign((await import('../platform/platformApi')).platformApi() ?? {}, { writeBinaryFile: vi.fn(async () => undefined), deleteFile })
    renderBridge({ saveObjectMutation: async () => ({ failed: [{ error: { message: 'exists' } }] }) as never })
    platform.request({ requestId: 'r1', callId: 1, method: 'store_source', params: { fileName: 'a.csv', dataBase64: btoa('a,b') } })
    await approveOpenDialog()
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(platform.responses[0]).toMatchObject({ ok: false, error: { message: 'exists' } })
    // The cleanup is the run's own write too (FR87).
    expect(deleteFile).toHaveBeenCalledWith(expect.stringMatching(/^\/vault\/assets\/source_[^/]+\/a\.csv$/), { agentRunId: 'r1' })
  })

  it('claims the paths of every write with main before writing (one commit per run, A2)', async () => {
    const platform = fakePlatform()
    const order: string[] = []
    const agentClaimPaths = vi.fn(async (request: { requestId: string; paths: string[] }) => { order.push(`claim ${request.requestId} ${request.paths.join(',')}`); return { ok: true as const } })
    Object.assign((await import('../platform/platformApi')).platformApi() ?? {}, { agentClaimPaths })
    renderBridge({ saveObjectMutation: async (request) => { order.push(`save ${request.object.id}`); return makeEmptyObjectMutationReport() } })
    platform.request({ requestId: 'r1', callId: 1, method: 'create_object', params: { kind: 'note', fields: { body: 'Hi' } } })
    await approveOpenDialog()
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    const { id } = at(platform.responses, 0).result as { id: string }
    expect(order).toEqual([`claim r1 note/${id}.md`, `save ${id}`])
  })

  it('fails the write when main refuses the claim (the run ended or has no vault)', async () => {
    const platform = fakePlatform()
    const save = vi.fn(async () => makeEmptyObjectMutationReport())
    Object.assign((await import('../platform/platformApi')).platformApi() ?? {}, { agentClaimPaths: async () => ({ ok: false as const, reason: 'The agent run has ended.' }) })
    renderBridge({ saveObjectMutation: save })
    platform.request({ requestId: 'r1', callId: 1, method: 'create_object', params: { kind: 'note', fields: { body: 'Hi' } } })
    await approveOpenDialog()
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(platform.responses[0]).toMatchObject({ ok: false, error: { message: 'The agent run has ended.' } })
    expect(save).not.toHaveBeenCalled()
  })

  it('finishes a run with main only after its in-flight writes settled (A2)', async () => {
    const platform = fakePlatform()
    const agentFinishRun = vi.fn(async () => null)
    Object.assign((await import('../platform/platformApi')).platformApi() ?? {}, { agentFinishRun, agentClaimPaths: async () => ({ ok: true as const }) })
    let started = false
    let releaseSave: () => void = () => {}
    renderBridge({ saveObjectMutation: () => new Promise((resolve) => { started = true; releaseSave = () => resolve(makeEmptyObjectMutationReport()) }) })
    platform.request({ requestId: 'r1', callId: 1, method: 'create_object', params: { kind: 'note', fields: { body: 'Hi' } } })
    await approveOpenDialog()
    await vi.waitFor(() => expect(started).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 10))
    platform.event({ requestId: 'r1', kind: 'exit', code: 0 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(agentFinishRun).not.toHaveBeenCalled()
    releaseSave()
    await vi.waitFor(() => expect(agentFinishRun).toHaveBeenCalledWith('r1'))
    expect(agentFinishRun).toHaveBeenCalledTimes(1)
  })

  it('tells main which model served each run_model call (run log, A2)', async () => {
    const platform = fakePlatform()
    const ai = await import('../services/ai')
    vi.mocked(ai.runModelToolTurn).mockImplementationOnce(async () => ({ text: 'done', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } }))
    renderBridge()
    platform.request({ requestId: 'r1', callId: 1, method: 'run_model', params: { messages: [] } })
    await vi.waitFor(() => expect(platform.responses).toHaveLength(1))
    expect(at(platform.responses, 0).result).toMatchObject({ text: 'done', model: 'anthropic/claude-sonnet-4-6' })
  })

  it('runs a coding-agent chat tool while the sandbox bridge is off', async () => {
    const tools = installCodingAgentTools()
    renderBridge({
      enabled: false,
      queryTools: {
        queryDayTool: async () => null,
        queryTaskTool: async (query: string) => ({ tasks: [{ id: 'task_a', query }] }),
        queryNoteTool: async () => null,
        queryPersonTool: async () => ({ people: [{ id: 'person_a', name: 'Alex' }] }),
        queryProjectTool: async () => null,
        queryTranscriptTool: async () => null,
        queryChatTool: async () => null,
      } as never,
    })
    tools.deliver({ requestId: 'r1', callId: 'c1', name: 'query_tasks', input: { query: 'inbox' }, vaultRoot: '/vault' })
    await vi.waitFor(() => expect(tools.results).toHaveLength(1))
    expect(tools.results[0]?.ok).toBe(true)
    expect(JSON.parse(tools.results[0]?.output ?? '')).toEqual({ tasks: [{ id: 'task_a', query: { query: 'inbox' } }] })
  })

  it('refuses a coding-agent tool after the window switches vaults', async () => {
    const tools = installCodingAgentTools()
    renderBridge({
      vaultPath: '/vaults/b',
      queryTools: {
        queryDayTool: async () => null,
        queryTaskTool: async () => ({ tasks: [{ id: 'from-b' }] }),
        queryNoteTool: async () => null,
        queryPersonTool: async () => null,
        queryProjectTool: async () => null,
        queryTranscriptTool: async () => null,
        queryChatTool: async () => null,
      } as never,
    })
    tools.deliver({ requestId: 'r1', callId: 'c1', name: 'query_tasks', input: { query: 'inbox' }, vaultRoot: '/vaults/a' })
    await vi.waitFor(() => expect(tools.results).toHaveLength(1))
    expect(tools.results[0]?.ok).toBe(false)
    expect(tools.results[0]?.error).toMatch(/different vault/)
    expect(tools.results[0]?.output).toBeUndefined()
  })

  it('skips a coding-agent tool once that run has exited', async () => {
    const tools = installCodingAgentTools()
    const queryTaskTool = vi.fn(async () => ({ tasks: [{ id: 'task_a' }] }))
    renderBridge({ queryTools: { queryTaskTool } as never })
    tools.exit('other-run')
    tools.deliver({ requestId: 'r1', callId: 'c1', name: 'query_tasks', input: { query: 'inbox' }, vaultRoot: '/vault' })
    await vi.waitFor(() => expect(tools.results).toHaveLength(1))
    expect(queryTaskTool).toHaveBeenCalledTimes(1)
    expect(tools.results[0]?.ok).toBe(true)

    tools.exit('r1')
    tools.deliver({ requestId: 'r1', callId: 'c2', name: 'query_tasks', input: { query: 'inbox' }, vaultRoot: '/vault' })
    await vi.waitFor(() => expect(tools.results).toHaveLength(2))
    expect(queryTaskTool).toHaveBeenCalledTimes(1)
    expect(tools.results[1]).toMatchObject({ ok: false, error: expect.stringMatching(/cancelled/) })
  })

  /** Holds the first file read. `exit` aborts that run before the read returns. The grant owner is not the run id, so the exit does not revoke it. */
  async function deleteWhileLoadHeld(exit: boolean) {
    const tools = installCodingAgentTools()
    const repo = fakeObjectRepository([taskRecordFixture({ id: 'task_1', name: 'Harbor' })])
    const read = repo.getObjectResult.getMockImplementation()
    if (!read) throw new Error('object read is missing')
    let releaseLoad: () => void = () => undefined
    let held = false
    repo.getObjectResult.mockImplementation(async (kind, id) => {
      if (!held) {
        held = true
        await new Promise<void>((resolve) => { releaseLoad = resolve })
      }
      return read(kind, id)
    })
    const runDeleteSet = vi.fn(async () => true)
    renderBridge({ loadedObjects: () => [], objectRepository: repo, runDeleteSet })
    const args = { id: 'task_1' }
    const definition = chatToolByName('delete_object')
    if (!definition) throw new Error('delete_object is missing')
    const grant = chatToolApprovalGate.submit(definition, args, {}, 'kept')
    chatToolApprovalGate.resolve(grant.id, 'approve')
    const requestId = exit ? 'run-del' : 'run-ok'
    tools.deliver({ requestId, callId: 'c1', name: 'delete_object', input: args, vaultRoot: '/vault', approvalId: grant.id })
    await vi.waitFor(() => expect(repo.getObjectResult).toHaveBeenCalled(), { timeout: 5000 })
    if (exit) tools.exit(requestId)
    expect(chatToolApprovalGate.findApproved('delete_object', args, 'kept')).toBe(grant.id)
    releaseLoad()
    await vi.waitFor(() => expect(tools.results).toHaveLength(1))
    return { runDeleteSet, result: tools.results[0] }
  }

  it('does not delete when the coding-agent run exits while the object load is in flight', async () => {
    const { runDeleteSet, result } = await deleteWhileLoadHeld(true)
    expect(runDeleteSet).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/cancelled/) })
  })

  it('deletes a coding-agent object when the load finishes and the run is still going', async () => {
    const { runDeleteSet, result } = await deleteWhileLoadHeld(false)
    expect(runDeleteSet).toHaveBeenCalledTimes(1)
    expect(result?.ok).toBe(true)
  })

  it('makes this window\'s vault the one its agent runs commit to (A2)', async () => {
    fakePlatform()
    const { sandboxAgentVaultRoot } = await import('../services/agentRunContext')
    const { unmount } = renderBridge({ vaultPath: '/Users/me/Vault' })
    expect(sandboxAgentVaultRoot()).toBe('/Users/me/Vault')
    unmount()
    expect(sandboxAgentVaultRoot()).toBeNull()
  })
})
