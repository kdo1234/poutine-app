import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyCodingAgentLine,
  codingAgentResponse,
  codingAgentToolArgSummary,
  codingAgentChatProvider,
  createCodingAgentStreamState,
  streamCodingAgent,
} from './codingAgentClient'
import { runModel, streamModel, type AiResponse } from './ai'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { CodingAgentEvent } from '../platform/agentPlatformTypes'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { testPlatformApi } from '../test/testPlatformApi'

const cliModel: ModelConfig = { provider: 'claude-code', model: 'claude-code' }

function chatMessage(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: `msg_${role}_${content.length}`, role, content, createdAt: new Date().toISOString() }
}

function line(json: Record<string, unknown>) {
  return JSON.stringify(json)
}

const initLine = line({ type: 'system', subtype: 'init', session_id: 'sess_abc123' })

function textDeltaLine(text: string) {
  return line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
}

const editToolLine = line({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'note/foo.md' } }] },
})

function resultLine(extra: Record<string, unknown> = {}) {
  return line({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    session_id: 'sess_abc123',
    usage: { input_tokens: 42, output_tokens: 7, cache_read_input_tokens: 5 },
    ...extra,
  })
}

/** In-memory platformApi bridge: streamCodingAgent talks to this instead of Electron. */
function fakeCliBridge(events: CodingAgentEvent[] | ((requestId: string) => CodingAgentEvent[]), startResult: { ok: true } | { ok: false; reason: string } = { ok: true }) {
  const listeners = new Set<(event: CodingAgentEvent) => void>()
  const abort = vi.fn(async () => ({ ok: true as const }))
  const start = vi.fn(async (request: { requestId: string }) => {
    if (startResult.ok) {
      const resolved = typeof events === 'function' ? events(request.requestId) : events
      queueMicrotask(() => {
        for (const event of resolved) {
          for (const listener of listeners) listener({ ...event, requestId: request.requestId })
        }
      })
    }
    // The bridge rejects a failed start (R14).
    if (!startResult.ok) throw new Error(startResult.reason)
    return startResult
  })
  const api: PlatformApi = testPlatformApi({
    codingAgentStart: start as PlatformApi['codingAgentStart'],
    codingAgentAbort: abort,
    onCodingAgentEvent: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  })
  initPlatformApi(api)
  return { start, abort }
}

function bridgeEvents(lines: string[], exit: { code: number | null; error?: string } = { code: 0 }): CodingAgentEvent[] {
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
  initPlatformApi(null as never)
  vi.restoreAllMocks()
})

describe('applyCodingAgentLine', () => {
  it('reads the init line without changing content', () => {
    const state = createCodingAgentStreamState()
    expect(applyCodingAgentLine(state, initLine)).toBe(false)
    expect(state.content).toBe('')
  })

  it('shows the message of a provider JSON error the agent passes through, not the JSON', () => {
    const codexBody = JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.", code: 'model_not_found' } })
    const state = createCodingAgentStreamState()
    applyCodingAgentLine(state, JSON.stringify({ type: 'result', subtype: 'error', is_error: true, session_id: 's', result: codexBody }))
    expect(state.errorMessage).toBe("The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.")
    const plain = createCodingAgentStreamState()
    applyCodingAgentLine(plain, JSON.stringify({ type: 'result', subtype: 'error', is_error: true, session_id: 's', result: 'Not logged in · Please run /login' }))
    expect(plain.errorMessage).toBe('Not logged in · Please run /login')
  })

  it('keeps the model the init line names, and puts it on the response', () => {
    const state = createCodingAgentStreamState()
    applyCodingAgentLine(state, JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-5' }))
    expect(state.servedModel).toBe('claude-opus-5-5')
    expect(codingAgentResponse(state, performance.now()).servedModel).toBe('claude-opus-5-5')
  })

  it('accumulates partial text deltas', () => {
    const state = createCodingAgentStreamState()
    expect(applyCodingAgentLine(state, textDeltaLine('Hello'))).toBe(true)
    expect(applyCodingAgentLine(state, textDeltaLine(' world'))).toBe(true)
    expect(state.content).toBe('Hello world')
  })

  it('renders tool_use blocks as compact status lines', () => {
    const state = createCodingAgentStreamState()
    applyCodingAgentLine(state, textDeltaLine('Editing now.'))
    expect(applyCodingAgentLine(state, editToolLine)).toBe(true)
    expect(state.content).toContain('⏺ Edit(note/foo.md)')
  })

  it('ignores non-JSON lines and unknown event types', () => {
    const state = createCodingAgentStreamState()
    expect(applyCodingAgentLine(state, 'not json')).toBe(false)
    expect(applyCodingAgentLine(state, line({ type: 'user', message: {} }))).toBe(false)
    expect(state.content).toBe('')
  })

  it('finishes with usage on a success result and falls back to the result text when nothing streamed', () => {
    const state = createCodingAgentStreamState()
    expect(applyCodingAgentLine(state, resultLine())).toBe(true)
    expect(state.finished).toBe(true)
    expect(state.errorMessage).toBeUndefined()
    expect(state.inputTokens).toBe(42)
    expect(state.outputTokens).toBe(7)
    expect(state.cachedTokens).toBe(5)
    expect(state.content).toBe('Done.')
  })

  it('counts cache creation on a coding-agent result', () => {
    const state = createCodingAgentStreamState()
    applyCodingAgentLine(state, resultLine({
      usage: { input_tokens: 42, output_tokens: 7, cache_read_input_tokens: 5, cache_creation_input_tokens: 11 },
    }))
    expect(state.cachedTokens).toBe(16)
    const createdOnly = createCodingAgentStreamState()
    applyCodingAgentLine(createdOnly, resultLine({
      usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 11 },
    }))
    expect(createdOnly.cachedTokens).toBe(11)
  })

  it('keeps streamed content on a success result instead of replacing it', () => {
    const state = createCodingAgentStreamState()
    applyCodingAgentLine(state, textDeltaLine('Streamed answer'))
    applyCodingAgentLine(state, resultLine())
    expect(state.content).toBe('Streamed answer')
  })

  it('records the error message from an error result', () => {
    const state = createCodingAgentStreamState()
    applyCodingAgentLine(state, resultLine({ subtype: 'error_during_execution', is_error: true, result: 'Execution failed.' }))
    expect(state.finished).toBe(true)
    expect(state.errorMessage).toBe('Execution failed.')
  })
})

