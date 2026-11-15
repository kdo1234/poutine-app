/**
 * One loopback MCP server per coding-agent run. Claude Code, GitHub Copilot,
 * and OpenAI Codex all speak Streamable HTTP, so a single server exposes the
 * chat tools at `/mcp`, and each server the user added to "MCP servers for
 * Poutine runs" at `/mcp/<name>`, forwarded with the approval dialog at
 * tools/call unless that server is trusted (SEC-10), without a second MCP SDK. It binds 127.0.0.1, requires a bearer
 * token (never the URL or argv), and calls back into the renderer that owns
 * the run. It does not read the vault itself. An added server's endpoint
 * also answers the CLI's GET stream, which carries
 * notifications/tools/list_changed when that server's list changes.
 */
import { randomBytes } from 'node:crypto'
import { secretsMatch } from './secretCompare'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import packageJson from '../package.json' with { type: 'json' }
import type { CodingAgentMcpTool } from '../src/domain/codingAgentToolCatalog'
import { checkJsonSchema } from '../src/domain/chatToolSchemaCheck'
import { pageMcpContentItems, pageToolResultText } from '../src/domain/chatToolResults'
import type { ForwardedMcpServer } from './addedMcpServers'
import { readRequestBody, RequestBodyTooLargeError } from './requestBody'
import { errorMessageOr } from '../src/domain/errors.ts'
import { bodyMaxBytes } from '../src/domain/limits.ts'
import type { Server } from 'node:net'

const MCP_TEXT_CAP = 100_000
const MCP_ERROR_CAP = 240
const PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-11-25'])
const DEFAULT_PROTOCOL = '2025-03-26'

export type CodingAgentMcpServer = {
  url: string
  token: string
  port: number
  close: () => Promise<void>
}

/** The address of an added server's endpoint on Poutine's MCP server: the CLI sees it under its own name. */
export function addedMcpServerUrl(poutineUrl: string, name: string): string {
  return `${poutineUrl}/${name}`
}

type JsonRpcId = string | number | null
type ToolCallResult = Record<string, unknown>
type ListedTool = { name: string; description?: string; inputSchema: unknown; outputSchema?: unknown; annotations?: unknown }

/** What one endpoint serves: Poutine's chat tools at `/mcp`, an added server at `/mcp/<name>`. */
type McpSurface = {
  serverName: string
  instructions: string
  /** The tools now. An added server's list changes when the server says so. */
  tools: () => readonly ListedTool[]
  /** Present when the list can change: the CLI's GET stream hears notifications/tools/list_changed. */
  onToolsChanged?: (listener: () => void) => () => void
  /** `signal` fires when the agent gives up on this call (it closed the request or sent notifications/cancelled). */
  call: (name: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<ToolCallResult>
}

/** The user's answer for one tool call of an added, untrusted server: true runs it. */
export type ForwardedToolApproval = (request: { server: string; tool: string; args: Record<string, unknown> }) => Promise<boolean>

export async function startCodingAgentMcpServer(options: {
  tools: readonly CodingAgentMcpTool[]
  callTool: (name: string, input: Record<string, unknown>, approvalId?: string) => Promise<string>
  /** Writes wait here. A null grant does not call the tool. Reads do not ask. */
  /** Writes wait here. `signal` fires when the agent gives up on the call: the wait ends with no grant. */
  approveWrite?: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string | null>
  /** The added servers of the run's list (electron/addedMcpServers.ts), each at its own endpoint. */
  added?: readonly ForwardedMcpServer[]
  /** Asked before every tool call of an added server that is not trusted. Absent refuses those calls. */
  approveTool?: ForwardedToolApproval
}): Promise<CodingAgentMcpServer> {
  const token = randomBytes(32).toString('base64url')
  const sessionId = randomBytes(16).toString('hex')
  const surfaces = new Map<string, McpSurface>([['/mcp', poutineSurface(options)]])
  for (const server of options.added ?? []) surfaces.set(`/mcp/${server.name}`, forwardedSurface(server, options.approveTool))
  // The calls in flight, by JSON-RPC id, so a notifications/cancelled for one ends its wait.
  const inflight = new Map<JsonRpcId, AbortController>()
  const server = createServer((req, res) => {
    void handle(req, res, { token, sessionId, surfaces, port: addressPort(server), inflight })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const port = addressPort(server)
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    port,
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    }),
  }
}

