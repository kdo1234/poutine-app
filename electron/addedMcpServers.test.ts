import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultRunMcpServers, type RunMcpServer } from '../src/domain/runMcpServers'
import { abortedRequestFinished } from '../src/test/eventWaits'
import { startAddedMcpServers, type AddedServerAuthLookup, type StartedAddedMcpServers } from './addedMcpServers'

const fakeStdioMcpServer = join(__dirname, 'testFixtures', 'fake-stdio-mcp-server.cjs')

const cleanups: Array<() => void> = []
const serverCleanups: Array<() => void> = []
// The MCP clients stop first, and their aborted requests finish while the servers still listen.
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  await abortedRequestFinished()
  for (const cleanup of serverCleanups.splice(0)) cleanup()
})

async function start(servers: readonly RunMcpServer[], auth?: AddedServerAuthLookup): Promise<StartedAddedMcpServers> {
  const started = await startAddedMcpServers(servers, { cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, signal: new AbortController().signal, fetch }, auth)
  cleanups.push(started.close)
  return started
}

/**
 * A Streamable HTTP server answering tools/list as JSON and tools/call as an
 * SSE stream. With `token` it answers 401 to any other Authorization. Its GET
 * stream sends tools/list_changed after `grow`; `ask` sends a roots/list
 * request inside the call's stream and answers with the client's reply.
 * Each initialize starts session-N; `endSession` makes it answer 404 to the
 * current one, as a server does whose session expired.
 */
async function httpMcpServer(token?: string): Promise<{ url: string; sessions: string[]; authorizations: string[]; replies: unknown[]; streams: unknown[]; endSession: () => void }> {
  const sessions: string[] = []
  const ended = new Set<string>()
  let session = 0
  const authorizations: string[] = []
  const replies: unknown[] = []
  const streams: Array<import('node:http').ServerResponse> = []
  let grown = false
  const server: Server = createServer((req, res) => {
    authorizations.push(String(req.headers.authorization ?? ''))
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
      return
    }
    if (ended.has(String(req.headers['mcp-session-id']))) {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.flushHeaders()
      streams.push(res)
      return
    }
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
    req.on('end', () => {
      sessions.push(String(req.headers['mcp-session-id'] ?? ''))
      const message = JSON.parse(body) as { id?: number | string; method?: string; result?: unknown; error?: unknown; params?: { name?: string; arguments?: { text?: string } } }
      if (message.method === undefined) replies.push(message.result ?? message.error)
      if (message.id === undefined || message.method === undefined) {
        res.writeHead(202).end()
        return
      }
      if (message.method === 'tools/call' && message.params?.name === 'grow') {
        grown = true
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [] } }))
        for (const stream of streams) stream.write('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n')
        return
      }
      if (message.method === 'tools/call' && message.params?.name === 'ask') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: {"jsonrpc":"2.0","id":"ask-1","method":"roots/list"}\n\n')
        const answer = () => {
          if (replies.length === 0) return void setTimeout(answer, 5)
          res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(replies[0]) }] } })}\n\n`)
        }
        answer()
        return
      }
      if (message.method === 'tools/call') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n')
        res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: `http: ${message.params?.arguments?.text}` }] } })}\n\n`)
        return
      }
      if (message.method === 'initialize') session += 1
      const result = message.method === 'initialize'
        ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'http', version: '1' } }
        : { tools: [{ name: 'lookup', inputSchema: { type: 'object' } }, ...(grown ? [{ name: 'grown', inputSchema: { type: 'object' } }] : [])] }
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': `session-${session}` })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  serverCleanups.push(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  return { url: `http://127.0.0.1:${port}/mcp`, sessions, authorizations, replies, streams, endSession: () => { ended.add(`session-${session}`) } }
}

/** Resolves once `server`'s tool list changed. */
function toolsChanged(server: { onToolsChanged: (listener: () => void) => () => void } | undefined): Promise<void> {
  return new Promise((resolve) => {
    const stop = server?.onToolsChanged(() => {
      stop?.()
      resolve()
    })
  })
}

function callText(result: Record<string, unknown> | undefined): string {
  const content = result?.content as Array<{ text?: string }> | undefined
  return content?.[0]?.text ?? ''
}

