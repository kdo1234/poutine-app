/**
 * The MCP servers the user added to "MCP servers for Poutine runs", started by
 * Poutine itself for one coding-agent run (SEC-10). No CLI ever
 * starts them: Claude Code, GitHub Copilot and OpenAI Codex reach each one
 * through Poutine's own MCP server (electron/codingAgentMcp.ts), which shows
 * the approval dialog at tools/call unless the server is marked trusted.
 *
 * A command server runs with the run's environment (never the run's bearer
 * token) in the vault folder, in main's process tree: it is not inside the
 * Claude Code sandbox (docs/technical-guide.md, SEC-10 Known gaps). A URL
 * server is reached over Streamable HTTP with its saved headers or sign-in
 * (electron/runMcpServerCredentials.ts). A server that does not start, or
 * does not list its tools, refuses the run.
 *
 * Client side of the protocol: a command server is offered `roots` (the vault
 * folder it already runs in); an address server is offered nothing, so a
 * remote server never learns a local path. Sampling and elicitation are not
 * offered: sampling would spend the user's model on prompts nobody sees, and
 * Poutine has no form for an elicitation. Every other server request gets
 * -32601; ping is answered. `notifications/tools/list_changed` lists the
 * server's tools again, and Poutine's MCP server tells the CLI.
 */
import { StringDecoder } from 'node:string_decoder'
import { pathToFileURL } from 'node:url'
import type { AddedRunMcpServer, RunMcpServer } from '../src/domain/runMcpServers'
import { readSseEvents } from '../src/domain/streamReaders'
import { startUserCli } from './commandRunner'
import type { AddedServerHttpAuth } from './runMcpServerCredentials'
import { errorMessageOr } from '../src/domain/errors.ts'
import { isRecord } from '../src/domain/unknownText.ts'

const startTimeoutMs = 30_000
const callTimeoutMs = 600_000
const maxMessageBytes = 8 * 1024 * 1024
const maxToolPages = 20
const protocolVersion = '2025-03-26'
const toolNamePattern = /^[A-Za-z0-9_.-]{1,128}$/u

type ForwardedMcpTool = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  annotations?: Record<string, unknown>
}

/** One added server as Poutine's MCP server forwards it. */
export type ForwardedMcpServer = {
  name: string
  trusted: boolean
  /** The server's tools now: listed again after it sends notifications/tools/list_changed. */
  tools: () => readonly ForwardedMcpTool[]
  /** Called after the tool list changed; returns the unsubscribe. */
  onToolsChanged: (listener: () => void) => () => void
  /** The server's own tools/call result. Reached only after the approval (or for a trusted server). */
  callTool: (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
}

export type StartedAddedMcpServers = { servers: ForwardedMcpServer[]; close: () => void }

/** `fetch` is main's HTTP client: Chromium's stack in the app (electron/fetchOnlySession.ts), so a corporate proxy and CA apply. */
type RunContext = { cwd: string; env: Record<string, string>; signal: AbortSignal; fetch: (url: string, init: RequestInit) => Promise<Response> }

/** The run's credentials for one address server (saved headers, sign-in), or undefined. */
export type AddedServerAuthLookup = (server: Extract<AddedRunMcpServer, { kind: 'url' }>) => Promise<AddedServerHttpAuth | undefined>

type RpcMessage = { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown }

/** What a channel does with a message the server starts: a notification, or a request it answers. */
type ServerMessages = {
  notified: (method: string) => void
  answer: (method: string, params: unknown) => { result: unknown } | { error: { code: number; message: string } }
}

type Channel = {
  request: (method: string, params: unknown, timeoutMs: number) => Promise<unknown>
  notify: (method: string) => Promise<void>
  /** Starts receiving the messages a server sends outside a request (HTTP: the GET stream). */
  listen: () => void
  close: () => void
}

function rpcOutcome(message: RpcMessage): unknown {
  if (message.error !== undefined) {
    const text = isRecord(message.error) && typeof message.error.message === 'string' ? message.error.message : 'error'
    throw new Error(text.slice(0, 300))
  }
  return message.result
}

/**
 * Routes a message the server started. Returns the reply to send for a
 * request, or null for a notification (and for anything that is neither).
 */
function serverMessageReply(message: RpcMessage, handlers: ServerMessages): Record<string, unknown> | null {
  if (typeof message.method !== 'string') return null
  if (message.id === undefined) {
    handlers.notified(message.method)
    return null
  }
  return { id: message.id, ...handlers.answer(message.method, message.params) }
}

/** Pending requests of one channel, settled by id. */
function pendingRequests() {
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  let nextId = 1
  return {
    add(timeoutMs: number): { id: number; done: Promise<unknown> } {
      const id = nextId++
      const done = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new Error('it did not answer in time'))
        }, timeoutMs)
        waiting.set(id, { resolve, reject, timer })
      })
      return { id, done }
    },
    settle(message: RpcMessage): void {
      if (typeof message.id !== 'number') return
      const entry = waiting.get(message.id)
      if (!entry) return
      waiting.delete(message.id)
      clearTimeout(entry.timer)
      try {
        entry.resolve(rpcOutcome(message))
      } catch (error) {
        entry.reject(error instanceof Error ? error : new Error('error'))
      }
    },
    failAll(error: Error): void {
      for (const entry of waiting.values()) {
        clearTimeout(entry.timer)
        entry.reject(error)
      }
      waiting.clear()
    },
  }
}

