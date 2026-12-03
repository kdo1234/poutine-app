import { claudeCodeNotInstalledMessage } from '../src/domain/codingAgentHarness'
import { defaultRunMcpServers, type RunMcpServer } from '../src/domain/runMcpServers'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { codingAgentTokenSecretName, withSavedCodingAgentLogin } from './codingAgentSignIn'
import { createCodingAgentRuns, type CodingAgentRunSender, type CodingAgentDrive } from './codingAgentRuns'
import type { CodingAgentDriveInput, CodingAgentSandbox } from './codingAgentDrive'

const fakeStdioMcpServer = join(__dirname, 'testFixtures', 'fake-stdio-mcp-server.cjs')

function fakeSender(id: number) {
  const events = new EventEmitter()
  const sent: Array<{ channel: string; payload: unknown }> = []
  let destroyed = false
  const sender: CodingAgentRunSender = {
    id,
    isDestroyed: () => destroyed,
    send: (channel, payload) => { sent.push({ channel, payload }) },
    once: (event, listener) => events.once(event, listener),
  }
  return { sender, sent, destroy: () => { destroyed = true; events.emit('destroyed') } }
}

function holdDrive(): CodingAgentDrive & { calls: CodingAgentDriveInput[] } {
  const calls: CodingAgentDriveInput[] = []
  const drive = (async (input: CodingAgentDriveInput) => {
    calls.push(input)
    await new Promise<void>((resolve) => {
      if (input.signal.aborted) return resolve()
      input.signal.addEventListener('abort', () => resolve(), { once: true })
    })
  }) as CodingAgentDrive & { calls: CodingAgentDriveInput[] }
  drive.calls = calls
  return drive
}

function sandboxHandle(): CodingAgentSandbox & { closed: boolean } {
  return {
    closed: false,
    wrap: (binary, args, cwd, env) => ({ command: '/helper', args: [binary, ...args], cwd, env }),
    close() { this.closed = true },
  }
}

const liveRuns: Array<{ killAll: () => void }> = []

afterEach(async () => {
  for (const runs of liveRuns) runs.killAll()
  liveRuns.length = 0
  await new Promise((resolve) => setTimeout(resolve, 40))
})

function track<T extends { killAll: () => void }>(runs: T): T {
  liveRuns.push(runs)
  return runs
}

function postTool(url: string, token: string, id: number, name: string, args: Record<string, unknown>) {
  return fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  })
}

function runsWith(drive: CodingAgentDrive = holdDrive(), extras: Partial<Omit<Parameters<typeof createCodingAgentRuns>[0], 'fetch'>> = {}) {
  const boxes: Array<ReturnType<typeof sandboxHandle>> = []
  const mounts = new Map<number, string[]>([[1, ['/vaults/one']], [2, ['/vaults/two']]])
  const runs = track(createCodingAgentRuns({
    platform: 'darwin',
    fetch,
    env: () => ({ PATH: '/usr/bin' }),
    resolveRunRoot: async (senderId, root) => (typeof root === 'string' && (mounts.get(senderId) ?? []).includes(root) ? root : null),
    openClaudeSandbox: async () => {
      const box = sandboxHandle()
      boxes.push(box)
      return box
    },
    drive,
    ...extras,
  }))
  return { runs, boxes, drive }
}

