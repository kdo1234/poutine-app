import { afterEach, describe, expect, it, vi } from 'vitest'
import { runModelToolTurn } from './ai'
import {
  anthropicToolTurnBody,
  ollamaToolTurnBody,
  openAiToolTurnBody,
  parseAnthropicToolTurn,
  parseOllamaToolTurn,
  parseOpenAiToolTurn,
  type ToolTurnRequest,
} from './aiToolTurn'
import { at } from '../test/at';

const request: ToolTurnRequest = {
  messages: [
    { role: 'system', content: 'be terse' },
    { role: 'user', content: 'what is overdue?' },
    { role: 'assistant', content: 'Checking.', toolCalls: [{ id: 'c1', name: 'query_tasks', input: { query: 'overdue' } }, { id: 'c2', name: 'current_date', input: {} }] },
    { role: 'tool', toolCallId: 'c1', toolName: 'query_tasks', content: '{"items":[]}' },
    { role: 'tool', toolCallId: 'c2', toolName: 'current_date', content: '{"date":"2026-09-26"}' },
  ],
  tools: [{ name: 'query_tasks', description: 'Search tasks.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }],
}

describe('Anthropic tool turn', () => {
  it('keeps tool_use / tool_result pairing and batches results into one user turn', () => {
    const body = anthropicToolTurnBody('claude-x', request, 4096)
    expect(body.system).toBe('be terse')
    expect(body.tools).toEqual([{ name: 'query_tasks', description: 'Search tasks.', input_schema: at(request.tools, 0).inputSchema }])
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'what is overdue?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 'c1', name: 'query_tasks', input: { query: 'overdue' } },
          { type: 'tool_use', id: 'c2', name: 'current_date', input: {} },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: '{"items":[]}' },
          { type: 'tool_result', tool_use_id: 'c2', content: '{"date":"2026-09-26"}' },
        ],
      },
    ])
    expect(body.stream).toBe(false)
  })

  it('returns tool_use blocks as tool calls instead of running them', () => {
    expect(parseAnthropicToolTurn({
      content: [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 'tu1', name: 'search_vault', input: { query: 'budget' } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 4 },
    })).toEqual({
      text: 'Let me look.',
      toolCalls: [{ id: 'tu1', name: 'search_vault', input: { query: 'budget' } }],
      usage: { inputTokens: 10, outputTokens: 4 },
      stopReason: 'tool_use',
    })
  })
})

describe('OpenAI-compatible tool turn', () => {
  it('maps assistant tool calls and tool results to function-calling messages', () => {
    const body = openAiToolTurnBody('gpt-x', request)
    expect(body.messages).toEqual([
      { role: 'system', content: 'be terse' },
      { role: 'user', content: 'what is overdue?' },
      {
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'query_tasks', arguments: '{"query":"overdue"}' } },
          { id: 'c2', type: 'function', function: { name: 'current_date', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"items":[]}' },
      { role: 'tool', tool_call_id: 'c2', content: '{"date":"2026-09-26"}' },
    ])
    expect(body.tools).toEqual([{ type: 'function', function: { name: 'query_tasks', description: 'Search tasks.', parameters: at(request.tools, 0).inputSchema } }])
  })

  it('parses function calls (and tolerates malformed argument JSON)', () => {
    expect(parseOpenAiToolTurn({
      choices: [{
        message: {
          content: null,
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'read_object', arguments: '{"id":"task_a"}' } },
            { id: 'call_2', type: 'function', function: { name: 'read_object', arguments: '{not json' } },
          ],
        },
        finish_reason: 'tool_calls',
      }],
      usage: { prompt_tokens: 7, completion_tokens: 3 },
    })).toEqual({
      text: '',
      toolCalls: [{ id: 'call_1', name: 'read_object', input: { id: 'task_a' } }, { id: 'call_2', name: 'read_object', input: {} }],
      usage: { inputTokens: 7, outputTokens: 3 },
      stopReason: 'tool_calls',
    })
  })
})

describe('Ollama tool turn', () => {
  it('sends native tools and object arguments', () => {
    const body = ollamaToolTurnBody('qwen3', request)
    expect(body).toMatchObject({ model: 'qwen3', stream: false, tools: [{ type: 'function', function: { name: 'query_tasks' } }] })
    expect(body.messages[2]).toEqual({
      role: 'assistant',
      content: 'Checking.',
      tool_calls: [{ function: { name: 'query_tasks', arguments: { query: 'overdue' } } }, { function: { name: 'current_date', arguments: {} } }],
    })
    expect(body.messages[3]).toEqual({ role: 'tool', content: '{"items":[]}', tool_name: 'query_tasks' })
  })

  it('assigns ids to Ollama tool calls, which have none', () => {
    const parsed = parseOllamaToolTurn({
      message: { content: '', tool_calls: [{ function: { name: 'list_objects', arguments: { kind: 'task' } } }] },
      prompt_eval_count: 12,
      eval_count: 5,
      done_reason: 'stop',
    })
    expect(parsed.toolCalls).toEqual([{ id: 'ollama_call_1', name: 'list_objects', input: { kind: 'task' } }])
    expect(parsed.usage).toEqual({ inputTokens: 12, outputTokens: 5 })
  })
})

describe('tool turn images (attachments slice B, F4)', () => {
  const withImage: ToolTurnRequest = {
    messages: [{ role: 'user', content: 'what is this?', images: ['data:image/png;base64,AAAA'] }, { role: 'assistant', content: 'A chart.' }],
    tools: [],
  }

  it.each([
    ['OpenAI', () => openAiToolTurnBody('gpt', withImage).messages[0], { role: 'user', content: [{ type: 'text', text: 'what is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
    ['Ollama', () => ollamaToolTurnBody('llava', withImage).messages[0], { role: 'user', content: 'what is this?', images: ['AAAA'] }],
    ['Anthropic', () => anthropicToolTurnBody('claude', withImage, 100).messages[0], { role: 'user', content: [{ type: 'text', text: 'what is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }],
  ])('a %s tool turn carries a user message\'s image', (_name, body, expected) => {
    expect(body()).toEqual(expected)
  })
})

describe('runModelToolTurn transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubFetch(json: unknown) {
    const fetch = vi.fn(async () => new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('makes exactly one Anthropic request and hands the tool calls back', async () => {
    const fetch = stubFetch({ content: [{ type: 'tool_use', id: 'tu1', name: 'run_python', input: { code: 'print(1)' } }], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 2 } })
    const result = await runModelToolTurn({ provider: 'anthropic', model: 'claude-x' }, request, undefined, 'sk-test')
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/v1\/messages$/)
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'claude-x', stream: false, tools: [{ name: 'query_tasks' }] })
    expect(result.toolCalls).toEqual([{ id: 'tu1', name: 'run_python', input: { code: 'print(1)' } }])
  })

  it('uses Ollama native tools', async () => {
    const fetch = stubFetch({ message: { content: 'done', tool_calls: [] }, prompt_eval_count: 1, eval_count: 1 })
    const result = await runModelToolTurn({ provider: 'ollama', model: 'qwen3', baseUrl: 'http://127.0.0.1:11434' }, request)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:11434/api/chat')
    expect(JSON.parse(init.body as string).tools).toHaveLength(1)
    expect(result.text).toBe('done')
  })

  it('refuses providers that cannot serve a single tool turn', async () => {
    await expect(runModelToolTurn({ provider: 'claude-code', model: 'x' }, request)).rejects.toThrow(/cannot serve agent model calls/)
  })
})