/** Newline-delimited JSON-RPC over the stdio of a program Poutine starts. */
function stdioChannel(server: Extract<AddedRunMcpServer, { kind: 'command' }>, run: RunContext, handlers: ServerMessages): Channel {
  const stop = new AbortController()
  const child = startUserCli(server.command, server.args, { cwd: run.cwd, userCliEnv: run.env, signal: AbortSignal.any([run.signal, stop.signal]) })
  const pending = pendingRequests()
  const decoder = new StringDecoder('utf8')
  let buffer = ''
  const write = (message: Record<string, unknown>) => {
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }
  const onMessage = (line: string) => {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      // best-effort: a line that is not JSON is not a message
      return
    }
    if (!isRecord(message)) return
    if (typeof message.method === 'string') {
      const reply = serverMessageReply(message, handlers)
      if (reply) write(reply)
      return
    }
    pending.settle(message)
  }
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += decoder.write(chunk)
    let end = buffer.indexOf('\n')
    while (end >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (line) onMessage(line)
      end = buffer.indexOf('\n')
    }
    if (buffer.length > maxMessageBytes) {
      pending.failAll(new Error('it sent a message that is too large'))
      stop.abort()
    }
  })
  child.stderr.resume()
  child.stdin.on('error', () => undefined)
  child.on('error', (error) => pending.failAll(new Error(`it could not start (${error.message})`)))
  child.on('close', () => pending.failAll(new Error('it exited')))
  return {
    request: (method, params, timeoutMs) => {
      const { id, done } = pending.add(timeoutMs)
      write({ id, method, params })
      return done
    },
    notify: (method) => {
      write({ method })
      return Promise.resolve()
    },
    listen: () => undefined,
    close: () => stop.abort(),
  }
}

/**
 * Reads an SSE stream, handing each JSON-RPC message to `onMessage` until it
 * returns true (the answer that was waited for) or the stream ends.
 */
async function readSse(body: ReadableStream<Uint8Array>, onMessage: (message: RpcMessage) => boolean): Promise<boolean> {
  for await (const event of readSseEvents(body, { maxBufferedBytes: maxMessageBytes })) {
    if (event.type === 'error') throw new Error(event.message === 'The stream sent a chunk that is too large.' ? 'it sent a message that is too large' : 'it sent a message that is not JSON')
    if (event.type === 'done') return false
    if (event.type === 'json' && isRecord(event.value) && onMessage(event.value)) return true
  }
  return false
}

async function cappedJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.length > maxMessageBytes) throw new Error('it sent a message that is too large')
  return JSON.parse(text) as unknown
}

const signInHint = 'it needs a sign-in: sign in or save a header for it in Settings, MCP servers for Poutine runs'

/** The MCP handshake: `initialize`, then `notifications/initialized`. */
async function initializeOver(request: Channel['request'], notify: Channel['notify'], params: unknown): Promise<void> {
  await request('initialize', params, startTimeoutMs)
  await notify('notifications/initialized')
}

/**
 * Streamable HTTP, as the MCP specification defines it, with the server's
 * saved headers or sign-in. A session the server ends mid-run (404 to its
 * session id) is started again with `initializeParams`, once, and the request
 * sent again; requests that met the same end wait for that one new session.
 */