describe('added MCP servers Poutine starts for a run (SEC-10)', () => {
  it('starts a command server, lists every page of its tools, and forwards a call', async () => {
    const started = await start([...defaultRunMcpServers, { kind: 'command', name: 'files', command: process.execPath, args: [fakeStdioMcpServer], trusted: false }])
    const [files] = started.servers
    expect(started.servers).toHaveLength(1)
    expect(files).toMatchObject({ name: 'files', trusted: false })
    expect(files?.tools().map((tool) => tool.name)).toEqual(['echo', 'echo_twice'])
    await expect(files?.callTool('echo', { text: 'hi' })).resolves.toEqual({ content: [{ type: 'text', text: 'echo: hi #1' }] })
    started.close()
    await expect(files?.callTool('echo', { text: 'after' })).rejects.toThrow()
  })

  it('reaches a URL server over Streamable HTTP, JSON and SSE answers alike, in its session', async () => {
    const remote = await httpMcpServer()
    const started = await start([{ kind: 'url', name: 'docs', url: remote.url, trusted: true }])
    const [docs] = started.servers
    expect(docs?.tools().map((tool) => tool.name)).toEqual(['lookup'])
    await expect(docs?.callTool('lookup', { text: 'q' })).resolves.toEqual({ content: [{ type: 'text', text: 'http: q' }] })
    expect(remote.sessions.slice(1).every((session) => session === 'session-1')).toBe(true)
  })

  it('starts a new session when the server ends the run\'s session, sends the call again in it, and reopens the GET stream (S14f)', async () => {
    const remote = await httpMcpServer()
    const started = await start([{ kind: 'url', name: 'docs', url: remote.url, trusted: true }])
    const [docs] = started.servers
    await expect.poll(() => remote.streams.length).toBe(1)
    remote.endSession()
    const calls = await Promise.all([docs?.callTool('lookup', { text: 'a' }), docs?.callTool('lookup', { text: 'b' })])
    expect(calls.map(callText)).toEqual(['http: a', 'http: b'])
    expect(remote.sessions.filter((session) => session === '')).toEqual(['', ''])
    expect(remote.sessions.at(-1)).toBe('session-2')
    await expect.poll(() => remote.streams.length).toBe(2)
    remote.endSession()
    remote.endSession()
    expect(callText(await docs?.callTool('lookup', { text: 'c' }))).toBe('http: c')
  })

  it('offers a command server roots (the vault folder) and nothing else, and lists its tools again on list_changed', async () => {
    const started = await start([{ kind: 'command', name: 'files', command: process.execPath, args: [fakeStdioMcpServer], trusted: false }])
    const [files] = started.servers
    expect(JSON.parse(callText(await files?.callTool('client_capabilities', {})))).toEqual({ roots: { listChanged: false } })
    expect(JSON.parse(callText(await files?.callTool('ask', { method: 'roots/list' })))).toEqual({ roots: [{ uri: pathToFileURL(tmpdir()).href, name: 'vault' }] })
    expect(JSON.parse(callText(await files?.callTool('ask', { method: 'sampling/createMessage' })))).toEqual({ code: -32601, message: 'Method not found' })
    expect(JSON.parse(callText(await files?.callTool('ask', { method: 'ping' })))).toEqual({})
    const changed = toolsChanged(files)
    await files?.callTool('grow', {})
    await changed
    expect(files?.tools().map((tool) => tool.name)).toEqual(['echo', 'echo_twice', 'grown'])
  })

  it('sends an address server its saved headers, refreshes an ended sign-in once on 401, and asks for a sign-in otherwise', async () => {
    const remote = await httpMcpServer('fresh')
    let token = 'stale'
    const refresh = async () => {
      token = 'fresh'
      return true
    }
    const started = await start([{ kind: 'url', name: 'docs', url: remote.url, trusted: true }], async () => ({ headers: () => ({ authorization: `Bearer ${token}`, 'x-team': 'a' }), refresh }))
    expect(started.servers[0]?.tools().map((tool) => tool.name)).toEqual(['lookup'])
    expect(remote.authorizations.slice(0, 2)).toEqual(['Bearer stale', 'Bearer fresh'])
    const unsigned = await httpMcpServer('fresh')
    await expect(start([{ kind: 'url', name: 'docs', url: unsigned.url, trusted: true }]))
      .rejects.toThrow('The MCP server docs did not start for this run (it needs a sign-in: sign in or save a header for it in Settings, MCP servers for Poutine runs), so the run was refused.')
    await expect(start([{ kind: 'url', name: 'docs', url: unsigned.url, trusted: true }], async () => { throw new Error('may not go there') }))
      .rejects.toThrow('may not go there')
  })

  it('offers an address server no roots, answers its requests inside a stream, and hears list_changed on the GET stream', async () => {
    const remote = await httpMcpServer()
    const started = await start([{ kind: 'url', name: 'docs', url: remote.url, trusted: true }])
    const [docs] = started.servers
    expect(JSON.parse(callText(await docs?.callTool('ask', {})))).toEqual({ code: -32601, message: 'Method not found' })
    const changed = toolsChanged(docs)
    await docs?.callTool('grow', {})
    await changed
    expect(docs?.tools().map((tool) => tool.name)).toEqual(['lookup', 'grown'])
  })

  it('refuses the run when an added server does not start', async () => {
    await expect(start([{ kind: 'command', name: 'gone', command: '/nonexistent/mcp-server', args: [], trusted: true }]))
      .rejects.toThrow(/^The MCP server gone did not start for this run \(.+\), so the run was refused\.$/u)
  })
})
