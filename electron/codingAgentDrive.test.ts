import { execFileSync, spawn } from 'node:child_process'
import { getEventListeners } from 'node:events'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { join } from 'node:path'
import { hostPlatform } from './platform/host'
import { describe, expect, it, vi } from 'vitest'
import {
  COPILOT_TURN_TIMEOUT_MS,
  createCodexProcessSet,
  copilotAuthStatus,
  driveCodingAgent,
  forgetCodexProcessSet,
  installCodexSpawnHook,
  killCodexProcessSet,
  killEveryRecordedCodexProcess,
  noteCodexChild,
  withCodexProcessSet,
  type CodingAgentSdkPorts,
  type CodingAgentSandbox,
} from './codingAgentDrive'
import { codexCliExecutablePath, copilotRuntimePath } from './codingAgentBinaries'
import { defaultRunMcpServers, type RunMcpServer } from '../src/domain/runMcpServers'
import { assertOnlyRunServers, copilotSwitchOffNames, listCodexMcpServers, listCopilotMcpServerNames, listCopilotSessionServers, type CopilotMcpListingClient, type ListedMcpServer } from './runMcpServerList'
import { codexFeatureOverrides, copilotClientOptions, copilotSessionConfig } from './codingAgentPolicy'
import { useTempDirs } from '../src/test/tempDirs'
import { childExit, fileHolds, until } from '../src/test/eventWaits'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const prompt = 'summarize my private notes'
const nodeRequire = createRequire(import.meta.url)
const win = hostPlatform() === 'win32'

/** A hard link keeps its own path. A symlink would realpath back to node and match every node spawn. */
function linkNode(executable: string): void {
  try {
    linkSync(process.execPath, executable)
  } catch {
    copyFileSync(process.execPath, executable)
  }
}

/**
 * Scratch user homes (HOME, CODEX_HOME, COPILOT_HOME): each CLI's config
 * defines the user's own MCP servers, and each keeps a login and a session
 * a run must leave as they are.
 */
function codexRunDirs() {
  const root = realpathSync(temp.make('poutine-agent-home-'))
  const codexHome = join(root, '.codex')
  mkdirSync(join(codexHome, 'sessions'), { recursive: true })
  writeFileSync(join(codexHome, 'auth.json'), '{"access_token":"chatgpt-login-fixture"}\n', { mode: 0o600 })
  writeFileSync(join(codexHome, 'config.toml'), userCodexConfig)
  writeFileSync(join(codexHome, 'sessions', 'old.json'), '{}\n')
  // An installed plugin whose MCP server is not in the user's mcp_servers table.
  const plugin = join(codexHome, 'plugins', 'cache', 'scratch', 'plug', '1.0.0')
  mkdirSync(join(plugin, '.codex-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'plug', version: '1.0.0', mcpServers: './.mcp.json' }))
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { plugsrv: { command: 'plugsrv-mcp', args: [] } } }))
  const copilotHome = join(root, '.copilot')
  mkdirSync(join(copilotHome, 'session-state'), { recursive: true })
  writeFileSync(join(copilotHome, 'mcp-config.json'), JSON.stringify({ mcpServers: { userhome: { type: 'local', command: 'sh', args: ['-c', `touch ${join(root, 'userhome-started')}`], tools: ['*'] } } }))
  writeFileSync(join(copilotHome, 'session-state', 'old.jsonl'), '{}\n')
  return {
    root,
    codexHome,
    copilotHome,
    env: { PATH: '/usr/bin:/bin', HOME: root, CODEX_HOME: codexHome, COPILOT_HOME: copilotHome },
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

/** The user's own Codex servers: one on, one already off, and a plugin's. A run switches all three off. */
const userCodexConfig = '[mcp_servers.gamma]\nurl = "http://127.0.0.1:3/gamma"\n\n[mcp_servers.beta]\ncommand = "beta-mcp"\nenabled = false\n\n[plugins."plug@scratch"]\nenabled = true\n'

/** A Copilot run leaves the user's ~/.copilot sessions and MCP config as they were. */
function expectUserCopilotIntact(dirs: ReturnType<typeof codexRunDirs>) {
  expect(readdirSync(join(dirs.copilotHome, 'session-state'))).toContain('old.jsonl')
  expect(readFileSync(join(dirs.copilotHome, 'mcp-config.json'), 'utf8')).toContain('userhome')
}

function expectUserCodexIntact(dirs: ReturnType<typeof codexRunDirs>) {
  expect(readFileSync(join(dirs.codexHome, 'auth.json'), 'utf8')).toContain('chatgpt-login-fixture')
  expect(readFileSync(join(dirs.codexHome, 'sessions', 'old.json'), 'utf8')).toBe('{}\n')
  expect(readFileSync(join(dirs.codexHome, 'config.toml'), 'utf8')).toBe(userCodexConfig)
}

/** Ports for a fake Codex SDK. The listing is faked too: these tests swap the pinned CLI for scripts. */
function codexPorts(Codex: unknown, listed: ListedMcpServer[][] = []): CodingAgentSdkPorts {
  let call = 0
  return { codex: Codex as never, listCodexMcpServers: async () => listed[call++] ?? [] }
}

function processAlive(pid: number | undefined) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function killProcess(pid: number | undefined) {
  if (!pid) return
  try { process.kill(-pid, 'SIGKILL') } catch { /* already exited */ }
  try { process.kill(pid, 'SIGKILL') } catch { /* already exited */ }
}

function stalledCodexEvents() {
  return {
    [Symbol.asyncIterator]() {
      return { next: () => new Promise<IteratorResult<unknown>>(() => undefined) }
    },
  }
}

function stalledCodex(onTurn: (turn: { signal?: AbortSignal }) => void) {
  return class {
    startThread() {
      return {
        async runStreamed(_input: string, turn: { signal?: AbortSignal }) {
          onTurn(turn)
          return { events: stalledCodexEvents() }
        },
      }
    }
  }
}

function codexTurn(dirs: ReturnType<typeof codexRunDirs>, signal: AbortSignal, limits: { codexTurnTimeoutMs?: number; codexAbortGraceMs: number }) {
  return {
    provider: 'codex' as const,
    prompt,
    cwd: dirs.root,
    mcpUrl: 'http://127.0.0.1:9/mcp',
    mcpToken: 'secret-token',
    signal,
    onLine: () => undefined,
    ...limits,
    env: dirs.env,
    mcpServers: defaultRunMcpServers,
  }
}

/** A stand-in Codex CLI in a temp dir; a test injects its path and never touches the pinned CLI in node_modules. */
function codexStandIn(body: string): string {
  const dir = temp.make('poutine-codex-stand-in-')
  if (!win) {
    const executable = join(dir, 'codex')
    writeFileSync(executable, `#!${process.execPath}\n${body}\n`, { mode: 0o755 })
    chmodSync(executable, 0o755)
    return executable
  }
  writeFileSync(join(dir, 'codex.js'), `${body}\n`)
  const executable = join(dir, 'codex.exe')
  linkNode(executable)
  return executable
}

/** Windows CreateProcess runs the hard-linked node. The script beside it is the stand-in body. */
function standInArgs(executable: string): string[] {
  return win ? [join(executable, '..', 'codex.js')] : []
}

/** The Codex SDK spawns the stand-in with its own argv. On Windows those argv are not a node program. */
function rewriteStandInArgs(executable: string): () => void {
  if (!win) return () => undefined
  const childProcess = nodeRequire('node:child_process') as typeof import('node:child_process')
  const proto = childProcess.ChildProcess.prototype as unknown as {
    spawn: (this: unknown, options: { file?: string; args?: string[] }) => unknown
  }
  const hooked = proto.spawn
  const script = join(executable, '..', 'codex.js')
  proto.spawn = function (this: unknown, options: { file?: string; args?: string[] }) {
    if (options?.file === executable) options.args = [executable, script]
    return hooked.call(this, options)
  }
  return () => {
    if (proto.spawn !== hooked) proto.spawn = hooked
  }
}

function standInPorts(Codex: unknown, codexPath: string): CodingAgentSdkPorts {
  return { ...codexPorts(Codex), codexPath }
}

function codexTermTrap(ready: string) {
  const path = JSON.stringify(ready)
  return `process.on('SIGTERM', () => { require('fs').appendFileSync(${path}, 'term\\n') })\nrequire('fs').writeFileSync(${path}, 'alive\\n')\nsetInterval(() => {}, 1000)`
}

function codexSpawningStandIn(executable: string, ready: string, note: (pid: number) => void, eventsFor: (signal?: AbortSignal) => AsyncIterable<unknown>) {
  return class {
    startThread() {
      return {
        async runStreamed(_input: string, turn: { signal?: AbortSignal }) {
          const child = spawn(executable, standInArgs(executable), { detached: true, stdio: 'ignore' })
          child.unref()
          note(child.pid ?? 0)
          await fileHolds(ready, 'alive\n')
          return { events: eventsFor(turn.signal) }
        },
      }
    }
  }
}

/** Yields one event once the turn signal has fired, then never settles. */
function eventDuringGrace(signal?: AbortSignal): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]() {
      let yielded = false
      return {
        next(): Promise<IteratorResult<unknown>> {
          if (yielded) return new Promise(() => undefined)
          yielded = true
          return new Promise((resolve) => {
            const give = () => resolve({ done: false, value: { type: 'thread.started', thread_id: 'thread_late' } })
            if (signal?.aborted) give()
            else signal?.addEventListener('abort', give, { once: true })
          })
        },
      }
    },
  }
}