function addressPort(server: { address: () => ReturnType<Server['address']> }): number {
  const address = server.address()
  return address && typeof address === 'object' ? address.port : 0
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { token: string; sessionId: string; surfaces: ReadonlyMap<string, McpSurface>; port: number; inflight: Map<JsonRpcId, AbortController> },
) {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const surface = url.search ? undefined : ctx.surfaces.get(url.pathname)
    if (!surface) {
      sendText(res, 404, 'not found')
      return
    }
    if (!hostAllowed(req.headers.host, ctx.port) || !originAllowed(req.headers.origin)) {
      sendText(res, 403, 'forbidden')
      return
    }
    if (!bearerMatches(req.headers.authorization, ctx.token) && (req.method === 'DELETE' || req.method === 'POST' || req.method === 'GET')) {
      sendText(res, 401, 'unauthorized')
      return
    }
    if (req.method === 'DELETE') {
      sendEmpty(res, 204)
      return
    }
    const presentedSession = headerString(req.headers['mcp-session-id'])
    if (presentedSession && !secretsMatch(presentedSession, ctx.sessionId)) {
      sendText(res, 404, 'session not found')
      return
    }
    if (req.method === 'GET' && surface.onToolsChanged && headerString(req.headers.accept).includes('text/event-stream')) {
      notificationStream(req, res, surface.onToolsChanged)
      return
    }
    if (req.method !== 'POST') {
      sendText(res, 405, 'method not allowed')
      return
    }
    const body = await readRequestBody(req, bodyMaxBytes, 'payload too large')
    let message: unknown
    try {
      message = JSON.parse(body.toString('utf8'))
    } catch {
      sendJson(res, 400, rpcError(null, -32700, 'Parse error'))
      return
    }
    if (Array.isArray(message) || !message || typeof message !== 'object') {
      sendJson(res, 400, rpcError(null, -32600, 'Invalid request'))
      return
    }
    const record = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
    const hasId = Object.prototype.hasOwnProperty.call(record, 'id')
    const id: JsonRpcId = typeof record.id === 'string' || typeof record.id === 'number' ? record.id : null
    if (!hasId) {
      if (record.method === 'notifications/cancelled') cancelInflight(ctx.inflight, record.params)
      sendEmpty(res, 202)
      return
    }
    if (record.jsonrpc !== '2.0' || typeof record.method !== 'string') {
      sendJson(res, 400, rpcError(id, -32600, 'Invalid request'))
      return
    }
    // The agent gives up on a call by closing its request (its tool-call time limit) or by sending
    // notifications/cancelled; either ends a write's wait for approval, which closes the dialog.
    const giveUp = new AbortController()
    const closed = () => { if (!res.writableFinished) giveUp.abort() }
    res.on('close', closed)
    if (id !== null) ctx.inflight.set(id, giveUp)
    let result: Awaited<ReturnType<typeof dispatch>>
    try {
      result = await dispatch(record.method, record.params, surface, giveUp.signal)
    } finally {
      res.off('close', closed)
      if (id !== null && ctx.inflight.get(id) === giveUp) ctx.inflight.delete(id)
    }
    if (giveUp.signal.aborted && res.destroyed) return
    if ('error' in result) sendJson(res, 200, { jsonrpc: '2.0', id, error: result.error })
    else sendJson(res, 200, { jsonrpc: '2.0', id, result: result.result }, result.method === 'initialize' ? { 'mcp-session-id': ctx.sessionId } : undefined)
  } catch (error) {
    if (!res.headersSent) sendText(res, error instanceof RequestBodyTooLargeError ? error.statusCode : 400, error instanceof RequestBodyTooLargeError ? error.message : 'bad request')
  }
}