describe('codingAgentToolArgSummary', () => {
  it('picks the most descriptive argument and truncates long values', () => {
    expect(codingAgentToolArgSummary({ file_path: 'note/foo.md' })).toBe('note/foo.md')
    expect(codingAgentToolArgSummary({ command: 'ls -la' })).toBe('ls -la')
    expect(codingAgentToolArgSummary(undefined)).toBe('')
    expect(codingAgentToolArgSummary({ other: 1 })).toBe('')
    expect(codingAgentToolArgSummary({ pattern: 'x'.repeat(120) })).toHaveLength(78)
  })
})

describe('codingAgentChatProvider', () => {
  it('answers for the three coding agents and streams through the shared contract', async () => {
    expect(codingAgentChatProvider.kinds).toEqual(['claude-code', 'copilot', 'codex'])
    fakeCliBridge(bridgeEvents([initLine, textDeltaLine('Hello'), resultLine()]))
    const config: ModelConfig = { provider: 'claude-code', model: 'claude-code' }
    const final = await codingAgentChatProvider.complete({ config, messages: [chatMessage('user', 'Hi')], options: { codingAgentVaultRoot: '/vault' } })
    expect(final.content).toBe('Hello')
  })

  it('refuses a provider that is not a coding agent', async () => {
    const config: ModelConfig = { provider: 'ollama', model: 'm' }
    await expect(collect(codingAgentChatProvider.stream({ config, messages: [] }))).rejects.toThrow('not a coding agent')
  })
})

