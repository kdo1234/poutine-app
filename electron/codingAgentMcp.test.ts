import { request as httpRequest } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import { codingAgentChatToolCatalog } from '../src/domain/codingAgentToolCatalog'
import { startCodingAgentMcpServer } from './codingAgentMcp'

const tools = [{ name: 'query_tasks', description: 'Search tasks.', inputSchema: { type: 'object', properties: {} } }]

async function server() {
  return startCodingAgentMcpServer({
    tools,
    callTool: async (name, input) => {
      if (name === 'query_tasks' && input.boom) throw new Error('lookup failed')
      return JSON.stringify({ name, input })
    },
  })
}

async function post(url: string, token: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

describe('coding agent MCP server', () => {
  it('requires the bearer token, refuses a token in the query string, and lists tools', async () => {
    const mcp = await server()
    try {
      const missing = await post(mcp.url, 'nope', { jsonrpc: '2.0', id: 1, method: 'ping' })
      expect(missing.status).toBe(401)
      const noHeader = await fetch(mcp.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'query_tasks', arguments: {} } }),
      })
      expect(noHeader.status).toBe(401)
      const queried = await fetch(`${mcp.url}?token=${mcp.token}`)
      expect(queried.status).toBe(404)
      const listed = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
      expect(listed.status).toBe(200)
      const body = await listed.json() as { result: { tools: Array<{ name: string }> } }
      expect(body.result.tools.map((tool) => tool.name)).toEqual(['query_tasks'])
    } finally {
      await mcp.close()
    }
  })

  it('echoes a supported protocol version and a session id, and rejects a mismatched session', async () => {
    const mcp = await server()
    try {
      const init = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' },
      })
      expect(init.headers.get('mcp-session-id')).toMatch(/^[0-9a-f]{32}$/)
      const body = await init.json() as { result: { protocolVersion: string; serverInfo: { name: string; version: string }; instructions: string } }
      expect(body.result.protocolVersion).toBe('2025-11-25')
      expect(body.result.serverInfo.name).toBe('poutine')
      expect(body.result.serverInfo.version).toBe(packageJson.version)
      expect(body.result.instructions).toContain('Reads run immediately')
      expect(body.result.instructions).not.toContain('Read-only Poutine')
      expect(body.result.instructions).not.toContain('approval dialog')
      const mismatch = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 2, method: 'ping' }, { 'mcp-session-id': 'deadbeef' })
      expect(mismatch.status).toBe(404)
    } finally {
      await mcp.close()
    }
  })

  it('names each write tool that waits for the approval dialog', async () => {
    const catalog = codingAgentChatToolCatalog()
    const mcp = await startCodingAgentMcpServer({ tools: catalog, callTool: async () => '{}' })
    try {
      const init = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      const body = await init.json() as { result: { instructions: string } }
      const writes = catalog.filter((tool) => tool.annotations?.readOnlyHint === false)
      expect(writes.length).toBeGreaterThan(0)
      expect(body.result.instructions).toContain('Reads run immediately')
      expect(body.result.instructions).toContain('approval dialog')
      expect(body.result.instructions).not.toContain('Read-only Poutine')
      expect(body.result.instructions).not.toContain('query_browser_history')
      for (const tool of writes) expect(body.result.instructions).toContain(tool.name)
      const allowed = codingAgentChatToolCatalog({ includeBrowserHistory: true })
      const withHistory = await startCodingAgentMcpServer({ tools: allowed, callTool: async () => '{}' })
      try {
        const second = await post(withHistory.url, withHistory.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
        const secondBody = await second.json() as { result: { instructions: string } }
        expect(secondBody.result.instructions).toContain('query_browser_history')
        expect(secondBody.result.instructions).toContain('user allowed it')
      } finally {
        await withHistory.close()
      }
    } finally {
      await mcp.close()
    }
  })

  it('pages a long tool result and keeps a tool error short', async () => {
    const items = Array.from({ length: 2000 }, (_, index) => ({ id: `note_${index}`, title: 'x'.repeat(80) }))
    const mcp = await startCodingAgentMcpServer({
      tools,
      callTool: async (_name, input) => {
        if (input.boom) throw new Error('e'.repeat(5000))
        return JSON.stringify({ ok: true, items, offset: 0 })
      },
    })
    try {
      const paged = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query_tasks', arguments: {} } })
      const pagedBody = await paged.json() as { result: { content: Array<{ text: string }>; structuredContent?: { truncated?: boolean; nextCursor?: number; items?: unknown[] } } }
      expect(pagedBody.result.structuredContent?.truncated).toBe(true)
      expect(pagedBody.result.structuredContent?.nextCursor).toEqual(expect.any(Number))
      expect(pagedBody.result.content[0]?.text).not.toContain('[truncated]')
      const parsed = JSON.parse(pagedBody.result.content[0]?.text ?? '') as { items: unknown[]; truncated: boolean }
      expect(parsed.truncated).toBe(true)
      expect(parsed.items.length).toBeLessThan(items.length)
      const failed = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'query_tasks', arguments: { boom: true } } })
      const failedBody = await failed.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(failedBody.result.isError).toBe(true)
      expect(failedBody.result.content[0]?.text.length).toBeLessThan(300)
      expect(failedBody.result.content[0]?.text.endsWith('…')).toBe(true)
    } finally {
      await mcp.close()
    }
  })

  it('returns a tool error as a successful result the model can read', async () => {
    const mcp = await server()
    try {
      const unknown = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'Bash', arguments: {} },
      })
      const unknownBody = await unknown.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(unknownBody.result.isError).toBe(true)
      expect(unknownBody.result.content[0]?.text).toContain('Unknown tool')
      const removed = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_note_body', arguments: { id: 'note_1' } },
      })
      const removedBody = await removed.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(removedBody.result.isError).toBe(true)
      expect(removedBody.result.content[0]?.text).toBe('Unknown tool: read_note_body')
      const failed = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'query_tasks', arguments: { boom: true } },
      })
      const failedBody = await failed.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(failedBody.result.isError).toBe(true)
      expect(failedBody.result.content[0]?.text).toBe('lookup failed')
    } finally {
      await mcp.close()
    }
  })

  it('refuses a foreign host and answers a notification without a body', async () => {
    const mcp = await server()
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1',
          port: mcp.port,
          path: '/mcp',
          method: 'POST',
          headers: { host: 'evil.example', authorization: `Bearer ${mcp.token}`, 'content-length': 2 },
        }, (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        })
        req.on('error', reject)
        req.end('{}')
      })
      expect(status).toBe(403)
      const note = await post(mcp.url, mcp.token, { jsonrpc: '2.0', method: 'notifications/initialized' })
      expect(note.status).toBe(202)
    } finally {
      await mcp.close()
    }
  })

  it('rejects a schema failure and a refused write without calling the tool', async () => {
    const callTool = vi.fn(async () => JSON.stringify({ ok: true }))
    const mcp = await startCodingAgentMcpServer({
      tools: [
        {
          name: 'query_tasks',
          description: 'Search tasks.',
          inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
        },
        {
          name: 'run_routine',
          description: 'Run a routine.',
          inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
          annotations: { title: 'Run a routine', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        },
        {
          name: 'create_object',
          description: 'Create an object.',
          inputSchema: { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'], additionalProperties: false },
          annotations: { title: 'Create an object', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
          outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
        },
      ],
      callTool,
      approveWrite: async () => null,
    })
    try {
      const bad = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query_tasks', arguments: { query: 1 } },
      })
      const badBody = await bad.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(badBody.result.isError).toBe(true)
      expect(badBody.result.content[0]?.text).toMatch(/query/)
      const denied = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_object', arguments: { kind: 'note' } },
      })
      const deniedBody = await denied.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(deniedBody.result.isError).toBe(true)
      expect(deniedBody.result.content[0]?.text).toBe('The write was not approved.')
      const deniedRun = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'run_routine', arguments: { id: 'routine_x' } },
      })
      const deniedRunBody = await deniedRun.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(deniedRunBody.result.content[0]?.text).toBe('The run was not approved.')
      expect(callTool).not.toHaveBeenCalled()
      const allowed = await startCodingAgentMcpServer({
        tools: [
          {
            name: 'create_object',
            description: 'Create an object.',
            inputSchema: { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'], additionalProperties: false },
            annotations: { title: 'Create an object', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
          },
        ],
        callTool,
        approveWrite: async () => 'apr_9',
      })
      try {
        await post(allowed.url, allowed.token, {
          jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'create_object', arguments: { kind: 'note' } },
        })
        expect(callTool).toHaveBeenCalledWith('create_object', { kind: 'note' }, 'apr_9')
      } finally {
        await allowed.close()
      }
      const listed = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
      const listedBody = await listed.json() as { result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean }; outputSchema?: { type?: string } }> } }
      const create = listedBody.result.tools.find((tool) => tool.name === 'create_object')
      expect(create?.annotations?.readOnlyHint).toBe(false)
      expect(create?.outputSchema?.type).toBe('object')
      const missing = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 4, method: 'resources/list' })
      const missingBody = await missing.json() as { error: { code: number } }
      expect(missingBody.error.code).toBe(-32601)
      const prompts = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 5, method: 'prompts/list' })
      const promptsBody = await prompts.json() as { error: { code: number } }
      expect(promptsBody.error.code).toBe(-32601)
    } finally {
      await mcp.close()
    }
  })

  it('returns isError when the tool result says ok false', async () => {
    const mcp = await startCodingAgentMcpServer({
      tools: [{ name: 'query_browser_history', description: 'History.', inputSchema: { type: 'object', properties: {} } }],
      callTool: async () => JSON.stringify({ ok: false, error: 'Browser history access requires consent in Settings.', items: [] }),
    })
    try {
      const response = await post(mcp.url, mcp.token, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query_browser_history', arguments: {} },
      })
      const body = await response.json() as { result: { isError: boolean; structuredContent?: { ok?: boolean } } }
      expect(body.result.isError).toBe(true)
      expect(body.result.structuredContent?.ok).toBe(false)
    } finally {
      await mcp.close()
    }
  })

  it('requires the bearer on DELETE', async () => {
    const mcp = await server()
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1',
          port: mcp.port,
          path: '/mcp',
          method: 'DELETE',
          headers: { host: `127.0.0.1:${mcp.port}` },
        }, (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        })
        req.on('error', reject)
        req.end()
      })
      expect(status).toBe(401)
      const allowed = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1',
          port: mcp.port,
          path: '/mcp',
          method: 'DELETE',
          headers: { host: `127.0.0.1:${mcp.port}`, authorization: `Bearer ${mcp.token}` },
        }, (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        })
        req.on('error', reject)
        req.end()
      })
      expect(allowed).toBe(204)
    } finally {
      await mcp.close()
    }
  })

  it('forwards an added server at its own endpoint: an untrusted call asks first and a denied one never reaches it; a trusted call does not ask (SEC-10)', async () => {
    const reached: string[] = []
    const asked: unknown[] = []
    let answer = false
    const added = (name: string, trusted: boolean) => ({
      name,
      trusted,
      tools: () => [{ name: 'read_file', inputSchema: { type: 'object' } }],
      onToolsChanged: () => () => undefined,
      callTool: async (tool: string, args: Record<string, unknown>) => {
        reached.push(`${name}.${tool}`)
        return { content: [{ type: 'text', text: JSON.stringify(args) }], extra: 'dropped' }
      },
    })
    const mcp = await startCodingAgentMcpServer({
      tools,
      callTool: async () => '{}',
      added: [added('files', false), added('docs', true)],
      approveTool: async (request) => { asked.push(request); return answer },
    })
    const call = (path: string, id: number) => post(`${mcp.url}/${path}`, mcp.token, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'read_file', arguments: { path: '/a' } } })
      .then(async (response) => (await response.json() as { result: { isError: boolean; content: Array<{ text: string }> } }).result)
    try {
      const listed = await post(`${mcp.url}/files`, mcp.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
      expect((await listed.json() as { result: { tools: Array<{ name: string }> } }).result.tools.map((tool) => tool.name)).toEqual(['read_file'])
      expect(await call('files', 2)).toEqual({ isError: true, content: [{ type: 'text', text: 'The tool was not approved.' }] })
      expect(asked).toEqual([{ server: 'files', tool: 'read_file', args: { path: '/a' } }])
      expect(reached).toEqual([])
      answer = true
      expect(await call('files', 3)).toEqual({ isError: false, content: [{ type: 'text', text: '{"path":"/a"}' }] })
      expect(reached).toEqual(['files.read_file'])
      expect(await call('docs', 4)).toMatchObject({ isError: false })
      expect(asked).toHaveLength(2)
      expect(reached).toEqual(['files.read_file', 'docs.read_file'])
      expect((await post(`${mcp.url}/other`, mcp.token, { jsonrpc: '2.0', id: 5, method: 'tools/list' })).status).toBe(404)
      expect((await post(`${mcp.url}/files`, 'nope', { jsonrpc: '2.0', id: 6, method: 'tools/list' })).status).toBe(401)
    } finally {
      await mcp.close()
    }
    const unasked = await startCodingAgentMcpServer({ tools, callTool: async () => '{}', added: [added('files', false)] })
    try {
      expect(await post(`${unasked.url}/files`, unasked.token, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'read_file', arguments: {} } })
        .then(async (response) => (await response.json() as { result: { isError: boolean } }).result.isError)).toBe(true)
      expect(reached).toHaveLength(2)
    } finally {
      await unasked.close()
    }
  })

  it('tells the CLI on its GET stream when the tools of an added server change, and serves the new list (S14e)', async () => {
    let list = [{ name: 'read_file', inputSchema: { type: 'object' } }]
    const listeners = new Set<() => void>()
    const mcp = await startCodingAgentMcpServer({
      tools,
      callTool: async () => '{}',
      added: [{
        name: 'files',
        trusted: true,
        tools: () => list,
        onToolsChanged: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        callTool: async () => ({ content: [] }),
      }],
    })
    try {
      const init = await post(`${mcp.url}/files`, mcp.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      expect((await init.json() as { result: { capabilities: unknown } }).result.capabilities).toEqual({ tools: { listChanged: true } })
      const chat = await post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} })
      expect((await chat.json() as { result: { capabilities: unknown } }).result.capabilities).toEqual({ tools: { listChanged: false } })
      const sse = { accept: 'text/event-stream' }
      expect((await fetch(`${mcp.url}/files`, { headers: { ...sse, authorization: 'Bearer nope' } })).status).toBe(401)
      expect((await fetch(mcp.url, { headers: { ...sse, authorization: `Bearer ${mcp.token}` } })).status).toBe(405)
      const opened = await fetch(`${mcp.url}/files`, { headers: { ...sse, authorization: `Bearer ${mcp.token}` } })
      expect(opened.headers.get('content-type')).toBe('text/event-stream')
      list = [...list, { name: 'grown', inputSchema: { type: 'object' } }]
      for (const listener of listeners) listener()
      const reader = opened.body!.getReader()
      const { value } = await reader.read()
      expect(new TextDecoder().decode(value)).toBe('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n')
      const listed = await post(`${mcp.url}/files`, mcp.token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
      expect((await listed.json() as { result: { tools: Array<{ name: string }> } }).result.tools.map((tool) => tool.name)).toEqual(['read_file', 'grown'])
    } finally {
      // Closing the server ends the stream. An aborted fetch stays in undici's queue and dials again.
      await mcp.close()
    }
  })
})