function httpChannel(server: Extract<AddedRunMcpServer, { kind: 'url' }>, run: RunContext, handlers: ServerMessages, auth: AddedServerHttpAuth | undefined, initializeParams: unknown): Channel {
  const stop = new AbortController()
  let session: string | undefined
  let nextId = 1
  let listening = false
  let restarting: Promise<void> | null = null
  const headers = (accept: string): Record<string, string> => ({
    ...auth?.headers(),
    accept,
    'mcp-protocol-version': protocolVersion,
    ...(session ? { 'mcp-session-id': session } : {}),
  })
  /** One HTTP exchange; a 401 refreshes an ended sign-in once, and a `restartable` request whose session ended starts a new one once, and sends again. */
  const send = async (init: () => RequestInit, timeoutMs: number | null, restartable: boolean): Promise<Response> => {
    let refreshed = false
    let restarted = false
    for (;;) {
      const sent = session
      const response = await run.fetch(server.url, {
        ...init(),
        redirect: 'error',
        signal: AbortSignal.any([run.signal, stop.signal, ...(timeoutMs === null ? [] : [AbortSignal.timeout(timeoutMs)])]),
      })
      session = response.headers.get('mcp-session-id') ?? session
      if (response.ok) return response
      // best-effort: cancelling a response body is cleanup
      await response.body?.cancel().catch(() => undefined)
      if (response.status === 401 && !refreshed && auth?.refresh) {
        refreshed = true
        if (await auth.refresh()) continue
      }
      if (response.status === 404 && sent && restartable && !restarted) {
        restarted = true
        await restart(sent)
        continue
      }
      throw new Error(response.status === 401 ? signInHint : `it answered HTTP ${response.status}`)
    }
  }
  const post = (body: Record<string, unknown>, timeoutMs: number, restartable: boolean) => send(() => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers('application/json, text/event-stream') },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  }), timeoutMs, restartable)
  /** A reply to a request the server sent inside a stream (it belongs to that session, so it never starts a new one). */
  const replyTo = (message: RpcMessage): void => {
    const reply = serverMessageReply(message, handlers)
    if (reply) void (async () => {
      try {
        const response = await post(reply, startTimeoutMs, false)
        return await response.body?.cancel()
      } catch {
        // best-effort: a reply to a server request is optional; a failed post leaves the server to ask again or time out
      }
    })()
  }
  const request = async (method: string, params: unknown, timeoutMs: number, restartable: boolean): Promise<unknown> => {
    const id = nextId++
    const response = await post({ id, method, params }, timeoutMs, restartable)
    const type = response.headers.get('content-type') ?? ''
    if (type.includes('text/event-stream') && response.body) {
      let answer: RpcMessage | undefined
      await readSse(response.body, (message) => {
        if (message.id === id && message.method === undefined) {
          answer = message
          return true
        }
        replyTo(message)
        return false
      })
      if (!answer) throw new Error('it closed the response without an answer')
      return rpcOutcome(answer)
    }
    const message = await cappedJson(response)
    if (!isRecord(message) || message.id !== id) throw new Error('it sent an answer Poutine cannot read')
    return rpcOutcome(message)
  }
  const notify = async (method: string, restartable: boolean): Promise<void> => {
    const response = await post({ method }, startTimeoutMs, restartable)
    // best-effort: cancelling a response body is cleanup
    await response.body?.cancel().catch(() => undefined)
  }
  /** The optional GET stream carries what the server sends between requests (list_changed). A server without one answers 405. */
  const openStream = () => {
    void (async () => {
      const response = await send(() => ({ method: 'GET', headers: headers('text/event-stream') }), null, false)
      if (!(response.headers.get('content-type') ?? '').includes('text/event-stream') || !response.body) {
        // best-effort: cancelling a response body is cleanup
        await response.body?.cancel().catch(() => undefined)
        return
      }
      await readSse(response.body, (message) => {
        replyTo(message)
        return false
      })
    // best-effort: a server event stream that fails leaves requests working without it
    })().catch(() => undefined)
  }
  const restart = (ended: string): Promise<void> => {
    if (restarting) return restarting
    if (session !== ended) return Promise.resolve()
    session = undefined
    restarting = (async () => {
      try {
        await initializeOver((method, params, timeoutMs) => request(method, params, timeoutMs, false), (method) => notify(method, false), initializeParams)
        if (listening) openStream()
      } finally {
        restarting = null
      }
    })()
    return restarting
  }
  return {
    request: (method, params, timeoutMs) => request(method, params, timeoutMs, true),
    notify: (method) => notify(method, true),
    listen: () => {
      listening = true
      openStream()
    },
    close: () => stop.abort(),
  }
}

function forwardedTool(value: unknown): ForwardedMcpTool | null {
  if (!isRecord(value) || typeof value.name !== 'string' || !toolNamePattern.test(value.name)) return null
  return {
    name: value.name,
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
    inputSchema: isRecord(value.inputSchema) ? value.inputSchema : { type: 'object' },
    ...(isRecord(value.outputSchema) ? { outputSchema: value.outputSchema } : {}),
    ...(isRecord(value.annotations) ? { annotations: value.annotations } : {}),
  }
}

