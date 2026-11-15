import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  runModel,
  streamModel,
  type AnthropicToolDefinition,
} from './ai'
import { anthropicConversation, anthropicRequestBody } from './anthropicChatProvider'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { at } from '../test/at';
import { scalarText } from '../domain/scalarText'

const anthropicModel: ModelConfig = { provider: 'anthropic', model: 'claude-sonnet-4-6' }

function chatMessage(role: ChatMessage['role'], content: string, attachments?: ChatMessage['attachments']): ChatMessage {
  return {
    id: `msg_${role}_${content.length}`,
    role,
    content,
    ...(attachments ? { attachments } : {}),
    createdAt: new Date().toISOString(),
  }
}

function mockFetchWithResponses(responses: Response[]) {
  let call = 0
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void input
    void init
    const response = responses[Math.min(call, responses.length - 1)]
    call += 1
    return response
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function sseResponse(events: Array<Record<string, unknown>>) {
  const text = events
    .map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function requestBodyOfCall(fetch: ReturnType<typeof vi.fn>, index: number) {
  return JSON.parse(scalarText((fetch.mock.calls[index]?.[1] as RequestInit | undefined)?.body))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('anthropicConversation', () => {
  it('extracts system messages and maps user/assistant turns to content blocks', () => {
    const conversation = anthropicConversation([
      chatMessage('system', 'Be terse.'),
      chatMessage('user', 'Hello'),
      chatMessage('assistant', 'Hi there'),
    ])
    expect(conversation.system).toBe('Be terse.')
    expect(conversation.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Hi there' }] },
    ])
  })

  it('maps image attachments on user turns to base64 image blocks', () => {
    const conversation = anthropicConversation([
      chatMessage('user', 'What is this?', [{
        sourceId: 'attachment_photo', fileName: 'photo.png',
        name: 'photo.png',
        type: 'image',
        contentType: 'image/png',
        image: 'data:image/png;base64,aGVsbG8=',
      }]),
    ])
    // The text block keeps the attachment placeholder (same behavior as the
    // OpenAI-compatible branch); the image itself rides in an image block.
    expect(at(conversation.messages, 0).content).toEqual([
      { type: 'text', text: 'What is this?\n\n[Attached image: photo.png (image/png)]' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    ])
  })

  it('includes text attachments in the text block', () => {
    const conversation = anthropicConversation([
      chatMessage('user', 'Summarize.', [{
        sourceId: 'attachment_notes', fileName: 'notes.md',
        name: 'notes.md',
        type: 'document',
        text: '<attachment name="notes.md">\n# Notes\n</attachment>',
      }]),
    ])
    expect(at(conversation.messages, 0).content).toEqual([
      { type: 'text', text: 'Summarize.\n\n<attachment name="notes.md">\n# Notes\n</attachment>' },
    ])
  })
})

describe('anthropicRequestBody', () => {
  it('maps tool definitions into Anthropic tool schema', () => {
    const tool: AnthropicToolDefinition = {
      name: 'query_tasks',
      description: 'Search tasks.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: () => '[]',
    }
    const body = anthropicRequestBody('claude-sonnet-4-6', anthropicConversation([chatMessage('user', 'hi')]), {
      stream: false,
      tools: [tool],
    })
    expect(body.model).toBe('claude-sonnet-4-6')
    expect(body.max_tokens).toBeGreaterThan(0)
    expect(body.stream).toBe(false)
    expect(body.tools).toEqual([{
      name: 'query_tasks',
      description: 'Search tasks.',
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    }])
  })

  it('omits system and tools when absent', () => {
    const body = anthropicRequestBody('claude-sonnet-4-6', anthropicConversation([chatMessage('user', 'hi')]), { stream: true })
    expect(body).not.toHaveProperty('system')
    expect(body).not.toHaveProperty('tools')
    expect(body.stream).toBe(true)
  })
})

describe('runModel anthropic', () => {
  it('sends x-api-key and anthropic-version headers to /v1/messages and maps the response', async () => {
    const fetch = mockFetchWithResponses([jsonResponse({
      content: [{ type: 'text', text: 'Bonjour' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 21, output_tokens: 7, cache_read_input_tokens: 5 },
    })])

    const response = await runModel(anthropicModel, [chatMessage('user', 'Say hi in French')], 'sk-ant-test')

    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.anthropic.com/v1/messages')
    const init = fetch.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('sk-ant-test')
    expect((init.headers as Record<string, string>)['anthropic-version']).toBe('2023-06-01')
    const body = requestBodyOfCall(fetch, 0)
    expect(body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Say hi in French' }] }])
    expect(response.content).toBe('Bonjour')
    expect(response.inputTokens).toBe(21)
    expect(response.outputTokens).toBe(7)
    expect(response.cachedTokens).toBe(5)
    expect(response.contextWindow?.finishReason).toBe('end_turn')
  })

  it('counts cache creation tokens with cache reads', async () => {
    mockFetchWithResponses([jsonResponse({
      content: [{ type: 'text', text: 'Cached' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 5, cache_creation_input_tokens: 9 },
    })])
    const response = await runModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test')
    expect(response.inputTokens).toBe(4)
    expect(response.outputTokens).toBe(2)
    expect(response.cachedTokens).toBe(14)
  })

  it('counts cache creation when the provider reports no cache read', async () => {
    mockFetchWithResponses([jsonResponse({
      content: [{ type: 'text', text: 'Wrote' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 4, output_tokens: 2, cache_creation_input_tokens: 9 },
    })])
    const response = await runModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test')
    expect(response.cachedTokens).toBe(9)
    expect(response.contextWindow?.reportedTruncation).toBe(false)
  })

  it('reports truncation when stop_reason is max_tokens', async () => {
    mockFetchWithResponses([jsonResponse({
      content: [{ type: 'text', text: 'Partial' }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 3, output_tokens: 2 },
    })])
    const response = await runModel(anthropicModel, [chatMessage('user', 'go')], 'sk-ant-test')
    expect(response.contextWindow?.reportedTruncation).toBe(true)
  })

  it('throws a clear error when no API key is set', async () => {
    mockFetchWithResponses([jsonResponse({})])
    await expect(runModel(anthropicModel, [chatMessage('user', 'hi')], undefined))
      .rejects.toThrow('Anthropic API key is not set')
  })

  it('uses a custom baseUrl when configured', async () => {
    const fetch = mockFetchWithResponses([jsonResponse({ content: [], usage: {} })])
    await runModel({ ...anthropicModel, baseUrl: 'https://proxy.example.com/' }, [chatMessage('user', 'hi')], 'k')
    expect(fetch.mock.calls[0]?.[0]).toBe('https://proxy.example.com/v1/messages')
  })

  it('runs the tool_use loop and sends tool_result back', async () => {
    const fetch = mockFetchWithResponses([
      jsonResponse({
        content: [
          { type: 'text', text: 'Let me look.' },
          { type: 'tool_use', id: 'toolu_1', name: 'query_tasks', input: { query: 'overdue' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 4 },
      }),
      jsonResponse({
        content: [{ type: 'text', text: 'You have 2 overdue tasks.' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 30, output_tokens: 8 },
      }),
    ])
    const run = vi.fn(() => '[{"id":"task_1"},{"id":"task_2"}]')
    const tool: AnthropicToolDefinition = {
      name: 'query_tasks',
      description: 'Search tasks.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run,
    }

    const response = await runModel(anthropicModel, [chatMessage('user', 'What is overdue?')], 'sk-ant-test', undefined, { anthropicTools: [tool] })

    expect(run).toHaveBeenCalledWith({ query: 'overdue' }, undefined)
    const secondBody = requestBodyOfCall(fetch, 1)
    expect(secondBody.messages.at(-2)).toEqual({
      role: 'assistant',
      content: [
        { type: 'text', text: 'Let me look.' },
        { type: 'tool_use', id: 'toolu_1', name: 'query_tasks', input: { query: 'overdue' } },
      ],
    })
    expect(secondBody.messages.at(-1)).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '[{"id":"task_1"},{"id":"task_2"}]' }],
    })
    expect(response.content).toContain('Let me look.')
    expect(response.content).toContain('You have 2 overdue tasks.')
    expect(response.inputTokens).toBe(40)
    expect(response.outputTokens).toBe(12)
  })

  it('passes the cancel signal to the tool and refuses calls past 16 in one round (AI11)', async () => {
    const calls = Array.from({ length: 17 }, (_, index) => ({ type: 'tool_use', id: `toolu_${index}`, name: 'query_tasks', input: {} }))
    const fetch = mockFetchWithResponses([
      jsonResponse({ content: calls, stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } }),
      jsonResponse({ content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }),
    ])
    const run = vi.fn(() => '[]')
    const tool: AnthropicToolDefinition = { name: 'query_tasks', description: 'Search tasks.', inputSchema: { type: 'object' }, run }
    const cancel = new AbortController()

    await runModel(anthropicModel, [chatMessage('user', 'go')], 'sk-ant-test', cancel.signal, { anthropicTools: [tool] })

    expect(run).toHaveBeenCalledTimes(16)
    expect(run).toHaveBeenLastCalledWith({}, cancel.signal)
    expect(requestBodyOfCall(fetch, 1).messages.at(-1)?.content).toContainEqual({ type: 'tool_result', tool_use_id: 'toolu_16', content: 'too many tool calls', is_error: true })
  })

  it('marks failing tool executions as is_error tool results', async () => {
    const fetch = mockFetchWithResponses([
      jsonResponse({
        content: [{ type: 'tool_use', id: 'toolu_9', name: 'query_tasks', input: {} }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      jsonResponse({ content: [{ type: 'text', text: 'Unable to search.' }], stop_reason: 'end_turn', usage: {} }),
    ])
    const tool: AnthropicToolDefinition = {
      name: 'query_tasks',
      description: 'Search tasks.',
      inputSchema: { type: 'object' },
      run: () => { throw new Error('index unavailable') },
    }
    await runModel(anthropicModel, [chatMessage('user', 'hi')], 'k', undefined, { anthropicTools: [tool] })
    const secondBody = requestBodyOfCall(fetch, 1)
    expect(secondBody.messages.at(-1).content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: 'toolu_9',
      content: 'index unavailable',
      is_error: true,
    })
  })

  it('puts a refused write in the transcript and leaves other tool payloads unmarked', async () => {
    const fetch = mockFetchWithResponses([
      jsonResponse({
        content: [
          { type: 'tool_use', id: 'toolu_plain', name: 'query_tasks', input: { kind: 'plain' } },
          { type: 'tool_use', id: 'toolu_ok', name: 'query_tasks', input: { kind: 'saved' } },
          { type: 'tool_use', id: 'toolu_blank', name: 'update_object', input: { kind: 'missing' } },
          { type: 'tool_use', id: 'toolu_no', name: 'update_object', input: { kind: 'denied' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 4, output_tokens: 2 },
      }),
      jsonResponse({ content: [{ type: 'text', text: 'Noted.' }], stop_reason: 'end_turn', usage: {} }),
    ])
    const run = (input: Record<string, unknown>) => {
      if (input.kind === 'plain') return 'plain list'
      if (input.kind === 'saved') return JSON.stringify({ ok: true, id: 'task_1' })
      if (input.kind === 'missing') return JSON.stringify({ ok: false })
      return JSON.stringify({ ok: false, error: 'The write was not approved.' })
    }
    const response = await runModel(anthropicModel, [chatMessage('user', 'update the task')], 'k', undefined, {
      anthropicTools: [
        { name: 'query_tasks', description: 'Search tasks.', inputSchema: { type: 'object' }, run },
        { name: 'update_object', description: 'Update one object.', inputSchema: { type: 'object' }, run },
      ],
    })
    const results = requestBodyOfCall(fetch, 1).messages.at(-1).content
    expect(results).toEqual([
      { type: 'tool_result', tool_use_id: 'toolu_plain', content: 'plain list' },
      { type: 'tool_result', tool_use_id: 'toolu_ok', content: '{"ok":true,"id":"task_1"}' },
      { type: 'tool_result', tool_use_id: 'toolu_blank', content: '{"ok":false}', is_error: true },
      { type: 'tool_result', tool_use_id: 'toolu_no', content: '{"ok":false,"error":"The write was not approved."}', is_error: true },
    ])
    expect(response.content).toBe('The write was not approved.\n\nNoted.')
  })

  it('keeps the eighth tool result and makes one last call with tools disabled', async () => {
    const responses = Array.from({ length: 8 }, (_, index) => jsonResponse({
      content: [{ type: 'tool_use', id: `toolu_${index}`, name: 'query_tasks', input: { query: 'inbox' } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 1, output_tokens: 1 },
    }))
    responses.push(jsonResponse({
      content: [{ type: 'text', text: 'Stopped.' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    }))
    const fetch = mockFetchWithResponses(responses)
    const tool: AnthropicToolDefinition = {
      name: 'query_tasks',
      description: 'Search tasks.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: () => '[]',
    }
    const response = await runModel(anthropicModel, [chatMessage('user', 'inbox')], 'sk-ant-test', undefined, { anthropicTools: [tool] })
    expect(fetch).toHaveBeenCalledTimes(9)
    const last = requestBodyOfCall(fetch, 8)
    expect(last.tools).toBeUndefined()
    const user = last.messages.at(-1)
    expect(user.content).toEqual(expect.arrayContaining([
      { type: 'tool_result', tool_use_id: 'toolu_7', content: '[]' },
      { type: 'text', text: 'The tool round limit was reached.' },
    ]))
    expect(response.content).toContain('Stopped.')
    expect(response.contextWindow?.finishReason).toBe('tool_round_limit')
  })

  it('runs an OpenAI tool call through the shared catalog and reports invoked tools', async () => {
    const fetch = mockFetchWithResponses([
      jsonResponse({
        choices: [{
          message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'query_tasks', arguments: '{"query":"inbox"}' } }] },
          finish_reason: 'tool_calls',
        }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
      jsonResponse({
        choices: [{ message: { content: 'Two tasks.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 2 },
      }),
    ])
    const run = vi.fn(() => '[]')
    const response = await runModel({ provider: 'openai', model: 'gpt-4.1' }, [chatMessage('user', 'inbox')], 'sk-test', undefined, {
      anthropicTools: [{
        name: 'query_tasks',
        description: 'Search tasks.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        run,
      }],
    })
    expect(run).toHaveBeenCalledWith({ query: 'inbox' }, undefined)
    expect(response.content).toBe('Two tasks.')
    expect(response.contextWindow?.finishReason).toBe('invoked_tools')
    const second = requestBodyOfCall(fetch, 1)
    expect(second.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: '[]' })
  })

  it('refuses catalog tool calls past 16 in one round and passes the cancel signal (AI11)', async () => {
    const toolCalls = Array.from({ length: 17 }, (_, index) => ({ id: `call_${index}`, type: 'function', function: { name: 'query_tasks', arguments: '{}' } }))
    const fetch = mockFetchWithResponses([
      jsonResponse({ choices: [{ message: { content: null, tool_calls: toolCalls }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 2, completion_tokens: 1 } }),
      jsonResponse({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
    ])
    const run = vi.fn(() => '[]')
    const cancel = new AbortController()
    await runModel({ provider: 'openai', model: 'gpt-4.1' }, [chatMessage('user', 'go')], 'sk-test', cancel.signal, {
      anthropicTools: [{ name: 'query_tasks', description: 'Search tasks.', inputSchema: { type: 'object' }, run }],
    })
    expect(run).toHaveBeenCalledTimes(16)
    expect(run).toHaveBeenLastCalledWith({}, cancel.signal)
    expect(requestBodyOfCall(fetch, 1).messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_16', content: 'too many tool calls' })
  })

  it('restores the Ollama workspace dump when the model calls no tool', async () => {
    const fetch = mockFetchWithResponses([
      jsonResponse({ message: { content: 'no tools' }, prompt_eval_count: 1, eval_count: 1, done_reason: 'stop' }),
      jsonResponse({ message: { content: 'from dump' }, prompt_eval_count: 1, eval_count: 1, done_reason: 'stop' }),
    ])
    const system = '<poutine_workspace_context>\n{"tasks":[]}\n</poutine_workspace_context>\nBe terse.'
    const response = await runModel(
      { provider: 'ollama', model: 'granite4:small', baseUrl: 'http://127.0.0.1:11434' },
      [chatMessage('system', system), chatMessage('user', 'hi')],
      undefined,
      undefined,
      { anthropicTools: [{ name: 'query_tasks', description: 'Search tasks.', inputSchema: { type: 'object', properties: {} }, run: () => '[]' }] },
    )
    const first = requestBodyOfCall(fetch, 0)
    expect(JSON.stringify(first.messages)).not.toContain('poutine_workspace_context')
    expect(first.tools?.length).toBeGreaterThan(0)
    const second = requestBodyOfCall(fetch, 1)
    expect(JSON.stringify(second.messages)).toContain('poutine_workspace_context')
    expect(second.tools).toBeUndefined()
    expect(response.content).toBe('from dump')
    expect(response.contextWindow?.finishReason).toBe('stop')
  })
})

describe('streamModel anthropic', () => {
  it('streams text deltas and returns final usage and stop reason', async () => {
    mockFetchWithResponses([sseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 12 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' world' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ])])

    const contents: string[] = []
    const generator = streamModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test')
    let result = await generator.next()
    while (!result.done) {
      contents.push(result.value.content)
      result = await generator.next()
    }
    const final = result.value

    expect(contents).toEqual(['Hello', 'Hello world'])
    expect(final.content).toBe('Hello world')
    expect(final.inputTokens).toBe(12)
    expect(final.outputTokens).toBe(5)
    expect(final.contextWindow?.finishReason).toBe('end_turn')
  })

  it('counts streamed cache creation and drops a thinking delta the request never asks for', async () => {
    const fetch = mockFetchWithResponses([sseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 3, cache_creation_input_tokens: 8 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hidden step' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Visible' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1, cache_read_input_tokens: 2 } },
      { type: 'message_stop' },
    ])])
    const generator = streamModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test')
    let result = await generator.next()
    const chunks: Array<{ content: string; reasoningSummary?: string }> = []
    while (!result.done) {
      chunks.push(result.value)
      result = await generator.next()
    }
    expect(chunks.map((chunk) => chunk.content)).toEqual(['Visible'])
    expect(result.value.content).toBe('Visible')
    expect(result.value.reasoningSummary).toBeUndefined()
    expect(result.value.cachedTokens).toBe(10)
    expect(requestBodyOfCall(fetch, 0)).not.toHaveProperty('thinking')
  })

  it('handles a streamed tool_use turn followed by a final text turn', async () => {
    const fetch = mockFetchWithResponses([
      sseResponse([
        { type: 'message_start', message: { usage: { input_tokens: 8 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_5', name: 'query_people' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query"' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: ':"anna"}' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 3 } },
        { type: 'message_stop' },
      ]),
      sseResponse([
        { type: 'message_start', message: { usage: { input_tokens: 20 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Anna is here.' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
        { type: 'message_stop' },
      ]),
    ])
    const run = vi.fn(() => '{"people":[{"id":"anna"}]}')
    const tool: AnthropicToolDefinition = {
      name: 'query_people',
      description: 'Search people.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run,
    }

    const generator = streamModel(anthropicModel, [chatMessage('user', 'who is anna?')], 'sk-ant-test', undefined, { anthropicTools: [tool] })
    let result = await generator.next()
    while (!result.done) result = await generator.next()
    const final = result.value

    expect(run).toHaveBeenCalledWith({ query: 'anna' }, undefined)
    const secondBody = requestBodyOfCall(fetch, 1)
    expect(secondBody.messages.at(-2).content[0]).toEqual({ type: 'tool_use', id: 'toolu_5', name: 'query_people', input: { query: 'anna' } })
    expect(secondBody.messages.at(-1).content[0]).toEqual({ type: 'tool_result', tool_use_id: 'toolu_5', content: '{"people":[{"id":"anna"}]}' })
    expect(final.content).toBe('Anna is here.')
    expect(final.inputTokens).toBe(28)
    expect(final.outputTokens).toBe(7)
    expect(final.contextWindow?.finishReason).toBe('end_turn')
  })

  it('keeps the eighth streamed tool result and disables tools for the last call', async () => {
    const toolUse = (index: number) => sseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${index}`, name: 'query_tasks' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"inbox"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ])
    const fetch = mockFetchWithResponses([
      ...Array.from({ length: 8 }, (_, index) => toolUse(index)),
      jsonResponse({
        content: [{ type: 'text', text: 'Stopped.' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    ])
    const tool: AnthropicToolDefinition = {
      name: 'query_tasks',
      description: 'Search tasks.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: () => '[]',
    }
    const generator = streamModel(anthropicModel, [chatMessage('user', 'inbox')], 'sk-ant-test', undefined, { anthropicTools: [tool] })
    let result = await generator.next()
    while (!result.done) result = await generator.next()
    expect(fetch).toHaveBeenCalledTimes(9)
    const last = requestBodyOfCall(fetch, 8)
    expect(last.tools).toBeUndefined()
    expect(last.stream).toBe(false)
    expect(last.messages.at(-1).content).toEqual(expect.arrayContaining([
      { type: 'tool_result', tool_use_id: 'toolu_7', content: '[]' },
      { type: 'text', text: 'The tool round limit was reached.' },
    ]))
    expect(result.value.content).toContain('Stopped.')
    expect(result.value.contextWindow?.finishReason).toBe('tool_round_limit')
  })

  it('surfaces stream error events as thrown errors', async () => {
    mockFetchWithResponses([sseResponse([
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    ])])
    const generator = streamModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test')
    await expect(generator.next()).rejects.toThrow('Overloaded')
  })
})

describe('desktop main-process provider relay', () => {
  type RelayEvent = { requestId: string; type: 'chunk'; chunk: Uint8Array } | { requestId: string; type: 'end' } | { requestId: string; type: 'error'; error: string; aborted?: boolean }

  function installRelay(bodies: string[], head: Record<string, unknown> = { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'text/event-stream' } }) {
    let listener: ((event: RelayEvent) => void) | null = null
    let call = 0
    const requests: Array<Record<string, unknown>> = []
    const api = {
      onProviderEvent: vi.fn((callback: (event: RelayEvent) => void) => {
        listener = callback
        return () => { listener = null }
      }),
      providerRequestStart: vi.fn(async (request: Record<string, unknown>) => {
        requests.push(request)
        const body = bodies[Math.min(call, bodies.length - 1)]
        call += 1
        if (!head.ok) return head
        const requestId = String(request.requestId)
        setTimeout(() => {
          const bytes = new TextEncoder().encode(body)
          listener?.({ requestId, type: 'chunk', chunk: bytes.slice(0, 5) })
          listener?.({ requestId, type: 'chunk', chunk: bytes.slice(5) })
          listener?.({ requestId, type: 'end' })
        }, 0)
        return head
      }),
      providerRequestAbort: vi.fn(async () => ({ ok: true })),
    }
    vi.stubGlobal('poutine', api)
    return { api, requests }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends Anthropic requests through main without any key in the renderer', async () => {
    const fetch = mockFetchWithResponses([jsonResponse({})])
    const { requests } = installRelay([JSON.stringify({ content: [{ type: 'text', text: 'Bonjour' }], stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 1 } })])

    const response = await runModel(anthropicModel, [chatMessage('user', 'hi')])

    expect(response.content).toBe('Bonjour')
    expect(fetch).not.toHaveBeenCalled()
    expect(requests[0]).toMatchObject({ provider: 'anthropic', url: 'https://api.anthropic.com/v1/messages', method: 'POST' })
    const headers = at(requests, 0).headers as Record<string, string>
    expect(headers['x-api-key']).toBeUndefined()
    expect(headers['anthropic-dangerous-direct-browser-access']).toBeUndefined()
    expect(headers['anthropic-version']).toBe('2023-06-01')
  })

  it('streams relayed SSE chunks', async () => {
    installRelay([[
      { type: 'message_start', message: { usage: { input_tokens: 4 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ].map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join('')])
    const generator = streamModel(anthropicModel, [chatMessage('user', 'hi')])
    let result = await generator.next()
    while (!result.done) result = await generator.next()
    expect(result.value.content).toBe('Hello')
  })

  it('surfaces the main-process missing-key error unchanged', async () => {
    installRelay([''], { ok: false, code: 'missing-key', error: 'Anthropic API key is not set. Add it in Settings under API Keys.' })
    await expect(runModel(anthropicModel, [chatMessage('user', 'hi')])).rejects.toThrow('Anthropic API key is not set')
  })

  it('routes OpenAI-compatible calls through main too', async () => {
    const fetch = mockFetchWithResponses([jsonResponse({})])
    const { requests } = installRelay([JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })])
    const response = await runModel({ provider: 'openai', model: 'gpt-4.1' }, [chatMessage('user', 'hi')])
    expect(response.content).toBe('ok')
    expect(fetch).not.toHaveBeenCalled()
    expect(requests[0]).toMatchObject({ provider: 'openai', url: 'https://api.openai.com/v1/chat/completions' })
    expect((at(requests, 0).headers as Record<string, string>).authorization).toBeUndefined()
  })
})

describe('Anthropic stream failures (J2, M1)', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function drain(generator: ReturnType<typeof streamModel>) {
    const seen: string[] = []
    try {
      for (;;) {
        const next = await generator.next()
        if (next.done) return { seen, error: undefined }
        seen.push(next.value.content)
      }
    } catch (error) {
      return { seen, error }
    }
  }

  it('a non-OK body shows the error message, not the raw JSON (J2)', async () => {
    mockFetchWithResponses([new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: must be positive' } }), { status: 400 })])
    const { error } = await drain(streamModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test'))
    expect(error).toMatchObject({ name: 'AiProviderError', code: 'request-failed', message: 'max_tokens: must be positive.' })
  })

  it('a chunk that is not JSON fails the stream and keeps the partial text', async () => {
    const text = [
      `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 3 } } })}\n\n`,
      `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text' } })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } })}\n\n`,
      'event: content_block_delta\ndata: {not json}\n\n',
    ].join('')
    mockFetchWithResponses([new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } })])
    const { seen, error } = await drain(streamModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test'))
    expect(seen).toEqual(['Half'])
    expect(error).toMatchObject({
      name: 'AiProviderError',
      code: 'stream-error',
      message: 'Anthropic stopped with an error: The stream sent a chunk that is not JSON.',
    })
  })

  it('an error event mid-stream throws with the partial text', async () => {
    mockFetchWithResponses([sseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 3 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } },
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    ])])
    const { seen, error } = await drain(streamModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test'))
    expect(seen).toEqual(['Half'])
    expect(error).toMatchObject({ name: 'AiProviderError', code: 'stream-error', message: 'Anthropic stopped with an error: Overloaded.' })
  })

  it('a stream cut off before its stop_reason is incomplete', async () => {
    mockFetchWithResponses([sseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 3 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Cut' } },
    ])])
    const { seen, error } = await drain(streamModel(anthropicModel, [chatMessage('user', 'hi')], 'sk-ant-test'))
    expect(error).toMatchObject({ name: 'AiProviderError', code: 'incomplete' })
    expect(seen).toEqual(['Cut'])
  })
})
