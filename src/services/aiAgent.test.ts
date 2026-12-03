import { afterEach, describe, expect, it, vi } from 'vitest'
import { runSandboxAgent, streamSandboxAgent } from './aiAgent'
import { chatToolApprovalGate, ensureWriteApproval, registerChatToolApprovalPrompt, resetRunWritePoliciesForTests } from './chatToolWrite'
import { setSandboxAgentVaultRoot } from './agentRunContext'
import { runModel, streamModel, type AiResponse } from './ai'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { AgentEvent } from '../platform/agentPlatformTypes'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

const agentModel: ModelConfig = { provider: 'agent', model: 'poutine-agent-python' }

function chatMessage(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: `msg_${role}_${content.length}`, role, content, createdAt: new Date().toISOString() }
}

function line(json: Record<string, unknown>) {
  return JSON.stringify(json)
}

// Fixture lines in the sidecar's canonical shapes (sandbox/.../protocol.py).
const initLine = line({ type: 'system', subtype: 'init', session_id: 'agentrun_xyz' })

function textDeltaLine(text: string) {
  return line({ type: 'stream_event', session_id: 'agentrun_xyz', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
}

const toolUseLine = line({
  type: 'assistant',
  session_id: 'agentrun_xyz',
  message: { content: [{ type: 'tool_use', name: 'query_tasks', input: { query: 'overdue' } }] },
})

function resultLine(extra: Record<string, unknown> = {}) {
  return line({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Two tasks are overdue.',
    session_id: 'agentrun_xyz',
    usage: { input_tokens: 30, output_tokens: 12 },
    ...extra,
  })
}

/** In-memory platformApi bridge: streamSandboxAgent talks to this instead of Electron. */
function fakeAgentBridge(events: AgentEvent[], startResult: { ok: true } | { ok: false; reason: string } = { ok: true }) {
  const listeners = new Set<(event: AgentEvent) => void>()
  const abort = vi.fn(async () => ({ ok: true as const }))
  const start = vi.fn(async (request: { requestId: string }) => {
    if (startResult.ok) {
      queueMicrotask(() => {
        for (const event of events) {
          for (const listener of listeners) listener({ ...event, requestId: request.requestId })
        }
      })
    }
    return startResult
  })
  const api: PlatformApi = testPlatformApi({
    agentStart: start as PlatformApi['agentStart'],
    agentAbort: abort,
    onAgentEvent: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  })
  initPlatformApi(api)
  return { start, abort }
}

function bridgeEvents(lines: string[], exit: { code: number | null; error?: string } = { code: 0 }): AgentEvent[] {
  return [
    ...lines.map((value) => ({ requestId: '', kind: 'line' as const, line: value })),
    { requestId: '', kind: 'exit' as const, ...exit },
  ]
}

async function collect(generator: AsyncGenerator<AiResponse, AiResponse, void>) {
  const yields: AiResponse[] = []
  while (true) {
    const next = await generator.next()
    if (next.done) return { yields, final: next.value }
    yields.push(next.value)
  }
}

afterEach(() => {
  setSandboxAgentVaultRoot(null)
  initPlatformApi(null as never)
  chatToolApprovalGate.releaseAll()
  registerChatToolApprovalPrompt(null)
  resetRunWritePoliciesForTests()
  vi.restoreAllMocks()
})

describe('streamSandboxAgent', () => {
  it('streams deltas, renders tool status lines, and finishes with usage + session id', async () => {
    fakeAgentBridge(bridgeEvents([initLine, toolUseLine, textDeltaLine('Two tasks '), textDeltaLine('are overdue.'), resultLine()]))
    const { yields, final } = await collect(streamSandboxAgent([chatMessage('user', 'What is overdue?')]))
    expect(yields.length).toBeGreaterThan(0)
    expect(final.content).toContain('⏺ query_tasks(overdue)')
    expect(final.content).toContain('Two tasks are overdue.')
    expect(final.inputTokens).toBe(30)
    expect(final.outputTokens).toBe(12)
  })

  it('sends the whole conversation every turn', async () => {
    const { start } = fakeAgentBridge(bridgeEvents([initLine, resultLine()]))
    await collect(streamSandboxAgent([
      chatMessage('system', 'Date policy: use local dates.'),
      chatMessage('user', 'first'),
      chatMessage('assistant', 'reply'),
      chatMessage('user', 'second'),
    ]))
    const request = at(start.mock.calls, 0)[0] as Record<string, unknown>
    expect(request).toMatchObject({
      prompt: 'second',
      system: 'Date policy: use local dates.',
      history: [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }],
    })
    expect(request.sessionId).toBeUndefined()
  })

  it('keeps the most recent history within the budget', async () => {
    const { start } = fakeAgentBridge(bridgeEvents([initLine, resultLine()]))
    const long = 'x'.repeat(150_000)
    await collect(streamSandboxAgent([
      chatMessage('user', `oldest ${long}`),
      chatMessage('assistant', `old ${long}`),
      chatMessage('user', `recent ${long}`),
      chatMessage('assistant', 'recent reply'),
      chatMessage('user', 'now'),
    ], undefined))
    const history = (at(start.mock.calls, 0)[0] as unknown as { history: Array<{ content: string }> }).history
    expect(history.map((message) => message.content.slice(0, 6))).toEqual(['old xx', 'recent', 'recent'])
  })

  it('clears the run write policy when events.return throws, and still reports the queued label', async () => {
    const listeners = new Set<(event: AgentEvent) => void>()
    let requestId = ''
    initPlatformApi(testPlatformApi({
      agentStart: (async (request: { requestId: string }) => {
        requestId = request.requestId
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({ requestId, kind: 'line', line: initLine })
            listener({ requestId, kind: 'line', line: textDeltaLine('partial') })
          }
        })
        return { ok: true as const }
      }) as PlatformApi['agentStart'],
      agentAbort: (() => { throw new Error('return failed') }) as PlatformApi['agentAbort'],
      onAgentEvent: (callback) => {
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
    }))
    const queued = vi.fn()
    const generator = streamSandboxAgent([chatMessage('user', 'tidy Harbor')], undefined, {
      trigger: 'schedule',
      writeChoice: 'queue',
      vaultRoot: '/vaults/one',
      routineId: 'routine_1',
      agentName: 'Morning briefing',
      onApprovalsQueued: queued,
    })
    const first = await generator.next()
    expect(first.done).toBe(false)
    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, requestId)).rejects.toThrow(/8:00 AM/)
    await expect(generator.return(undefined as never)).rejects.toThrow('return failed')
    expect(queued).toHaveBeenCalledWith(['Delete an object (Harbor)'], requestId)
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    const interactive = ensureWriteApproval('delete_object', { id: 'task_2' }, { label: 'Pier' }, requestId)
    await vi.waitFor(() => expect(prompt).toHaveBeenCalled())
    chatToolApprovalGate.resolve(prompt.mock.calls[0]?.[0].id as string, 'deny')
    await expect(interactive).resolves.toBeNull()
  })

  it.each([
    ['queue', { approvedInChat: true }, 'asks'],
    ['queue', {}, 'queues'],
    ['allow', { approvedInChat: true }, 'pregrants'],
    ['deny', { approvedInChat: true }, 'refuses'],
  ] as const)('a scheduled-policy run on Writes %s with %j %s its write (SEC-10)', async (writeChoice, extra, outcome) => {
    const listeners = new Set<(event: AgentEvent) => void>()
    let requestId = ''
    initPlatformApi(testPlatformApi({
      agentStart: (async (request: { requestId: string }) => {
        requestId = request.requestId
        queueMicrotask(() => { for (const listener of listeners) { listener({ requestId, kind: 'line', line: initLine }); listener({ requestId, kind: 'line', line: textDeltaLine('partial') }) } })
        return { ok: true as const }
      }) as PlatformApi['agentStart'],
      agentAbort: (() => { throw new Error('return failed') }) as PlatformApi['agentAbort'],
      onAgentEvent: (callback) => { listeners.add(callback); return () => listeners.delete(callback) },
    }))
    const generator = streamSandboxAgent([chatMessage('user', 'tidy')], undefined, { trigger: 'schedule', writeChoice, vaultRoot: '/vaults/one', routineId: 'routine_1', agentName: 'Tidy', ...extra })
    await generator.next()
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    const write = ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, requestId)
    if (outcome === 'asks') {
      await vi.waitFor(() => expect(prompt).toHaveBeenCalled())
      chatToolApprovalGate.resolve(prompt.mock.calls[0]?.[0].id as string, 'deny')
      await expect(write).resolves.toBeNull()
    } else if (outcome === 'queues') await expect(write).rejects.toThrow(/8:00 AM/)
    else if (outcome === 'refuses') await expect(write).rejects.toThrow(/set to deny/)
    else await expect(write).resolves.toEqual(expect.any(String))
    expect(prompt).toHaveBeenCalledTimes(outcome === 'asks' ? 1 : 0)
    await expect(generator.return(undefined as never)).rejects.toThrow('return failed')
  })

  it('aborts the run when the consumer stops reading early', async () => {
    const { abort } = fakeAgentBridge(bridgeEvents([initLine, textDeltaLine('partial')]))
    const generator = streamSandboxAgent([chatMessage('user', 'hi')])
    await generator.next()
    await generator.return(undefined as never)
    expect(abort).toHaveBeenCalled()
  })

  it('throws when the platform has no agent bridge (mobile/web)', async () => {
    initPlatformApi({} as PlatformApi)
    await expect(collect(streamSandboxAgent([chatMessage('user', 'hi')])))
      .rejects.toThrow(/not available on this device/)
  })

  it('says what a refused start means, by its closed reason', async () => {
    fakeAgentBridge([], { ok: false, reason: 'runtime-missing' })
    await expect(collect(streamSandboxAgent([chatMessage('user', 'hi')])))
      .rejects.toThrow('The Python runtime for agents is not installed yet. Install it in Settings → Components.')
  })

  it('reports error results as thrown errors', async () => {
    fakeAgentBridge(bridgeEvents([initLine, line({
      type: 'result', subtype: 'error', is_error: true, result: 'bridge exploded', usage: { input_tokens: 0, output_tokens: 0 },
    })], { code: 1 }))
    await expect(collect(streamSandboxAgent([chatMessage('user', 'hi')])))
      .rejects.toThrow('bridge exploded')
  })

  it('reports unexpected exits with stderr detail', async () => {
    fakeAgentBridge(bridgeEvents([initLine], { code: 3, error: 'python blew up' }))
    await expect(collect(streamSandboxAgent([chatMessage('user', 'hi')])))
      .rejects.toThrow('python blew up')
  })

  it('aborts the run when the signal fires', async () => {
    const { abort } = fakeAgentBridge(bridgeEvents([initLine]))
    const controller = new AbortController()
    const generator = streamSandboxAgent([chatMessage('user', 'hi')], controller.signal)
    const pending = collect(generator)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(abort).toHaveBeenCalled()
  })
})