async function listTools(channel: Channel): Promise<ForwardedMcpTool[]> {
  const tools: ForwardedMcpTool[] = []
  let cursor: string | undefined
  for (let page = 0; page < maxToolPages; page += 1) {
    const result = await channel.request('tools/list', cursor ? { cursor } : {}, startTimeoutMs)
    if (!isRecord(result) || !Array.isArray(result.tools)) throw new Error('it listed its tools in a form Poutine cannot read')
    for (const tool of result.tools.map(forwardedTool)) {
      if (tool && !tools.some((entry) => entry.name === tool.name)) tools.push(tool)
    }
    cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined
    if (!cursor) break
  }
  return tools
}

/** The client capabilities Poutine offers `server`, and its answers to the server's requests. */
function clientSide(server: AddedRunMcpServer, run: RunContext): { capabilities: Record<string, unknown>; answer: ServerMessages['answer'] } {
  const roots = server.kind === 'command' ? [{ uri: pathToFileURL(run.cwd).href, name: 'vault' }] : null
  return {
    capabilities: roots ? { roots: { listChanged: false } } : {},
    answer: (method) => {
      if (method === 'ping') return { result: {} }
      if (method === 'roots/list' && roots) return { result: { roots } }
      return { error: { code: -32601, message: 'Method not found' } }
    },
  }
}

/** The forwarded server's tool list, listed again (one listing at a time) after each list_changed. */
function liveTools(channel: Channel) {
  let tools: readonly ForwardedMcpTool[] = []
  let listing: Promise<void> | null = null
  let again = false
  const listeners = new Set<() => void>()
  const relist = async () => {
    do {
      again = false
      try {
        tools = await listTools(channel)
      } catch {
        // best-effort: the last list stays; the next list_changed tries again.
      }
    } while (again)
    listing = null
    for (const listener of listeners) listener()
  }
  return {
    async first(): Promise<void> {
      tools = await listTools(channel)
    },
    changed(): void {
      if (listing) {
        again = true
        return
      }
      listing = relist()
    },
    tools: () => tools,
    onToolsChanged: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

async function startOne(server: AddedRunMcpServer, run: RunContext, channels: Channel[], authFor: AddedServerAuthLookup | undefined): Promise<ForwardedMcpServer> {
  const client = clientSide(server, run)
  let onNotification: (method: string) => void = () => undefined
  const handlers: ServerMessages = { notified: (method) => onNotification(method), answer: client.answer }
  // A credential that may not go to the server's address refuses the run with its own reason.
  const auth = server.kind === 'url' ? await authFor?.(server) : undefined
  try {
    const initializeParams = { protocolVersion, capabilities: client.capabilities, clientInfo: { name: 'poutine', version: '1' } }
    const channel = server.kind === 'command' ? stdioChannel(server, run, handlers) : httpChannel(server, run, handlers, auth, initializeParams)
    channels.push(channel)
    await initializeOver(channel.request, channel.notify, initializeParams)
    const live = liveTools(channel)
    await live.first()
    onNotification = (method) => {
      if (method === 'notifications/tools/list_changed') live.changed()
    }
    channel.listen()
    return {
      name: server.name,
      trusted: server.trusted,
      tools: live.tools,
      onToolsChanged: live.onToolsChanged,
      callTool: async (tool, args) => {
        const result = await channel.request('tools/call', { name: tool, arguments: args }, callTimeoutMs)
        if (!isRecord(result)) throw new Error(`${server.name} answered ${tool} in a form Poutine cannot read.`)
        return result
      },
    }
  } catch (error) {
    const reason = errorMessageOr(error, 'it failed')
    throw new Error(`The MCP server ${server.name} did not start for this run (${reason}), so the run was refused.`, { cause: error })
  }
}

/** Starts every added server of the run's list. Any failure closes them all and refuses the run. */
export async function startAddedMcpServers(servers: readonly RunMcpServer[], run: RunContext, authFor?: AddedServerAuthLookup): Promise<StartedAddedMcpServers> {
  const channels: Channel[] = []
  const close = () => {
    for (const channel of channels) channel.close()
  }
  try {
    const added = servers.filter((server): server is AddedRunMcpServer => server.kind !== 'poutine')
    return { servers: await Promise.all(added.map((server) => startOne(server, run, channels, authFor))), close }
  } catch (error) {
    close()
    throw error
  }
}