describe('a write whose call the agent gave up on', () => {
  const writeTool = {
    name: 'create_object',
    description: 'Create.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string' } } },
    annotations: { title: 'Create an object', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }

  async function waitingServer() {
    const signals: AbortSignal[] = []
    const callTool = vi.fn(async () => '{"ok":true}')
    const mcp = await startCodingAgentMcpServer({
      tools: [writeTool],
      callTool,
      // The dialog stays open until the call's signal says the agent gave up.
      approveWrite: (_name, _args, signal) => new Promise((resolve) => {
        signals.push(signal)
        signal.addEventListener('abort', () => resolve(null), { once: true })
      }),
    })
    return { mcp, signals, callTool }
  }

  it('ends the approval wait, with no write, when the agent closes the request', async () => {
    const { mcp, signals, callTool } = await waitingServer()
    try {
      const agent = new AbortController()
      const call = fetch(mcp.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'create_object', arguments: { kind: 'task' } } }),
        signal: agent.signal,
      }).catch(() => null)
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      expect(signals[0]?.aborted).toBe(false)
      agent.abort()
      await call
      await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true))
      expect(callTool).not.toHaveBeenCalled()
    } finally {
      await mcp.close()
    }
  })

  it('ends the approval wait when the agent sends notifications/cancelled for that call', async () => {
    const { mcp, signals, callTool } = await waitingServer()
    try {
      const call = post(mcp.url, mcp.token, { jsonrpc: '2.0', id: 'call-9', method: 'tools/call', params: { name: 'create_object', arguments: { kind: 'task' } } })
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      // A cancel for another id changes nothing.
      await post(mcp.url, mcp.token, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'other' } })
      expect(signals[0]?.aborted).toBe(false)
      await post(mcp.url, mcp.token, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'call-9' } })
      const body = await (await call).json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      expect(signals[0]?.aborted).toBe(true)
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0]?.text).toBe('The write was not approved.')
      expect(callTool).not.toHaveBeenCalled()
    } finally {
      await mcp.close()
    }
  })
})