describe('coding agent runs (electron/codingAgentRuns.ts)', () => {
  it('runs in the asking chat\'s vault and passes the prompt to the SDK, not to argv', async () => {
    const drive = holdDrive()
    const { runs } = runsWith(drive)
    const window = fakeSender(1)
    await expect(runs.start(window.sender, { requestId: 'r1', prompt: 'summarize my private notes', vaultRoot: '/vaults/one' })).resolves.toEqual({ ok: true })
    expect(drive.calls[0]?.cwd).toBe('/vaults/one')
    expect(drive.calls[0]?.prompt).toBe('summarize my private notes')
    expect(drive.calls[0]?.provider).toBe('claude-code')
    expect(JSON.stringify(drive.calls[0]?.claudeSandbox?.wrap('/bin/claude', ['--print'], '/vaults/one', {}, 'http://127.0.0.1:9/mcp'))).not.toContain('private notes')
  })

  it('lets one overlapping start drive, and abort stops that run', async () => {
    const drive = holdDrive()
    let releaseOpen: () => void = () => undefined
    const openGate = new Promise<void>((resolve) => { releaseOpen = resolve })
    let opened = 0
    const { runs } = runsWith(drive, {
      openClaudeSandbox: () => {
        opened += 1
        return openGate.then(() => sandboxHandle())
      },
    })
    const window = fakeSender(1)
    const request = { requestId: 'r1', prompt: 'hi', vaultRoot: '/vaults/one' }
    const first = runs.start(window.sender, request)
    const second = runs.start(window.sender, request)
    // Settled at once: the refused second start rejects before the first one is released.
    const settled = Promise.allSettled([first, second])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(opened).toBe(1)
    releaseOpen()
    const results = await settled
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: new Error('This Claude Code request is already running.') })
    expect(drive.calls).toHaveLength(1)
    expect(runs.abort(1, 'r1').ok).toBe(true)
    expect(drive.calls[0]?.signal.aborted).toBe(true)
  })

  it('refuses a vault the asking window has not mounted, or none', async () => {
    const drive = holdDrive()
    const { runs } = runsWith(drive)
    const window = fakeSender(1)
    await expect(runs.start(window.sender, { requestId: 'r1', prompt: 'hi', vaultRoot: '/vaults/two' })).rejects.toThrow()
    await expect(runs.start(window.sender, { requestId: 'r2', prompt: 'hi' })).rejects.toThrow()
    await expect(runs.start(window.sender, { requestId: 'r3', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'claude-cli' })).rejects.toThrow('Unknown coding agent.')
    expect(drive.calls).toHaveLength(0)
  })

  it('keeps each window\'s request ids its own: another window can neither abort nor take them', async () => {
    const drives: CodingAgentDriveInput[] = []
    const drive: CodingAgentDrive = async (input) => {
      drives.push(input)
      input.onLine(JSON.stringify({ type: 'result', prompt: input.prompt }))
      await new Promise<void>((resolve) => {
        if (input.signal.aborted) return resolve()
        input.signal.addEventListener('abort', () => resolve(), { once: true })
      })
    }
    const { runs } = runsWith(drive)
    const one = fakeSender(1)
    const two = fakeSender(2)
    await runs.start(one.sender, { requestId: 'same', prompt: 'a', vaultRoot: '/vaults/one' })
    await runs.start(two.sender, { requestId: 'same', prompt: 'b', vaultRoot: '/vaults/two' })
    expect(runs.abort(2, 'same')).toEqual({ ok: true })
    expect(drives[1]?.signal.aborted).toBe(true)
    expect(drives[0]?.signal.aborted).toBe(false)
    expect(runs.abort(2, 'same')).toEqual({ ok: false, reason: 'not-running' })
    expect(one.sent).toContainEqual({ channel: 'coding-agent:event', payload: { requestId: 'same', kind: 'line', line: '{"type":"result","prompt":"a"}' } })
    expect(two.sent.some((event) => JSON.stringify(event.payload).includes('"prompt":"a"'))).toBe(false)
  })

  it('opens the Claude sandbox and leaves Copilot and Codex unwrapped', async () => {
    const drive = holdDrive()
    const { runs, boxes } = runsWith(drive)
    const window = fakeSender(1)
    await runs.start(window.sender, { requestId: 'c', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'copilot' })
    await runs.start(window.sender, { requestId: 'x', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'codex' })
    expect(boxes).toHaveLength(0)
    expect(drive.calls.map((call) => call.provider)).toEqual(['copilot', 'codex'])
    expect(drive.calls[0]?.claudeSandbox).toBeUndefined()
    expect(drive.calls[0]?.includeBrowserHistory).toBe(false)
    expect(drive.calls[0]?.mcpServers).toEqual(defaultRunMcpServers)
    expect(drive.calls[1]?.mcpServers).toEqual(defaultRunMcpServers)
  })

  it('gives every run the settings server list, refuses a list that does not parse, and forwards an added server with main\'s approval (SEC-10)', async () => {
    const drive = holdDrive()
    const dir = tmpdir()
    const command = (name: string, trusted: boolean): RunMcpServer => ({ kind: 'command', name, command: process.execPath, args: [fakeStdioMcpServer], trusted })
    let list: ReturnType<NonNullable<Parameters<typeof createCodingAgentRuns>[0]['runMcpServers']>> = { ok: true, servers: [...defaultRunMcpServers, command('files', false), command('docs', true)] }
    const asked: unknown[] = []
    let answer = false
    const { runs } = runsWith(drive, {
      resolveRunRoot: async () => dir,
      runMcpServers: () => list,
      approveTool: async (senderId, agent, request) => { asked.push({ senderId, agent, request }); return answer },
    })
    const window = fakeSender(1)
    await runs.start(window.sender, { requestId: 'c', prompt: 'hi', vaultRoot: dir, provider: 'copilot' })
    await runs.start(window.sender, { requestId: 'k', prompt: 'hi', vaultRoot: dir, provider: 'claude-code' })
    expect(drive.calls[0]?.mcpServers).toEqual(list.ok ? list.servers : [])
    expect(drive.calls[1]?.mcpServers).toEqual(drive.calls[0]?.mcpServers)
    const run = drive.calls[0]
    const call = (server: string, id: number) => fetch(`${run?.mcpUrl}/${server}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${run?.mcpToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } }),
    }).then(async (response) => (await response.json() as { result: { isError: boolean; content: Array<{ text: string }> } }).result)
    expect(await call('files', 1)).toMatchObject({ isError: true, content: [{ text: 'The tool was not approved.' }] })
    expect(asked).toEqual([{ senderId: 1, agent: 'GitHub Copilot', request: { server: 'files', tool: 'echo', args: { text: 'hi' } } }])
    answer = true
    // #1: the denied call never reached the server.
    expect(await call('files', 2)).toMatchObject({ isError: false, content: [{ text: 'echo: hi #1' }] })
    expect(await call('docs', 3)).toMatchObject({ isError: false, content: [{ text: 'echo: hi #1' }] })
    expect(asked).toHaveLength(2)
    list = { ok: false, reason: 'MCP servers for Poutine runs: bad. Fix the list in Settings.' }
    await expect(runs.start(window.sender, { requestId: 'x', prompt: 'hi', vaultRoot: dir, provider: 'codex' })).rejects.toThrow('MCP servers for Poutine runs: bad. Fix the list in Settings.')
    expect(drive.calls).toHaveLength(2)
  })

  it('refuses a run whose added server does not start', async () => {
    const drive = holdDrive()
    const { runs } = runsWith(drive, {
      resolveRunRoot: async () => tmpdir(),
      runMcpServers: () => ({ ok: true, servers: [{ kind: 'command', name: 'gone', command: '/nonexistent/mcp-server', args: [], trusted: true }] }),
    })
    await expect(runs.start(fakeSender(1).sender, { requestId: 'g', prompt: 'hi', vaultRoot: tmpdir(), provider: 'codex' }))
      .rejects.toThrow(/^The MCP server gone did not start for this run/u)
    expect(drive.calls).toHaveLength(0)
  })

  it('passes the chosen model and effort to the drive and drops ones the agent cannot take', async () => {
    const drive = holdDrive()
    const { runs } = runsWith(drive)
    const window = fakeSender(1)
    await runs.start(window.sender, { requestId: 'm1', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'codex', model: 'gpt-6-luna', effort: 'high' })
    expect(drive.calls[0]?.runChoice).toEqual({ model: 'gpt-6-luna', effort: 'high' })
    await runs.start(window.sender, { requestId: 'm2', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'copilot', model: '--yolo', effort: 'ultra' })
    expect(drive.calls[1]?.runChoice).toEqual({ model: '', effort: '' })
  })

  it('passes browser-history consent into the agent drive', async () => {
    const drive = holdDrive()
    const { runs } = runsWith(drive, { browserHistoryConsent: () => true })
    const window = fakeSender(1)
    await runs.start(window.sender, { requestId: 'h', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'codex' })
    expect(drive.calls[0]?.includeBrowserHistory).toBe(true)
  })

  it('does not start when the sandbox opener fails, and reports a missing sandbox', async () => {
    const drive = holdDrive()
    const failing = track(createCodingAgentRuns({
      platform: 'darwin',
      fetch,
      env: () => ({}),
      resolveRunRoot: async () => '/vaults/one',
      openClaudeSandbox: async () => { throw new Error('helper missing') },
      drive,
    }))
    const window = fakeSender(1)
    await expect(failing.start(window.sender, { requestId: 'r1', prompt: 'hi', vaultRoot: '/vaults/one' })).rejects.toThrow('helper missing')
    expect(drive.calls).toHaveLength(0)
    const bare = track(createCodingAgentRuns({
      platform: 'darwin',
      fetch,
      env: () => ({}),
      resolveRunRoot: async () => '/vaults/one',
      drive,
    }))
    await expect(bare.start(window.sender, { requestId: 'r2', prompt: 'hi', vaultRoot: '/vaults/one' })).rejects.toThrow('Claude Code runs only inside the macOS sandbox.')
  })

  it('stops a window\'s runs when the window closes, and every run when the app quits', async () => {
    const drive = holdDrive()
    const { runs, boxes } = runsWith(drive)
    const one = fakeSender(1)
    const two = fakeSender(2)
    await runs.start(one.sender, { requestId: 'r1', prompt: 'a', vaultRoot: '/vaults/one' })
    await runs.start(two.sender, { requestId: 'r2', prompt: 'b', vaultRoot: '/vaults/two' })
    one.destroy()
    expect(drive.calls[0]?.signal.aborted).toBe(true)
    expect(drive.calls[1]?.signal.aborted).toBe(false)
    expect(runs.runningCount()).toBe(1)
    runs.killAll()
    expect(drive.calls[1]?.signal.aborted).toBe(true)
    expect(runs.runningCount()).toBe(0)
    await vi.waitFor(() => expect(boxes.every((box) => box.closed)).toBe(true))
  })

  it('does not drive or leave a sandbox when the window closes before the agent starts', async () => {
    const closed = 'The window closed before Claude Code started.'
    async function startWith(destroyDuring?: 'resolve' | 'sandbox' | 'drive' | 'already') {
      const spawned: CodingAgentDriveInput[] = []
      const boxes: Array<ReturnType<typeof sandboxHandle>> = []
      const window = fakeSender(1)
      const runs = track(createCodingAgentRuns({
        platform: 'darwin',
        fetch,
        env: () => ({}),
        resolveRunRoot: async () => {
          if (destroyDuring === 'resolve') window.destroy()
          return '/vaults/one'
        },
        openClaudeSandbox: async () => {
          if (destroyDuring === 'sandbox') window.destroy()
          const box = sandboxHandle()
          boxes.push(box)
          return box
        },
        drive: async (input) => {
          if (destroyDuring === 'drive') window.destroy()
          spawned.push(input)
          await new Promise<void>((resolve) => input.signal.addEventListener('abort', () => resolve(), { once: true }))
        },
      }))
      if (destroyDuring === 'already') window.destroy()
      const result = await runs.start(window.sender, { requestId: 'r1', prompt: 'hi', vaultRoot: '/vaults/one' })
        .then(() => null, (error: unknown) => (error as Error).message)
      return { result, boxes, spawned, runs }
    }

    const already = await startWith('already')
    expect(already.result).toEqual(closed)
    expect(already.spawned).toHaveLength(0)
    expect(already.boxes).toHaveLength(0)

    const duringResolve = await startWith('resolve')
    expect(duringResolve.result).toEqual(closed)
    expect(duringResolve.spawned).toHaveLength(0)
    expect(duringResolve.boxes).toHaveLength(0)

    const duringSandbox = await startWith('sandbox')
    expect(duringSandbox.result).toEqual(closed)
    expect(duringSandbox.spawned).toHaveLength(0)
    expect(duringSandbox.boxes[0]?.closed).toBe(true)

    const duringDrive = await startWith('drive')
    expect(duringDrive.result).toEqual(closed)
    expect(duringDrive.spawned).toHaveLength(1)
    expect(duringDrive.spawned[0]?.signal.aborted).toBe(true)
    expect(duringDrive.boxes[0]?.closed).toBe(true)
    expect(duringDrive.runs.runningCount()).toBe(0)
  })

  it('answers a chat tool only for the window that owns the run', async () => {
    const drive = holdDrive()
    const { runs } = runsWith(drive, { toolTimeoutMs: 200 })
    const one = fakeSender(1)
    const two = fakeSender(2)
    await runs.start(one.sender, { requestId: 'r1', prompt: 'hi', vaultRoot: '/vaults/one' })
    const call = drive.calls[0]
    if (!call) throw new Error('expected a drive')
    const pending = postTool(call.mcpUrl, call.mcpToken, 1, 'query_tasks', { query: 'inbox' })
    await vi.waitFor(() => expect(one.sent.some((event) => event.channel === 'coding-agent:tool')).toBe(true))
    const tool = one.sent.find((event) => event.channel === 'coding-agent:tool')?.payload as { requestId: string; callId: string }
    expect(runs.completeTool(2, { requestId: tool.requestId, callId: tool.callId, ok: true, output: 'stolen' })).toEqual({ ok: false, reason: 'not-pending' })
    expect(runs.completeTool(1, { callId: tool.callId, ok: true, output: 'no run named' })).toEqual({ ok: false, reason: 'not-pending' })
    expect(runs.completeTool(1, { requestId: 'other', callId: tool.callId, ok: true, output: 'other run' })).toEqual({ ok: false, reason: 'not-pending' })
    expect(runs.completeTool(1, { requestId: tool.requestId, callId: tool.callId, ok: true, output: '{"tasks":[]}' })).toEqual({ ok: true })
    const body = await (await pending).json() as { result: { isError: boolean; content: Array<{ text: string }> } }
    expect(body.result.isError).toBe(false)
    expect(body.result.content[0]?.text).toBe('{"tasks":[]}')
    expect(two.sent.some((event) => event.channel === 'coding-agent:tool')).toBe(false)

    const unknown = await postTool(call.mcpUrl, call.mcpToken, 2, 'Bash', {})
    const unknownBody = await unknown.json() as { result: { isError: boolean } }
    expect(unknownBody.result.isError).toBe(true)
    await runs.abort(1, 'r1')
  })

  it('on a simulated linux host drives Copilot and Codex unconfined and Claude Code inside bubblewrap', async () => {
    const drive = holdDrive()
    let opened = 0
    const window = fakeSender(1)
    const linux = track(createCodingAgentRuns({
      platform: 'linux',
      fetch,
      env: () => ({}),
      resolveRunRoot: async () => '/vaults/one',
      openClaudeSandbox: async () => {
        opened += 1
        return sandboxHandle()
      },
      bubblewrapExists: () => true,
      drive,
    }))
    await expect(linux.start(window.sender, { requestId: 'l1', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'copilot' })).resolves.toEqual({ ok: true })
    await expect(linux.start(window.sender, { requestId: 'l2', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'codex' })).resolves.toEqual({ ok: true })
    await expect(linux.start(window.sender, { requestId: 'l3', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'claude-code' })).resolves.toEqual({ ok: true })
    expect(drive.calls.map((call) => call.provider)).toEqual(['copilot', 'codex', 'claude-code'])
    expect(drive.calls.filter((call) => call.provider !== 'claude-code').every((call) => call.host === 'linux' && call.claudeSandbox === undefined)).toBe(true)
    const claude = drive.calls.find((call) => call.provider === 'claude-code')
    expect(claude?.host).toBe('linux')
    const wrapped = claude?.claudeSandbox?.wrap('/opt/claude', ['--print'], '/vaults/one', { TOKEN: 'secret' }, 'http://127.0.0.1:9/mcp')
    expect(wrapped?.command).toBe('/usr/bin/bwrap')
    expect(wrapped?.args).toEqual(expect.arrayContaining(['--share-net', '--', '/opt/claude', '--print']))
    expect(wrapped?.args.join(' ')).not.toContain('secret')
    expect(opened).toBe(0)
    const refused = track(createCodingAgentRuns({
      platform: 'linux',
      fetch,
      env: () => ({}),
      resolveRunRoot: async () => '/vaults/one',
      bubblewrapExists: () => false,
      drive: holdDrive(),
    }))
    await expect(refused.start(window.sender, { requestId: 'l4', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'claude-code' })).rejects.toThrow('Claude Code runs only inside bubblewrap.')
  })

  it('on a simulated win32 host drives Codex, Claude Code, and Copilot without the Mac sandbox', async () => {
    const drive = holdDrive()
    let opened = 0
    const window = fakeSender(1)
    const windows = track(createCodingAgentRuns({
      platform: 'win32',
      fetch,
      env: () => ({}),
      resolveRunRoot: async () => '/vaults/one',
      openClaudeSandbox: async () => {
        opened += 1
        return sandboxHandle()
      },
      drive,
    }))
    await expect(windows.start(window.sender, { requestId: 'w1', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'codex' })).resolves.toEqual({ ok: true })
    await expect(windows.start(window.sender, { requestId: 'w2', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'claude-code' })).resolves.toEqual({ ok: true })
    await expect(windows.start(window.sender, { requestId: 'w3', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'copilot' })).resolves.toEqual({ ok: true })
    expect(drive.calls.map((call) => call.provider)).toEqual(['codex', 'claude-code', 'copilot'])
    expect(drive.calls.every((call) => call.host === 'windows' && call.claudeSandbox === undefined)).toBe(true)
    expect(opened).toBe(0)
  })

  it('refuses a missing pinned CLI and a known sign-out before opening the MCP server', async () => {
    const drive = holdDrive()
    const window = fakeSender(1)
    const missing = track(createCodingAgentRuns({
      platform: 'darwin',
      fetch,
      env: () => ({}),
      resolveRunRoot: async () => '/vaults/one',
      openClaudeSandbox: async () => sandboxHandle(),
      drive,
      agentInstalled: () => false,
    }))
    await expect(missing.start(window.sender, { requestId: 'n1', prompt: 'hi', vaultRoot: '/vaults/one' })).rejects.toThrow(claudeCodeNotInstalledMessage)
    const signedOut = track(createCodingAgentRuns({
      platform: 'darwin',
      fetch,
      env: () => ({}),
      resolveRunRoot: async () => '/vaults/one',
      drive,
      agentSignedIn: async () => false,
    }))
    await expect(signedOut.start(window.sender, { requestId: 'n2', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'codex' })).rejects.toThrow('OpenAI Codex is not signed in. Sign in under Settings → Coding agents and try again.')
    expect(drive.calls).toHaveLength(0)
  })

  it('gives a Claude Code run the token saved in Settings → Coding agents through its environment, and an exported login wins', async () => {
    const saved = `sk-ant-oat01-${'Saved_Token-'.repeat(8)}AA`
    const store = { get: async (name: string) => (name === codingAgentTokenSecretName('claude-code') ? saved : null) }
    const drive = holdDrive()
    let exported: Record<string, string> = { PATH: '/usr/bin' }
    const { runs } = runsWith(drive, { env: (provider) => withSavedCodingAgentLogin(provider, { ...exported }, store) })
    const window = fakeSender(1)
    await runs.start(window.sender, { requestId: 's1', prompt: 'hi', vaultRoot: '/vaults/one' })
    expect(drive.calls[0]?.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(saved)
    expect(drive.calls[0]?.prompt).not.toContain(saved)
    exported = { PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-exported' }
    await runs.start(window.sender, { requestId: 's2', prompt: 'hi', vaultRoot: '/vaults/one' })
    expect(drive.calls[1]?.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-exported')
  })

  it('asks the window for a write grant and runs the tool with that grant', async () => {
    const { runs } = runsWith()
    const window = fakeSender(1)
    const asked = runs.askApproval(window.sender, 'create_object', { kind: 'note', fields: { body: 'x' } }, 'req-1')
    expect(asked.requestId).toBe('req-1')
    const approval = window.sent.find((event) => event.channel === 'coding-agent:approve-write')?.payload as { requestId: string; callId: string; name: string }
    expect(approval).toMatchObject({ requestId: 'req-1', name: 'create_object' })
    expect(runs.completeApproval(1, { callId: approval.callId, approvalId: 'no run named' })).toEqual({ ok: false, reason: 'not-pending' })
    expect(runs.completeApproval(1, { requestId: 'req-1', callId: approval.callId, approvalId: 'grant-1' })).toEqual({ ok: true })
    await expect(asked.result).resolves.toBe('grant-1')
    const tool = runs.askTool(window.sender, 'req-1', '/vaults/one', 'create_object', { kind: 'note', fields: { body: 'x' } }, 'grant-1')
    const sent = window.sent.find((event) => event.channel === 'coding-agent:tool')?.payload as { requestId: string; callId: string; vaultRoot: string; approvalId: string }
    expect(sent).toMatchObject({ requestId: 'req-1', vaultRoot: '/vaults/one', approvalId: 'grant-1' })
    expect(runs.completeTool(1, { requestId: 'req-1', callId: sent.callId, ok: true, output: '{"ok":true}' })).toEqual({ ok: true })
    await expect(tool).resolves.toBe('{"ok":true}')
  })

  it('withdraws an approval the agent gave up on: no grant, the window closes the dialog, a late answer is refused', async () => {
    const { runs } = runsWith()
    const window = fakeSender(1)
    const gaveUp = new AbortController()
    const asked = runs.askApproval(window.sender, 'create_object', { kind: 'task', fields: { name: 'x' } }, 'req-2', gaveUp.signal)
    const approval = window.sent.find((event) => event.channel === 'coding-agent:approve-write')?.payload as { callId: string }
    gaveUp.abort()
    await expect(asked.result).resolves.toBeNull()
    expect(window.sent.find((event) => event.channel === 'coding-agent:approve-write-cancel')?.payload).toEqual({ requestId: 'req-2', callId: approval.callId })
    expect(runs.completeApproval(1, { requestId: 'req-2', callId: approval.callId, approvalId: 'grant-late' })).toEqual({ ok: false, reason: 'not-pending' })
  })

  it('settles an approval when the window closes before a live run exists', async () => {
    const { runs } = runsWith()
    const window = fakeSender(7)
    const asked = runs.askApproval(window.sender, 'create_object', { kind: 'note', fields: { body: 'x' } }, 'req-lost')
    expect(window.sent.some((event) => event.channel === 'coding-agent:approve-write')).toBe(true)
    window.destroy()
    await expect(asked.result).resolves.toBeNull()
  })

  it('closes the MCP server on abort and rejects a later tool call', async () => {
    const drive = holdDrive()
    const { runs } = runsWith(drive, { toolTimeoutMs: 400 })
    const window = fakeSender(1)
    await runs.start(window.sender, { requestId: 'r1', prompt: 'hi', vaultRoot: '/vaults/one', provider: 'codex' })
    const call = drive.calls[0]
    if (!call) throw new Error('expected a drive')
    const pending = postTool(call.mcpUrl, call.mcpToken, 1, 'query_tasks', { query: 'inbox' })
    await vi.waitFor(() => expect(window.sent.some((event) => event.channel === 'coding-agent:tool')).toBe(true))
    const tool = window.sent.find((event) => event.channel === 'coding-agent:tool')?.payload as { requestId: string; callId: string }
    expect(runs.completeTool(1, { requestId: tool.requestId, callId: tool.callId, ok: true, output: '{"tasks":[]}' })).toEqual({ ok: true })
    const body = await (await pending).json() as { result: { isError: boolean; content: Array<{ text: string }> } }
    expect(body.result.content[0]?.text).toBe('{"tasks":[]}')

    expect(runs.abort(1, 'r1')).toEqual({ ok: true })
    expect(window.sent).toContainEqual({ channel: 'coding-agent:event', payload: { requestId: 'r1', kind: 'exit', code: null } })
    await expect(runs.askTool(window.sender, 'r1', '/vaults/one', 'query_tasks', { query: 'inbox' })).rejects.toThrow(/cancelled/)

    const harness = runs.askTool(window.sender, 'never-started', '/vaults/one', 'query_tasks', { query: 'later' })
    const later = window.sent.filter((event) => event.channel === 'coding-agent:tool').at(-1)?.payload as { requestId: string; callId: string }
    expect(later.requestId).toBe('never-started')
    expect(runs.completeTool(1, { requestId: 'never-started', callId: later.callId, ok: true, output: '{}' })).toEqual({ ok: true })
    await expect(harness).resolves.toBe('{}')

    await vi.waitFor(async () => {
      await expect(postTool(call.mcpUrl, call.mcpToken, 3, 'query_tasks', { query: 'inbox' })).rejects.toThrow()
    }, { timeout: 3000 })
  })
})