/** Ends the wait of the call a notifications/cancelled names (`params.requestId`). */
function cancelInflight(inflight: Map<JsonRpcId, AbortController>, params: unknown): void {
  const requestId = params && typeof params === 'object' ? (params as { requestId?: unknown }).requestId : undefined
  if (typeof requestId !== 'string' && typeof requestId !== 'number') return
  inflight.get(requestId)?.abort()
}

/** Reads run at once. Write names come from this server's tool list. */
/** The CLI's GET stream: one notifications/tools/list_changed each time an added server's list changes. */
function notificationStream(req: IncomingMessage, res: ServerResponse, onToolsChanged: NonNullable<McpSurface['onToolsChanged']>): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  res.flushHeaders()
  const stop = onToolsChanged(() => {
    res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\n`)
  })
  req.on('close', stop)
}

function serverInstructions(tools: readonly CodingAgentMcpTool[]): string {
  const writes = tools.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name)
  const history = tools.some((tool) => tool.name === 'query_browser_history')
    ? 'query_browser_history is included because the user allowed it.'
    : 'Browser history is omitted until the user allows it.'
  const writeLine = writes.length > 0 ? ` Writes (${writes.join(', ')}) wait for the approval dialog.` : ''
  return `Reads run immediately.${writeLine} ${history}`
}

/** Poutine's chat tools: a schema check, then the approval dialog for a write, then the renderer's handler. */
function poutineSurface({ tools, callTool, approveWrite }: {
  tools: readonly CodingAgentMcpTool[]
  callTool: (name: string, input: Record<string, unknown>, approvalId?: string) => Promise<string>
  approveWrite?: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string | null>
}): McpSurface {
  return {
    serverName: 'poutine',
    instructions: serverInstructions(tools),
    tools: () => tools,
    call: async (name, input, signal) => {
      const tool = tools.find((entry) => entry.name === name)
      const schemaError = tool ? checkJsonSchema(tool.inputSchema, input) : null
      if (schemaError) return toolError(schemaError)
      let approvalId: string | undefined
      if (tool?.annotations?.readOnlyHint === false) {
        // A run is not a write (SEC-10): its refusal says so.
        const notApproved = name === 'run_routine' ? 'The run was not approved.' : 'The write was not approved.'
        if (!approveWrite) return toolError(notApproved)
        try {
          const granted = await approveWrite(name, input, signal)
          if (!granted) return toolError(notApproved)
          approvalId = granted
        } catch (error) {
          return toolError(errorMessageOr(error, notApproved))
        }
      }
      try {
        return toolResult(pageToolResultText(await callTool(name, input, approvalId), MCP_TEXT_CAP))
      } catch (error) {
        return toolError(errorMessageOr(error, 'The tool failed.'))
      }
    },
  }
}

/**
 * An added server's tools, forwarded. A server not marked trusted asks the
 * user before every call, and a call that is not approved never reaches it.
 */
function forwardedSurface(server: ForwardedMcpServer, approveTool: ForwardedToolApproval | undefined): McpSurface {
  return {
    serverName: server.name,
    instructions: server.trusted ? 'Tools run at once.' : 'Every tool call waits for the approval dialog.',
    tools: server.tools,
    onToolsChanged: server.onToolsChanged,
    call: async (name, input) => {
      if (!server.trusted) {
        // best-effort: a tool approval that fails is not approval
        const approved = approveTool ? await approveTool({ server: server.name, tool: name, args: input }).catch(() => false) : false
        if (!approved) return toolError('The tool was not approved.')
      }
      try {
        return capForwardedResult(await server.callTool(name, input))
      } catch (error) {
        return toolError(errorMessageOr(error, 'The tool failed.'))
      }
    },
  }
}

async function dispatch(
  method: string,
  params: unknown,
  surface: McpSurface,
  signal: AbortSignal,
): Promise<{ method: string; result: unknown } | { error: { code: number; message: string } }> {
  if (method === 'initialize') {
    const requested = params && typeof params === 'object' && 'protocolVersion' in params ? (params as { protocolVersion?: unknown }).protocolVersion : undefined
    const protocolVersion = typeof requested === 'string' && PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL
    return {
      method,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: Boolean(surface.onToolsChanged) } },
        serverInfo: { name: surface.serverName, version: packageJson.version },
        instructions: surface.instructions,
      },
    }
  }
  if (method === 'ping') return { method, result: {} }
  if (method === 'tools/list') {
    return {
      method,
      result: {
        tools: surface.tools().map((tool) => ({
          name: tool.name,
          ...(tool.description === undefined ? {} : { description: tool.description }),
          inputSchema: tool.inputSchema,
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        })),
      },
    }
  }
  if (method === 'tools/call') {
    const name = params && typeof params === 'object' && 'name' in params ? (params as { name?: unknown }).name : undefined
    const args = params && typeof params === 'object' && 'arguments' in params ? (params as { arguments?: unknown }).arguments : undefined
    if (typeof name !== 'string' || !surface.tools().some((tool) => tool.name === name)) {
      return { method, result: toolError(`Unknown tool: ${typeof name === 'string' ? name : ''}`) }
    }
    const input = args !== null && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
    return { method, result: await surface.call(name, input, signal) }
  }
  return { error: { code: -32601, message: 'Method not found' } }
}

/** An added server's result as the CLI gets it: its text items capped, and nothing but content, structuredContent and isError. */
function capForwardedResult(result: Record<string, unknown>): ToolCallResult {
  const raw = Array.isArray(result.content) ? result.content : []
  const paged = pageMcpContentItems(raw, MCP_TEXT_CAP)
  const structured = result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent)
    ? { ...(result.structuredContent as Record<string, unknown>) }
    : {}
  if (paged.truncated) {
    structured.truncated = true
    structured.nextCursor = paged.nextCursor
  }
  return {
    content: paged.content,
    isError: result.isError === true,
    ...(Object.keys(structured).length > 0 ? { structuredContent: structured } : {}),
  }
}

function toolResult(text: string) {
  let structured: Record<string, unknown> | undefined
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) structured = parsed as Record<string, unknown>
  } catch {
    structured = undefined
  }
  return {
    content: [{ type: 'text', text }],
    isError: structured?.ok === false,
    ...(structured ? { structuredContent: structured } : {}),
  }
}

function toolError(text: string) {
  const message = text.replace(/\s+/gu, ' ').trim()
  const short = message.length <= MCP_ERROR_CAP ? message : `${message.slice(0, MCP_ERROR_CAP)}…`
  return { content: [{ type: 'text', text: short }], isError: true }
}

function hostAllowed(host: string | undefined, port: number): boolean {
  if (!host) return false
  const value = host.toLowerCase()
  return value === `127.0.0.1:${port}` || value === `localhost:${port}`
}

function originAllowed(origin: string | string[] | undefined): boolean {
  if (origin === undefined) return true
  const value = Array.isArray(origin) ? origin[0] : origin
  if (!value || value === 'null') return true
  return value.startsWith('http://127.0.0.1:') || value.startsWith('http://localhost:')
}

function bearerMatches(header: string | string[] | undefined, token: string): boolean {
  const value = headerString(header)
  if (!value) return false
  const match = /^Bearer ([A-Za-z0-9_-]+)$/u.exec(value)
  return match?.[1] !== undefined && secretsMatch(match[1], token)
}

function headerString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? ''
}

function rpcError(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...extra })
  res.end(payload)
}

function sendText(res: ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

function sendEmpty(res: ServerResponse, status: number) {
  res.writeHead(status)
  res.end()
}