describe('agent provider dispatch', () => {
  it('streamModel routes the agent provider through the sandbox generator', async () => {
    fakeAgentBridge(bridgeEvents([initLine, textDeltaLine('hello'), resultLine({ result: 'hello' })]))
    const { final } = await collect(streamModel(agentModel, [chatMessage('user', 'hi')]))
    expect(final.content).toContain('hello')
  })

  it('runModel drains the sandbox stream to a final response', async () => {
    fakeAgentBridge(bridgeEvents([initLine, textDeltaLine('done'), resultLine({ result: 'done' })]))
    const response = await runModel(agentModel, [chatMessage('user', 'hi')])
    expect(response.content).toContain('done')
    expect(response.inputTokens).toBe(30)
  })

  it('starts chat runs in the window\'s vault with a run id and the chat trigger (A2)', async () => {
    const { start } = fakeAgentBridge(bridgeEvents([initLine, resultLine()]))
    setSandboxAgentVaultRoot('/Users/me/Vault')
    await collect(streamSandboxAgent([chatMessage('user', 'hi')]))
    const request = at(start.mock.calls, 0)[0] as Record<string, unknown>
    expect(request).toMatchObject({ vaultRoot: '/Users/me/Vault', trigger: 'chat', agentName: 'Poutine Agent' })
    expect(request.requestId).toMatch(/^agentrun_[a-f0-9]{16}$/)
  })

  it('runs scheduled agents with the schedule trigger, id and name (A2)', async () => {
    const { start } = fakeAgentBridge(bridgeEvents([initLine, textDeltaLine('ok'), resultLine({ result: 'ok' })]))
    setSandboxAgentVaultRoot('/Users/me/Vault')
    const response = await runSandboxAgent([chatMessage('user', 'daily')], { trigger: 'schedule', routineId: 'routine_daily', agentName: 'Daily cleanup' })
    expect(response.content).toContain('ok')
    expect(at(start.mock.calls, 0)[0]).toMatchObject({ vaultRoot: '/Users/me/Vault', trigger: 'schedule', routineId: 'routine_daily', agentName: 'Daily cleanup' })
  })
})