describe('streamCodingAgent', () => {
  it('streams deltas and returns the final response with usage', async () => {
    fakeCliBridge(bridgeEvents([initLine, textDeltaLine('Hello'), textDeltaLine(' world'), resultLine()]))
    const { yields, final } = await collect(streamCodingAgent('claude-code', [chatMessage('user', 'Hi')], '/vault'))
    expect(yields.map((response) => response.content)).toEqual(['Hello', 'Hello world', 'Hello world'])
    expect(final.content).toBe('Hello world')
    expect(final.inputTokens).toBe(42)
    expect(final.outputTokens).toBe(7)
  })

  it('reports a clear error when the CLI is not installed', async () => {
    fakeCliBridge([], { ok: false, reason: 'The Claude Code CLI is not installed. Install it from https://claude.com/claude-code and try again.' })
    await expect(collect(streamCodingAgent('claude-code', [chatMessage('user', 'Hi')], '/vault')))
      .rejects.toThrow(/Claude Code CLI is not installed/)
  })

  it('reports a clear error when the platform has no CLI bridge (mobile/web)', async () => {
    initPlatformApi(testPlatformApi({}))
    await expect(collect(streamCodingAgent('claude-code', [chatMessage('user', 'Hi')], '/vault')))
      .rejects.toThrow(/only available in the Mac desktop app/)
  })

  it('surfaces stderr when the CLI exits without a result', async () => {
    fakeCliBridge(bridgeEvents([initLine], { code: 1, error: 'boom from stderr' }))
    await expect(collect(streamCodingAgent('claude-code', [chatMessage('user', 'Hi')], '/vault')))
      .rejects.toThrow('boom from stderr')
  })

  it('throws the result error message from an error result line', async () => {
    fakeCliBridge(bridgeEvents([initLine, resultLine({ is_error: true, subtype: 'error_max_turns', result: 'Reached max turns.' })], { code: 1 }))
    await expect(collect(streamCodingAgent('claude-code', [chatMessage('user', 'Hi')], '/vault')))
      .rejects.toThrow('Reached max turns.')
  })

  it('aborts the CLI child when the consumer stops reading early', async () => {
    const { abort } = fakeCliBridge(bridgeEvents([initLine, textDeltaLine('partial')]))
    const generator = streamCodingAgent('claude-code', [chatMessage('user', 'hi')], '/vault')
    await generator.next()
    await generator.return(undefined as never)
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('does not abort a CLI request that finished normally', async () => {
    const { abort } = fakeCliBridge(bridgeEvents([initLine, textDeltaLine('Hi'), resultLine()]))
    await collect(streamCodingAgent('claude-code', [chatMessage('user', 'hi')], '/vault'))
    expect(abort).not.toHaveBeenCalled()
  })

  it('aborts the CLI request when the signal fires', async () => {
    const { abort } = fakeCliBridge([initLine].map((value) => ({ requestId: '', kind: 'line' as const, line: value })))
    const controller = new AbortController()
    const generator = streamCodingAgent('claude-code', [chatMessage('user', 'Hi')], '/vault', controller.signal)
    const pending = collect(generator)
    queueMicrotask(() => controller.abort())
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(abort).toHaveBeenCalledTimes(1)
  })
})

describe('claude-code provider dispatch', () => {
  it('streams through streamModel with the claude-code branch', async () => {
    const yields: AiResponse[] = []
    const { start } = fakeCliBridge(bridgeEvents([initLine, textDeltaLine('Vault answer'), resultLine()]))
    for await (const response of streamModel(cliModel, [chatMessage('user', 'Hi')], undefined, undefined, { codingAgentVaultRoot: '/vaults/work' })) {
      yields.push(response)
    }
    // The CLI runs in the asking chat's vault.
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ vaultRoot: '/vaults/work' }))
    expect(yields.at(-1)?.content).toBe('Vault answer')
  })

  it('is refused by runModel: a coding agent works in chat only (A3a)', async () => {
    const { start } = fakeCliBridge(bridgeEvents([initLine, textDeltaLine('Batch answer'), resultLine()]))
    await expect(runModel(cliModel, [chatMessage('user', 'Hi')])).rejects.toThrow(/works in chat only/)
    expect(start).not.toHaveBeenCalled()
  })

  it('refuses to start without a vault to run in', async () => {
    const { start } = fakeCliBridge(bridgeEvents([initLine, resultLine()]))
    await expect(streamModel(cliModel, [chatMessage('user', 'Hi')]).next()).rejects.toThrow(/Open a vault/)
    expect(start).not.toHaveBeenCalled()
  })

  it('starts GitHub Copilot and OpenAI Codex on the same bridge, in the chat vault', async () => {
    for (const provider of ['copilot', 'codex'] as const) {
      const { start } = fakeCliBridge(bridgeEvents([initLine, textDeltaLine('Answer'), resultLine()]))
      for await (const _response of streamModel({ provider, model: provider }, [chatMessage('user', 'Hi')], undefined, undefined, {
        codingAgentVaultRoot: '/vaults/work',
      })) void _response
      const request = start.mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(Object.keys(request).sort()).toEqual(['prompt', 'provider', 'requestId', 'vaultRoot'])
      expect(request).toMatchObject({ provider, vaultRoot: '/vaults/work', prompt: 'Hi' })
    }
  })

  it('makes the AiResponse of a stream state for both the coding agents and the Python agent', () => {
    const state = { ...createCodingAgentStreamState(), content: 'done', inputTokens: 3, outputTokens: 5 }
    expect(codingAgentResponse(state, performance.now())).toMatchObject({ content: 'done', inputTokens: 3, outputTokens: 5 })
    expect(codingAgentResponse(state, performance.now())).not.toHaveProperty('cachedTokens')
    expect(codingAgentResponse({ ...state, cachedTokens: 2 }, performance.now())).toMatchObject({ cachedTokens: 2 })
  })
})