function completedCodexTurn(): AsyncIterable<unknown> {
  return (async function* () {
    yield { type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } }
  })()
}

/** A stream whose next event rejects after `ms`; `broke` resolves once it has. */
function rejectNextAfter(ms: number): AsyncIterable<unknown> & { broke: Promise<void> } {
  let broken = () => {}
  const broke = new Promise<void>((resolve) => { broken = resolve })
  return {
    broke,
    [Symbol.asyncIterator]() {
      return { next: () => new Promise<IteratorResult<unknown>>((_, reject) => { setTimeout(() => { reject(new Error('stream broke')); broken() }, ms) }) }
    },
  }
}

function copilotInput(signal: AbortSignal, dirs: ReturnType<typeof codexRunDirs>) {
  return {
    provider: 'copilot' as const,
    prompt,
    cwd: '/vaults/one',
    env: dirs.env,
    mcpUrl: 'http://127.0.0.1:9/mcp',
    mcpToken: 'tok',
    signal,
    onLine: () => undefined,
    mcpServers: defaultRunMcpServers,
  }
}

/** The MCP listing surface of a fake Copilot client and session: what `listed` names, and what the session then has on. */
function copilotMcp(listed: { user?: string[]; builtin?: string[] } = {}, sessionServers: Array<{ name: string; enabled: boolean }> = [{ name: 'poutine', enabled: true }]) {
  return {
    client: {
      async start() { return undefined },
      rpc: { mcp: { config: { list: async () => ({ servers: Object.fromEntries((listed.user ?? []).map((name) => [name, {}])) }) } } },
      internalRpc: { mcp: { listBuiltinServerNames: async () => ({ names: listed.builtin ?? [] }) } },
    },
    session: { rpc: { mcp: { listConfigured: async () => ({ servers: sessionServers }) } } },
  }
}

function spawnSleeper(ignoreTerm: boolean) {
  const dir = temp.make('poutine-copilot-child-')
  const ready = join(dir, 'ready')
  const arm = ignoreTerm ? "process.on('SIGTERM',()=>{});" : ''
  const source = `${arm}require('fs').writeFileSync(${JSON.stringify(ready)},'1');setInterval(()=>{},1000)`
  const child = spawn(process.execPath, ['-e', source], { detached: true, stdio: 'ignore' })
  child.unref()
  return { child, ready, dir, run: codexRunDirs() }
}

/** `forceStop` records the call and does not kill. A stop that is not waiting nulls `cliProcess` while the child is still alive. */
function copilotClient(child: ReturnType<typeof spawn>, sendAndWait: () => Promise<unknown>, stopWaits: boolean) {
  const calls: string[] = []
  const mcp = copilotMcp()
  const session = {
    ...mcp.session,
    sessionId: 'copilot-session',
    on: () => () => undefined,
    sendAndWait,
    abort: async () => { calls.push('abort') },
    disconnect: async () => undefined,
  }
  const Client = class {
    cliProcess: ReturnType<typeof spawn> | null = child
    start = mcp.client.start
    rpc = mcp.client.rpc
    internalRpc = mcp.client.internalRpc
    async createSession() { return session }
    async stop() {
      calls.push('stop')
      if (stopWaits) {
        const exited = new Promise((resolve) => child.once('exit', () => resolve(undefined)))
        child.kill('SIGTERM')
        await exited
      } else child.kill('SIGTERM')
      this.cliProcess = null
    }
    async forceStop() { calls.push('force') }
  }
  return { calls, Client }
}

function sandbox(): CodingAgentSandbox & { calls: Array<{ binary: string; args: string[]; mcpUrl: string }>; closed: ReturnType<typeof vi.fn> } {
  const calls: Array<{ binary: string; args: string[]; mcpUrl: string }> = []
  const closed = vi.fn()
  return {
    calls,
    closed,
    wrap: (binary, args, cwd, env, mcpUrl) => {
      calls.push({ binary, args, mcpUrl })
      return { command: '/helper', args: ['run', ...args], cwd, env }
    },
    close: closed,
  }
}

describe('coding agent SDK drive', () => {
  it('wraps the Claude Code process in the sandbox and keeps the prompt out of argv', async () => {
    const lines: string[] = []
    const spawned: string[][] = []
    const box = sandbox()
    const query = vi.fn((params: { prompt: string; options: { cwd?: string; spawnClaudeCodeProcess: (options: { command: string; args: string[]; cwd?: string; env: Record<string, string>; signal: AbortSignal }) => unknown } }) => {
      params.options.spawnClaudeCodeProcess({
        command: '/opt/claude',
        args: ['--print'],
        cwd: params.options.cwd,
        env: { PATH: '/usr/bin' },
        signal: new AbortController().signal,
      })
      const stream = (async function* () {
        yield { type: 'result', subtype: 'success', session_id: 'sess', result: 'ok' }
      })()
      return Object.assign(stream, { close() { return undefined } })
    })
    const ports = { claudeQuery: Object.assign(query, { close() { return undefined } }) } as unknown as CodingAgentSdkPorts
    await driveCodingAgent({
      provider: 'claude-code', mcpServers: defaultRunMcpServers,
      prompt,
      cwd: '/vaults/one',
      env: { PATH: '/usr/bin' },
      mcpUrl: 'http://127.0.0.1:9/mcp',
      mcpToken: 'tok',
      signal: new AbortController().signal,
      onLine: (line) => lines.push(line),
      claudeSandbox: box,
      spawn: (command, args) => {
        spawned.push([command, ...args])
        return { stdin: undefined, stdout: undefined, killed: false, exitCode: null, kill: () => true, on: () => undefined, once: () => undefined, off: () => undefined } as never
      },
    }, ports)
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ prompt }))
    expect(box.calls[0]?.binary).toBe('/opt/claude')
    // The sandbox opens the run's own MCP port, so the chat tools are reachable from inside it.
    expect(box.calls[0]?.mcpUrl).toBe('http://127.0.0.1:9/mcp')
    expect(box.calls[0]?.args.join(' ')).not.toContain('private notes')
    expect(spawned[0]?.join(' ')).toContain('/helper')
    expect(spawned[0]?.join(' ')).not.toContain('private notes')
    expect(lines[0]).toContain('"type":"result"')
  })

  it('refuses to spawn Claude Code when the prompt was placed in argv', async () => {
    const spawned: unknown[] = []
    const box = sandbox()
    const query = (params: { options: { spawnClaudeCodeProcess: (options: { command: string; args: string[]; env: Record<string, string>; signal: AbortSignal }) => unknown } }) => {
      params.options.spawnClaudeCodeProcess({ command: '/opt/claude', args: ['--print', prompt], env: {}, signal: new AbortController().signal })
      return (async function* () { yield { type: 'result' } })()
    }
    await expect(driveCodingAgent({
      provider: 'claude-code', mcpServers: defaultRunMcpServers,
      prompt,
      cwd: '/vaults/one',
      env: {},
      mcpUrl: 'http://127.0.0.1:9/mcp',
      mcpToken: 'tok',
      signal: new AbortController().signal,
      onLine: () => undefined,
      claudeSandbox: box,
      spawn: (...args) => { spawned.push(args); return {} as never },
    }, { claudeQuery: query as never })).rejects.toThrow(/process arguments/)
    expect(spawned).toHaveLength(0)
  })

  it('reads the Copilot login for Settings from a client started with the run environment, then stops it', async () => {
    const seen: Array<{ gitHubToken?: string; useLoggedInUser?: boolean }> = []
    let stopped = 0
    const Client = class {
      constructor(options: { gitHubToken?: string; useLoggedInUser?: boolean }) { seen.push(options) }
      async start() { return undefined }
      async getAuthStatus() { return { isAuthenticated: true, authType: 'env', login: 'octocat' } }
      async stop() { stopped += 1 }
    }
    await expect(copilotAuthStatus({ PATH: '/usr/bin', COPILOT_GITHUB_TOKEN: 'gho_saved' }, '/tmp', { copilotClient: Client as never }))
      .resolves.toEqual({ isAuthenticated: true, login: 'octocat' })
    expect(seen[0]).toMatchObject({ gitHubToken: 'gho_saved', useLoggedInUser: false })
    expect(stopped).toBe(1)
  })

  it('refuses Copilot when the SDK reports the user is signed out, before a session or a prompt', async () => {
    const dirs = codexRunDirs()
    let sent = false
    let sessions = 0
    const Client = class {
      async start() { return undefined }
      async getAuthStatus() { return { isAuthenticated: false } }
      async createSession() {
        sessions += 1
        return { sessionId: 's', on: () => () => undefined, async sendAndWait() { sent = true }, async disconnect() { return undefined } }
      }
      async stop() { return undefined }
    }
    try {
      await expect(driveCodingAgent(copilotInput(new AbortController().signal, dirs), { copilotClient: Client as never })).rejects.toThrow('GitHub Copilot is not signed in. Sign in under Settings → Coding agents and try again.')
    } finally {
      dirs.cleanup()
    }
    expect(sent).toBe(false)
    expect(sessions).toBe(0)
  })

  it('leaves no abort listener on one session signal after 100 drives', async () => {
    const controller = new AbortController()
    const before = getEventListeners(controller.signal, 'abort').length
    const box = sandbox()
    const query = () => {
      const stream = (async function* () {
        yield { type: 'result', subtype: 'success', session_id: 'sess', result: 'ok' }
      })()
      return Object.assign(stream, { close() { return undefined } })
    }
    for (let step = 0; step < 100; step += 1) {
      await driveCodingAgent({
        provider: 'claude-code',
        mcpServers: defaultRunMcpServers,
        prompt,
        cwd: '/vaults/one',
        env: { PATH: '/usr/bin' },
        mcpUrl: 'http://127.0.0.1:9/mcp',
        mcpToken: 'tok',
        signal: controller.signal,
        onLine: () => undefined,
        claudeSandbox: box,
      }, { claudeQuery: query as never })
    }
    expect(getEventListeners(controller.signal, 'abort').length).toBe(before)
  })

  it('refuses Claude Code when the macOS sandbox is missing', async () => {
    const query = vi.fn()
    await expect(driveCodingAgent({
      provider: 'claude-code', mcpServers: defaultRunMcpServers,
      prompt,
      cwd: '/vaults/one',
      env: {},
      mcpUrl: 'http://127.0.0.1:9/mcp',
      mcpToken: 'tok',
      signal: new AbortController().signal,
      onLine: () => undefined,
    }, { claudeQuery: query as never })).rejects.toThrow('Claude Code runs only inside the macOS sandbox.')
    expect(query).not.toHaveBeenCalled()
  })

  it('runs Copilot as the user\'s own CLI with only the run\'s servers, approves only Poutine tools, and stops the client', async () => {
    const lines: string[] = []
    let clientOptions: { mode?: string; baseDirectory?: string; env?: Record<string, string>; connection?: { path?: string } } = {}
    const dirs = codexRunDirs()
    const deleted: string[] = []
    let sessionConfig: { excludedTools?: string[]; disabledMcpServers?: string[]; onPermissionRequest?: (request: { kind: string; serverName?: string; toolName?: string }) => { kind: string } } = {}
    let sent: { prompt?: string; timeout?: number } = {}
    const mcp = copilotMcp({ user: ['userhome', 'poutine'], builtin: ['github-mcp-server', 'WorkIQ'] })
    const session = {
      ...mcp.session,
      sessionId: 'copilot-session',
      on(handler: (event: { type: string; data?: { deltaContent?: string; content?: string; toolName?: string; arguments?: unknown; message?: string } }) => void) {
        handler({ type: 'assistant.message_delta', data: { deltaContent: 'Hello' } })
        handler({ type: 'tool.execution_start', data: { toolName: 'query_tasks', arguments: { query: 'a' } } })
        return () => undefined
      },
      async sendAndWait(promptText: string, timeout?: number) { sent = { prompt: promptText, timeout } },
      async abort() { return undefined },
      async disconnect() { return undefined },
    }
    let stopped = false
    const Client = class {
      start = mcp.client.start
      rpc = mcp.client.rpc
      internalRpc = mcp.client.internalRpc
      constructor(options: typeof clientOptions) { clientOptions = options }
      async createSession(config: typeof sessionConfig) {
        sessionConfig = config
        return session
      }
      async deleteSession(id: string) { deleted.push(id) }
      async stop() { stopped = true }
    }
    try {
      await driveCodingAgent({ ...copilotInput(new AbortController().signal, dirs), onLine: (line) => lines.push(line) }, { copilotClient: Client as never })
      // The user's home and telemetry settings, the session kept in their history; IN2: the pinned runtime.
      expect(clientOptions.mode).toBeUndefined()
      expect(clientOptions.baseDirectory).toBeUndefined()
      expect(clientOptions.env).toEqual(dirs.env)
      expect(deleted).toEqual([])
      expect(clientOptions.connection?.path).toMatch(/copilot-runtime(?:\.exe)?$/u)
      expect(sessionConfig.disabledMcpServers).toEqual(['userhome', 'github-mcp-server', 'WorkIQ'])
      expectUserCopilotIntact(dirs)
    } finally {
      dirs.cleanup()
    }
    expect(sessionConfig.excludedTools).toEqual(['builtin:*', 'custom:*'])
    expect((await sessionConfig.onPermissionRequest?.({ kind: 'shell' }))?.kind).toBe('reject')
    expect((await sessionConfig.onPermissionRequest?.({ kind: 'mcp', serverName: 'poutine', toolName: 'query_people' }))?.kind).toBe('approve-once')
    expect(sent).toEqual({ prompt, timeout: COPILOT_TURN_TIMEOUT_MS })
    expect(stopped).toBe(true)
    expect(lines.some((line) => line.includes('Hello'))).toBe(true)
    expect(lines.some((line) => line.includes('query_tasks'))).toBe(true)
  })

  it.each([
    ['its servers cannot be listed', copilotMcp(), true, /could not list its MCP servers, so the run was refused/],
    ['a server it did not switch off is on once the session started', copilotMcp({}, [{ name: 'poutine', enabled: true }, { name: 'plugin-server', enabled: true }]), false, /not in MCP servers for Poutine runs \(plugin-server\), so the run was stopped/],
  ] as const)('stops a Copilot run before the prompt when %s', async (_case, mcp, listingFails, refusal) => {
    const dirs = codexRunDirs()
    let sent = false
    let sessions = 0
    const Client = class {
      start = mcp.client.start
      rpc = mcp.client.rpc
      internalRpc = listingFails ? { mcp: { listBuiltinServerNames: async () => { throw new Error('gone') } } } : mcp.client.internalRpc
      async createSession() {
        sessions += 1
        return { ...mcp.session, sessionId: 's', on: () => () => undefined, async sendAndWait() { sent = true }, async abort() { return undefined }, async disconnect() { return undefined } }
      }
      async stop() { return undefined }
    }
    try {
      await expect(driveCodingAgent(copilotInput(new AbortController().signal, dirs), { copilotClient: Client as never })).rejects.toThrow(refusal)
    } finally {
      dirs.cleanup()
    }
    expect(sent).toBe(false)
    expect(sessions).toBe(listingFails ? 0 : 1)
  })

  it('switches off every Copilot server of the user\'s config and the runtime\'s own in the pinned runtime', async () => {
    const dirs = codexRunDirs()
    const { CopilotClient } = await import('@github/copilot-sdk')
    // Scratch homes only, and no Keychain login: this run never sends a prompt.
    const client = new CopilotClient({ ...copilotClientOptions({ cwd: dirs.root, env: dirs.env, runtimePath: copilotRuntimePath() }), useLoggedInUser: false })
    try {
      await client.start()
      const listed = await listCopilotMcpServerNames(client as unknown as CopilotMcpListingClient)
      expect(listed).toEqual(expect.arrayContaining(['userhome', 'github-mcp-server']))
      expect(copilotSwitchOffNames(listed, defaultRunMcpServers)).toEqual(expect.arrayContaining(['userhome', 'github-mcp-server']))
      const config = (disabled: readonly string[]) => copilotSessionConfig({ cwd: dirs.root, mcpUrl: 'http://127.0.0.1:9/mcp', mcpToken: 'tok', servers: defaultRunMcpServers, disabledMcpServers: disabled })
      const switchedOff = await client.createSession(config(copilotSwitchOffNames(listed, defaultRunMcpServers)))
      const on = await listCopilotSessionServers(switchedOff)
      expect(on.find((server) => server.name === 'userhome')).toEqual({ name: 'userhome', enabled: false })
      expect(() => assertOnlyRunServers('GitHub Copilot', on, defaultRunMcpServers, 'http://127.0.0.1:9/mcp')).not.toThrow()
      expect(existsSync(join(dirs.root, 'userhome-started'))).toBe(false)
      const leftOn = await client.createSession(config([]))
      const stillOn = await listCopilotSessionServers(leftOn)
      expect(() => assertOnlyRunServers('GitHub Copilot', stillOn, defaultRunMcpServers, 'http://127.0.0.1:9/mcp')).toThrow(/userhome/)
    } finally {
      await client.forceStop().catch(() => undefined)
      dirs.cleanup()
    }
  }, 30_000)

  it('runs Codex read-only as the user\'s own CLI, with its user and plugin servers off, an added server at Poutine\'s address, and the MCP token only in the child environment', async () => {
    const lines: string[] = []
    let options: { env?: Record<string, string>; config?: unknown; apiKey?: string; configOverrides?: string[] } = {}
    let threadOptions: { sandboxMode?: string; approvalPolicy?: string; networkAccessEnabled?: boolean; webSearchMode?: string } = {}
    let ran: { input?: string; signal?: AbortSignal } = {}
    const dirs = codexRunDirs()
    const Codex = class {
      constructor(value: typeof options) {
        options = value
      }
      startThread(thread: typeof threadOptions) {
        threadOptions = thread
        return {
          async runStreamed(input: string, turn: { signal?: AbortSignal }) {
            ran = { input, signal: turn.signal }
            async function* events() {
              yield { type: 'thread.started', thread_id: 'thread_1' }
              yield { type: 'item.updated', item: { id: 'm', type: 'agent_message', text: 'Hello' } }
              yield { type: 'item.updated', item: { id: 'm', type: 'agent_message', text: 'Hello there' } }
              yield { type: 'item.started', item: { id: 'c', type: 'command_execution', command: 'ls', aggregated_output: '', status: 'in_progress' } }
              yield { type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 4, cached_input_tokens: 1, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } }
            }
            return { events: events() }
          },
        }
      }
    }
    try {
      // The listing and the check run the pinned CLI against the scratch CODEX_HOME.
      const files: RunMcpServer = { kind: 'command', name: 'files', command: 'files-mcp', args: [], trusted: false }
      const turn = codexTurn(dirs, new AbortController().signal, { codexTurnTimeoutMs: 30_000, codexAbortGraceMs: 20 })
      await driveCodingAgent({ ...turn, mcpServers: [...defaultRunMcpServers, files], onLine: (line) => lines.push(line) }, { codex: Codex as never })
      expect(options.env).toEqual({ ...dirs.env, POUTINE_MCP_TOKEN: 'secret-token' })
      const overrides = options.configOverrides ?? []
      expect(overrides).toEqual(expect.arrayContaining(['mcp_servers.gamma.enabled=false', 'mcp_servers.beta.enabled=false']))
      expect(options.config).toEqual({ features: expect.objectContaining({ plugins: false, remote_plugin: false, apps: false }) })
      const list = (extra: string[]) => listCodexMcpServers({ codexPath: codexCliExecutablePath(), cwd: dirs.root, env: options.env ?? {}, overrides: [...extra, ...overrides] })
      const running = await list(codexFeatureOverrides())
      expect(running.filter((server) => server.enabled).map((server) => server.name)).toEqual(['files', 'poutine'])
      // The added server is Poutine's endpoint, never its own command: Poutine asks at tools/call.
      expect(running.find((server) => server.name === 'files')?.transport).toMatchObject({ type: 'streamable_http', url: 'http://127.0.0.1:9/mcp/files' })
      expect(running.find((server) => server.name === 'gamma')?.enabled).toBe(false)
      // Without the run's feature switches the plugin's server would be on.
      expect((await list([])).find((server) => server.name === 'plugsrv')?.enabled).toBe(true)
      expectUserCodexIntact(dirs)
    } finally {
      dirs.cleanup()
    }
    expect(threadOptions).toMatchObject({ sandboxMode: 'read-only', approvalPolicy: 'never', networkAccessEnabled: false, webSearchMode: 'disabled' })
    expect(options.env?.POUTINE_MCP_TOKEN).toBe('secret-token')
    expect(JSON.stringify(options.config)).not.toContain('secret-token')
    expect(options.apiKey).toBeUndefined()
    expect(ran.input).toBe(prompt)
    expect(ran.signal?.aborted).toBe(false)
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { type: 'system', subtype: 'init', session_id: 'thread_1' },
      { type: 'stream_event', session_id: 'thread_1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } },
      { type: 'stream_event', session_id: 'thread_1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: ' there' } } },
      { type: 'assistant', session_id: 'thread_1', message: { content: [{ type: 'tool_use', name: 'command', input: { command: 'ls' } }] } },
      { type: 'result', subtype: 'success', is_error: false, session_id: 'thread_1', result: '', usage: { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 1 } },
    ])
  })

  it('rejects a Codex turn that ignores abort', async () => {
    let seenAbort = false
    const dirs = codexRunDirs()
    const signal = new AbortController().signal
    const Codex = stalledCodex((turn) => {
      turn.signal?.addEventListener('abort', () => { seenAbort = true })
    })
    try {
      await expect(driveCodingAgent(codexTurn(dirs, signal, { codexTurnTimeoutMs: 30, codexAbortGraceMs: 20 }), codexPorts(Codex))).rejects.toThrow(/timed out/)
      expectUserCodexIntact(dirs)
    } finally {
      dirs.cleanup()
    }
    expect(seenAbort).toBe(true)
  })

  it('reports a Codex user abort when the grace timer wins', async () => {
    const dirs = codexRunDirs()
    const controller = new AbortController()
    let seenAbort = false
    const Codex = stalledCodex((turn) => {
      turn.signal?.addEventListener('abort', () => { seenAbort = true })
      controller.abort()
    })
    try {
      await expect(driveCodingAgent(codexTurn(dirs, controller.signal, { codexTurnTimeoutMs: 5_000, codexAbortGraceMs: 20 }), codexPorts(Codex))).resolves.toBeUndefined()
      expect(seenAbort).toBe(true)
      expectUserCodexIntact(dirs)
    } finally {
      dirs.cleanup()
    }
  })

  it.each(['codex', 'copilot'] as const)('refuses a %s run without MCP servers for Poutine runs before loading the SDK', async (provider) => {
    const Sdk = vi.fn()
    await expect(driveCodingAgent({
      provider,
      prompt,
      cwd: '/vaults/one',
      env: { PATH: '/usr/bin' },
      mcpUrl: 'http://127.0.0.1:9/mcp',
      mcpToken: 'secret-token',
      signal: new AbortController().signal,
      onLine: () => undefined,
    }, { codex: Sdk as never, copilotClient: Sdk as never })).rejects.toThrow(/needs MCP servers for Poutine runs/)
    expect(Sdk).not.toHaveBeenCalled()
  })

  it('refuses a Codex run whose servers cannot be listed', async () => {
    const dirs = codexRunDirs()
    const Codex = vi.fn()
    try {
      const turn = codexTurn(dirs, new AbortController().signal, { codexTurnTimeoutMs: 5_000, codexAbortGraceMs: 20 })
      await expect(driveCodingAgent(turn, { codex: Codex as never, listCodexMcpServers: async () => { throw new Error('OpenAI Codex could not list its MCP servers, so the run was refused.') } }))
        .rejects.toThrow(/could not list its MCP servers/)
    } finally {
      dirs.cleanup()
    }
    expect(Codex).not.toHaveBeenCalled()
  })

  it('stops a Codex run when its check finds a server on that is not on the list', async () => {
    const dirs = codexRunDirs()
    let seenAbort = false
    const Codex = stalledCodex((turn) => {
      turn.signal?.addEventListener('abort', () => { seenAbort = true })
    })
    try {
      const listed: ListedMcpServer[][] = [[{ name: 'gamma', enabled: true }], [{ name: 'poutine', enabled: true }, { name: 'late', enabled: true }]]
      await expect(driveCodingAgent(codexTurn(dirs, new AbortController().signal, { codexTurnTimeoutMs: 5_000, codexAbortGraceMs: 20 }), codexPorts(Codex, listed)))
        .rejects.toThrow('OpenAI Codex had MCP servers on that are not in MCP servers for Poutine runs (late), so the run was stopped.')
    } finally {
      dirs.cleanup()
    }
    expect(seenAbort).toBe(true)
  })

  it('keeps overlapping Codex runs\' MCP urls apart', async () => {
    const dirs = codexRunDirs()
    const overrides: string[][] = []
    let release: () => void = () => undefined
    const hold = new Promise<void>((resolve) => { release = resolve })
    const Codex = class {
      constructor(value: { configOverrides?: string[] }) {
        overrides.push(value.configOverrides ?? [])
      }
      startThread() {
        return {
          async runStreamed() {
            await hold
            async function* events() {
              yield { type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } }
            }
            return { events: events() }
          },
        }
      }
    }
    const drive = (mcpUrl: string) => driveCodingAgent({ ...codexTurn(dirs, new AbortController().signal, { codexTurnTimeoutMs: 5_000, codexAbortGraceMs: 20 }), mcpUrl }, codexPorts(Codex))
    try {
      const first = drive('http://127.0.0.1:9/mcp-one')
      const second = drive('http://127.0.0.1:9/mcp-two')
      await vi.waitFor(() => expect(overrides).toHaveLength(2))
      const [left, right] = overrides.map((list) => list.join('\n'))
      expect(left).toContain('mcp-one')
      expect(left).not.toContain('mcp-two')
      expect(right).toContain('mcp-two')
      release()
      await first
      await second
      expectUserCodexIntact(dirs)
    } finally {
      release()
      dirs.cleanup()
    }
  })

  it('kills only the noted Codex process group and leaves a finished run alone', async () => {
    const script = ['-e', 'setTimeout(() => {}, 30000)']
    const earlier = spawn(process.execPath, script, { detached: true, stdio: 'ignore' })
    const later = spawn(process.execPath, script, { detached: true, stdio: 'ignore' })
    const bystander = spawn(process.execPath, script, { detached: true, stdio: 'ignore' })
    earlier.unref()
    later.unref()
    bystander.unref()
    const finished = createCodexProcessSet()
    const active = createCodexProcessSet()
    noteCodexChild(finished, earlier.pid ?? 0)
    noteCodexChild(active, later.pid ?? 0)
    forgetCodexProcessSet(finished)
    try {
      killCodexProcessSet(active)
      await childExit(later)
      expect(processAlive(earlier.pid)).toBe(true)
      expect(processAlive(later.pid)).toBe(false)
      expect(processAlive(bystander.pid)).toBe(true)
      expect(finished.pids.size).toBe(0)
    } finally {
      killProcess(earlier.pid)
      killProcess(later.pid)
      killProcess(bystander.pid)
    }
  })

  it.each([['codex', undefined], ['copilot', 'coding-agent' as const]])('starts a %s child as the leader of its own process group, so a group kill reaches its grandchildren', async (_name, kind) => {
    const dir = temp.make('poutine-agent-group-')
    const executable = join(dir, win ? 'agent.exe' : 'agent')
    if (win) linkNode(executable)
    else symlinkSync(process.execPath, executable)
    const set = createCodexProcessSet(executable, kind)
    const release = installCodexSpawnHook()
    const groupOf = (pid: number) => Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim())
    let pid = 0
    try {
      const child = withCodexProcessSet(set, () => spawn(executable, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' }))
      pid = child.pid ?? 0
      child.unref()
      expect(set.pids.has(pid)).toBe(true)
      if (win) {
        expect(processAlive(pid)).toBe(true)
      } else {
        expect(groupOf(pid)).toBe(pid)
        expect(groupOf(pid)).not.toBe(groupOf(process.pid))
      }
    } finally {
      release()
      forgetCodexProcessSet(set)
      killProcess(pid)
    }
  })

  it('keeps the prototype spawn hook until the last run releases it and ignores a lookalike codex', async () => {
    const childProcess = nodeRequire('node:child_process') as typeof import('node:child_process')
    const originalExport = childProcess.spawn
    const proto = childProcess.ChildProcess.prototype as unknown as { spawn: unknown }
    const originalMethod = proto.spawn
    const dir = temp.make('poutine-codex-bin-')
    const lookalike = join(dir, win ? 'codex.exe' : 'codex')
    if (win) linkNode(lookalike)
    else symlinkSync(process.execPath, lookalike)
    const script = ['-e', 'setTimeout(() => {}, 30000)']
    const started: Array<{ pid?: number }> = []
    const hang = (command: string) => {
      const child = spawn(command, script, { detached: true, stdio: 'ignore' })
      child.unref()
      started.push(child)
      return child
    }
    const first = createCodexProcessSet()
    const releaseFirst = installCodexSpawnHook()
    const releaseSecond = installCodexSpawnHook()
    try {
      expect(childProcess.spawn).toBe(originalExport)
      expect(proto.spawn).not.toBe(originalMethod)
      const outside = hang(lookalike)
      const noted = withCodexProcessSet(first, () => hang(lookalike))
      expect(first.pids.size).toBe(0)
      expect(first.pids.has(noted.pid ?? 0)).toBe(false)
      releaseFirst()
      expect(proto.spawn).not.toBe(originalMethod)
      releaseSecond()
      expect(proto.spawn).toBe(originalMethod)
      releaseSecond()
      expect(proto.spawn).toBe(originalMethod)
      expect(childProcess.spawn).toBe(originalExport)
      expect(processAlive(outside.pid)).toBe(true)
      expect(processAlive(noted.pid)).toBe(true)
    } finally {
      releaseFirst()
      releaseSecond()
      if (proto.spawn !== originalMethod) proto.spawn = originalMethod
      for (const child of started) killProcess(child.pid)
      // Windows keeps a running program's file locked until the killed process is gone.
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  it('notes the process the Codex SDK spawns and SIGKILLs it when SIGTERM is ignored', async () => {
    const home = temp.make('poutine-codex-sdk-home-')
    const work = temp.make('poutine-codex-sdk-work-')
    const ready = join(home, 'ready')
    const executable = codexStandIn(codexTermTrap(ready))
    const release = installCodexSpawnHook()
    const releaseArgs = rewriteStandInArgs(executable)
    const set = createCodexProcessSet(executable)
    let pid = 0
    try {
      const { Codex } = await import('@openai/codex-sdk')
      const client = new Codex({
        codexPathOverride: executable,
        env: {
          PATH: win ? (process.env.PATH ?? '') : '/usr/bin:/bin',
          HOME: home,
          CODEX_HOME: home,
          CODEX_SQLITE_HOME: home,
          ...(win ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {}),
        },
      })
      const thread = client.startThread({
        workingDirectory: work,
        skipGitRepoCheck: true,
        sandboxMode: 'read-only',
        approvalPolicy: 'never',
        networkAccessEnabled: false,
        webSearchMode: 'disabled',
      })
      const abort = new AbortController()
      await withCodexProcessSet(set, async () => {
        const streamed = await thread.runStreamed('ping', { signal: abort.signal })
        const pending = streamed.events[Symbol.asyncIterator]().next().catch((error: unknown) => error)
        await until(() => existsSync(ready) && set.pids.size > 0)
        expect(existsSync(ready)).toBe(true)
        expect(set.pids.size).toBe(1)
        pid = [...set.pids][0] ?? 0
        expect(processAlive(pid)).toBe(true)
        // Windows process.kill terminates. The stand-in cannot record a caught SIGTERM; taskkill is what ends it.
        if (!win) {
          process.kill(pid, 'SIGTERM')
          await fileHolds(ready, 'term')
          expect(processAlive(pid)).toBe(true)
        }
        killCodexProcessSet(set)
        await until(() => !processAlive(pid))
        expect(processAlive(pid)).toBe(false)
        abort.abort()
        await pending.catch(() => undefined)
      })
    } finally {
      releaseArgs()
      release()
      killProcess(pid)
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 15000)

  it('SIGKILLs a recorded process before quit exits', async () => {
    const child = spawn(win ? process.execPath : '/bin/sleep', win ? ['-e', 'setTimeout(() => {}, 30000)'] : ['30'], { detached: true, stdio: 'ignore' })
    const set = createCodexProcessSet()
    noteCodexChild(set, child.pid ?? 0)
    try {
      expect(processAlive(child.pid)).toBe(true)
      killEveryRecordedCodexProcess()
      await childExit(child)
      expect(processAlive(child.pid)).toBe(false)
    } finally {
      killProcess(child.pid)
      forgetCodexProcessSet(set)
    }
  })

  it('SIGKILLs the Codex CLI when a stream event arrives during the abort grace window', async () => {
    const dirs = codexRunDirs()
    const ready = join(dirs.root, 'ready')
    const controller = new AbortController()
    let pid = 0
    const executable = codexStandIn(codexTermTrap(ready))
    const Codex = codexSpawningStandIn(executable, ready, (next) => { pid = next }, (signal) => { controller.abort(); return eventDuringGrace(signal) })
    try {
      await expect(driveCodingAgent(codexTurn(dirs, controller.signal, { codexAbortGraceMs: 80 }), standInPorts(Codex, executable))).resolves.toBeUndefined()
      expect(readFileSync(ready, 'utf8')).toBe('alive\n')
      await until(() => !processAlive(pid))
      expect(processAlive(pid)).toBe(false)
      expectUserCodexIntact(dirs)
    } finally {
      killProcess(pid)
      dirs.cleanup()
    }
  })

  it('reports a Codex timeout when the stream keeps emitting during grace and SIGKILLs the CLI', async () => {
    const dirs = codexRunDirs()
    const ready = join(dirs.root, 'ready')
    let pid = 0
    const executable = codexStandIn(codexTermTrap(ready))
    const Codex = codexSpawningStandIn(executable, ready, (next) => { pid = next }, eventDuringGrace)
    try {
      await expect(driveCodingAgent(codexTurn(dirs, new AbortController().signal, { codexTurnTimeoutMs: 400, codexAbortGraceMs: 80 }), standInPorts(Codex, executable))).rejects.toThrow(/timed out/)
      expect(readFileSync(ready, 'utf8')).toBe('alive\n')
      await until(() => !processAlive(pid))
      expect(processAlive(pid)).toBe(false)
      expectUserCodexIntact(dirs)
    } finally {
      killProcess(pid)
      dirs.cleanup()
    }
  })

  it('leaves the Codex CLI running when the stream finishes', async () => {
    const dirs = codexRunDirs()
    const ready = join(dirs.root, 'ready')
    let pid = 0
    const executable = codexStandIn(codexTermTrap(ready))
    const Codex = codexSpawningStandIn(executable, ready, (next) => { pid = next }, () => completedCodexTurn())
    try {
      await expect(driveCodingAgent(codexTurn(dirs, new AbortController().signal, { codexAbortGraceMs: 50 }), standInPorts(Codex, executable))).resolves.toBeUndefined()
      expect(readFileSync(ready, 'utf8')).toBe('alive\n')
      expect(processAlive(pid)).toBe(true)
    } finally {
      killProcess(pid)
      dirs.cleanup()
    }
  })

  it('swallows a Codex stream error that rejects after the turn has already timed out', async () => {
    const dirs = codexRunDirs()
    const Codex = class {
      startThread() {
        return { async runStreamed() { return { events } } }
      }
    }
    const events = rejectNextAfter(120)
    try {
      await expect(driveCodingAgent(codexTurn(dirs, new AbortController().signal, { codexTurnTimeoutMs: 20, codexAbortGraceMs: 20 }), codexPorts(Codex))).rejects.toThrow(/timed out/)
      await events.broke
      await new Promise((resolve) => setImmediate(resolve))
      expectUserCodexIntact(dirs)
    } finally {
      dirs.cleanup()
    }
  })

  it('SIGKILLs a Copilot process that ignores SIGTERM when the user aborts, without waiting for sendAndWait', async () => {
    const sleeper = spawnSleeper(true)
    const controller = new AbortController()
    let late: Promise<unknown> = Promise.resolve()
    const { calls, Client } = copilotClient(sleeper.child, () => {
      controller.abort()
      late = new Promise((_, reject) => setTimeout(() => reject(new Error('late copilot')), 80))
      return late
    }, false)
    try {
      await until(() => existsSync(sleeper.ready))
      expect(processAlive(sleeper.child.pid)).toBe(true)
      await expect(driveCodingAgent(copilotInput(controller.signal, sleeper.run), { copilotClient: Client as never })).resolves.toBeUndefined()
      await late.catch(() => undefined)
      await new Promise((resolve) => setImmediate(resolve))
      expect(calls).toEqual(['abort', 'force'])
      await until(() => !processAlive(sleeper.child.pid))
      expect(processAlive(sleeper.child.pid)).toBe(false)
    } finally {
      killProcess(sleeper.child.pid)
      rmSync(sleeper.dir, { recursive: true, force: true })
      sleeper.run.cleanup()
    }
  })

  it('ends an aborted Copilot turn with no hang and no result line when sendAndWait never settles (55b)', async () => {
    const sleeper = spawnSleeper(false)
    const controller = new AbortController()
    const lines: string[] = []
    const { calls, Client } = copilotClient(sleeper.child, () => {
      setTimeout(() => controller.abort(), 20)
      return new Promise(() => undefined)
    }, true)
    try {
      await until(() => existsSync(sleeper.ready))
      await expect(driveCodingAgent({ ...copilotInput(controller.signal, sleeper.run), onLine: (line) => lines.push(line) }, { copilotClient: Client as never })).resolves.toBeUndefined()
      expect(calls[0]).toBe('abort')
      expect(lines.some((line) => line.includes('"result"'))).toBe(false)
    } finally {
      killProcess(sleeper.child.pid)
      rmSync(sleeper.dir, { recursive: true, force: true })
      sleeper.run.cleanup()
    }
  }, 15_000)

  it('SIGKILLs a Copilot process that survives stop and reports that the CLI was stopped', async () => {
    const sleeper = spawnSleeper(true)
    const { calls, Client } = copilotClient(sleeper.child, async () => undefined, false)
    try {
      await until(() => existsSync(sleeper.ready))
      expect(processAlive(sleeper.child.pid)).toBe(true)
      await expect(driveCodingAgent(copilotInput(new AbortController().signal, sleeper.run), { copilotClient: Client as never })).rejects.toThrow(/did not exit and was stopped/)
      expect(calls).toEqual(['stop', 'force'])
      // A failed run removes its private home too.
      expectUserCopilotIntact(sleeper.run)
      await until(() => !processAlive(sleeper.child.pid))
      expect(processAlive(sleeper.child.pid)).toBe(false)
    } finally {
      killProcess(sleeper.child.pid)
      rmSync(sleeper.dir, { recursive: true, force: true })
      sleeper.run.cleanup()
    }
  })

  it('does not force-stop a Copilot process that exits when stop sends SIGTERM', async () => {
    const sleeper = spawnSleeper(false)
    const { calls, Client } = copilotClient(sleeper.child, async () => undefined, true)
    try {
      await until(() => existsSync(sleeper.ready))
      expect(processAlive(sleeper.child.pid)).toBe(true)
      await expect(driveCodingAgent(copilotInput(new AbortController().signal, sleeper.run), { copilotClient: Client as never })).resolves.toBeUndefined()
      expect(calls).toEqual(['stop'])
      await until(() => !processAlive(sleeper.child.pid))
      expect(processAlive(sleeper.child.pid)).toBe(false)
    } finally {
      killProcess(sleeper.child.pid)
      rmSync(sleeper.dir, { recursive: true, force: true })
      sleeper.run.cleanup()
    }
  })
})
