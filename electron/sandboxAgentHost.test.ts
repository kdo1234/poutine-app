import { readFileSync, rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentRunRecorder, type AgentRunLogEntry } from './agentRunRecorder'
import {
  createSandboxAgentHost,
  registerSandboxAgentIpc,
  sandboxAgentAppQuitReason,
  sandboxAgentDidNotStopReason,
  sandboxAgentRuntimeRemovedReason,
  sandboxAgentWindowClosedReason,
  type SandboxAgentHostDeps,
  type SandboxAgentSender,
} from './sandboxAgentHost'
import type { SandboxRunOptions } from './sandboxBroker'
import { pythonRuntimeLockId, type PythonRuntimeLock } from './components/pythonRuntime'
import { at } from '../src/test/at';

const lock: PythonRuntimeLock = {
  python: { version: '3.13.15', release: 'r', artifacts: { arm64: { filename: 'py.tgz', url: 'https://x/py.tgz', sha256: 'a'.repeat(64), size: 1000 } } },
  packages: [{ name: 'numpy', version: '2', artifacts: { arm64: { filename: 'n.whl', url: 'https://x/n.whl', sha256: 'b'.repeat(64), size: 500 } } }],
}
const lockId = pythonRuntimeLockId(lock, 'arm64')

function fakeSender(id?: number) {
  const sent: Array<{ channel: string; payload: Record<string, unknown> }> = []
  const onDestroyed: Array<() => void> = []
  let destroyed = false
  const sender: SandboxAgentSender = {
    send: (channel, payload) => { sent.push({ channel, payload: payload as Record<string, unknown> }) },
    isDestroyed: () => destroyed,
    once: (_event, listener) => { onDestroyed.push(listener) },
    ...(id !== undefined ? { id } : {}),
  }
  /** The window closes: its webContents is destroyed and says so once. */
  const close = () => {
    destroyed = true
    for (const listener of onDestroyed.splice(0)) listener()
  }
  return { sender, sent, close }
}

type FakeRun = { options: SandboxRunOptions; aborted: boolean; finish: (code?: number | null, exit?: { didNotStop?: true }) => void }

function hostWith(overrides: Partial<SandboxAgentHostDeps> = {}) {
  const runs: FakeRun[] = []
  let installed = true
  const deps: SandboxAgentHostDeps = {
    helperPath: () => '/app/PoutineSandboxHelper',
    agentDir: () => '/app/sandbox',
    componentsRoot: () => '/profile/components',
    lock,
    arch: 'arm64',
    exists: () => true,
    installedRuntime: () => (installed ? { lockId, dir: `/profile/components/python-runtime/${lockId}`, pythonDir: '/p/python', python: '/p/python/bin/python3', pythonVersion: '3.13.15' } : null),
    startRun: (options) => {
      let resolveDone: () => void = () => {}
      const run: FakeRun = {
        options,
        aborted: false,
        finish: (code = 0, exit = {}) => {
          options.onEvent({ kind: 'exit', code, ...exit })
          resolveDone()
        },
      }
      runs.push(run)
      return {
        abort: () => { run.aborted = true },
        done: new Promise<void>((resolve) => { resolveDone = resolve }),
        scratchDir: '/tmp/run',
      }
    },
    ...overrides,
  }
  const host = createSandboxAgentHost(deps)
  return { host, runs, setInstalled: (value: boolean) => { installed = value } }
}

afterEach(() => {
  vi.useRealTimers()
})

/** The per-file source cap read straight from the shared contract the sidecar's cap comes from. */
const sharedSourceCap = (JSON.parse(readFileSync(new URL('../shared/contracts/limits.json', import.meta.url), 'utf8')) as { maxSourceBytes: number }).maxSourceBytes

describe('sandbox agent host: runs', () => {
  it('refuses to start without the runtime and says how to fix it', () => {
    const { host, setInstalled } = hostWith()
    setInstalled(false)
    const result = host.start(fakeSender().sender, { requestId: 'r1', prompt: 'hi' })
    expect(result).toEqual({ ok: false, reason: 'runtime-missing' })
  })

  it('registers the run synchronously so an immediate abort reaches it', () => {
    const { host, runs } = hostWith()
    const { sender } = fakeSender()
    expect(host.start(sender, { requestId: 'r1', prompt: 'hi' })).toEqual({ ok: true })
    expect(host.abort(sender, 'r1')).toEqual({ ok: true })
    expect(at(runs, 0).aborted).toBe(true)
  })

  it('rejects a duplicate run id', () => {
    const { host } = hostWith()
    host.start(fakeSender().sender, { requestId: 'r1', prompt: 'hi' })
    expect(() => host.start(fakeSender().sender, { requestId: 'r1', prompt: 'hi' })).toThrow('A sandbox agent run with this id is already active.')
  })

  it('launches through the helper with the installed runtime and the sidecar dir', () => {
    const { host, runs } = hostWith()
    host.start(fakeSender().sender, { requestId: 'r1', prompt: 'hi', history: [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: 'reply' }] })
    rmSync('/tmp/run', { recursive: true, force: true })
    try {
      const spec = at(runs, 0).options.launch({ scratchDir: '/tmp/run', token: 'tok', runId: 'run-1' })
      expect(spec.file).toBe('/app/PoutineSandboxHelper')
      expect(spec.args).toEqual(expect.arrayContaining(['--runtime', '/p/python', '--read-only', '/app/sandbox', '--env-file', '/tmp/run/secret-env.json']))
      expect(spec.args.some((arg, index) => spec.args[index - 1] === '--env' && arg.startsWith('POUTINE_BRIDGE_TOKEN='))).toBe(false)
    } finally {
      rmSync('/tmp/run', { recursive: true, force: true })
    }
    expect(at(runs, 0).options.taskSpec).toMatchObject({ protocolVersion: 3, maxSourceBytes: sharedSourceCap, prompt: 'hi', history: [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: 'reply' }] })
    // The model-visible tools come from the shared manifest, run_python included.
    expect(at(runs, 0).options.taskSpec.tools?.map((tool) => tool.name)).toEqual(expect.arrayContaining(['search_vault', 'read_object', 'run_python']))
  })

  it('routes bridge calls to the window and keeps waiting for long model calls (no 120 s cut-off)', async () => {
    vi.useFakeTimers()
    const { host, runs } = hostWith()
    const { sender, sent } = fakeSender()
    host.start(sender, { requestId: 'r1', prompt: 'hi' })
    const pending = at(runs, 0).options.handleBridgeRequest('run_model', { messages: [] }, new AbortController().signal)
    const request = sent.find((entry) => entry.channel === 'agent:bridge-request')
    expect(request?.payload).toMatchObject({ requestId: 'r1', method: 'run_model' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    host.bridgeResponse(sender, { requestId: 'r1', callId: request?.payload.callId as number, ok: true, result: { text: 'late but fine' } })
    await expect(pending).resolves.toEqual({ text: 'late but fine' })
  })

  it('rejects in-flight bridge calls and tells the window to abort them when the run ends', async () => {
    const { host, runs } = hostWith()
    const { sender, sent } = fakeSender()
    host.start(sender, { requestId: 'r1', prompt: 'hi' })
    const controller = new AbortController()
    const pending = at(runs, 0).options.handleBridgeRequest('run_model', { messages: [] }, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow(/ended/)
    expect(sent.some((entry) => entry.channel === 'agent:bridge-cancel' && entry.payload.requestId === 'r1')).toBe(true)
  })

  it('forwards run events to the window and forgets the run on exit', () => {
    const { host, runs } = hostWith()
    const { sender, sent } = fakeSender()
    host.start(sender, { requestId: 'r1', prompt: 'hi' })
    at(runs, 0).options.onEvent({ kind: 'line', line: '{"type":"system"}' })
    at(runs, 0).finish(0)
    expect(sent.filter((entry) => entry.channel === 'agent:event').map((entry) => entry.payload.kind)).toEqual(['line', 'exit'])
    expect(host.abort(sender, 'r1')).toEqual({ ok: false, reason: 'not-running' })
  })

  it('removing the Python runtime aborts every run, and each run\'s log entry says "runtime removed"', async () => {
    const { recorder, logged } = recorderFor()
    const { host, runs } = hostWith({ recorder })
    const window = fakeSender(1)
    host.start(window.sender, { requestId: 'agentrun_r1', prompt: 'hi', vaultRoot: '/vault' })
    host.start(window.sender, { requestId: 'agentrun_r2', prompt: 'hi', vaultRoot: '/vault' })
    host.abortAll(sandboxAgentRuntimeRemovedReason)
    expect(runs.every((run) => run.aborted)).toBe(true)
    for (const run of runs) run.finish(null)
    await host.finishRun(window.sender, 'agentrun_r1')
    await host.finishRun(window.sender, 'agentrun_r2')
    expect(logged.map(({ runId, status, error }) => ({ runId, status, error }))).toEqual([
      { runId: 'agentrun_r1', status: 'aborted', error: 'runtime removed' },
      { runId: 'agentrun_r2', status: 'aborted', error: 'runtime removed' },
    ])
  })

  it('does not start a child when the window closes while its vault root is trusted', async () => {
    const { host, runs } = hostWith()
    let destroyed = false
    const sender: SandboxAgentSender = { send: () => undefined, isDestroyed: () => destroyed }
    let release: (root: string) => void = () => {}
    const trust = new Promise<string>((resolve) => { release = resolve })
    const handles = new Map<string, (event: { sender: SandboxAgentSender }, request: unknown) => unknown>()
    registerSandboxAgentIpc({
      handle: (channel, listener) => { handles.set(channel, listener as never) },
      on: () => undefined,
    }, host, { trustVaultRoot: () => trust })
    const pending = handles.get('agent:start')!({ sender }, { requestId: 'r1', prompt: 'hi', vaultRoot: '/untrusted' })
    destroyed = true
    release('/vault')
    await expect(pending).resolves.toEqual({ ok: false, reason: 'window-closed' })
    expect(runs).toHaveLength(0)
  })

  it('aborts the child when the window closes after the run has started', () => {
    let onDestroyed: (() => void) | undefined
    const sender: SandboxAgentSender = {
      send: () => undefined,
      isDestroyed: () => false,
      once: (_event, listener) => { onDestroyed = listener },
    }
    const { host, runs } = hostWith()
    expect(host.start(sender, { requestId: 'r1', prompt: 'hi' })).toEqual({ ok: true })
    expect(runs).toHaveLength(1)
    onDestroyed?.()
    expect(at(runs, 0).aborted).toBe(true)
  })
})

function recorderFor() {
  const commits: Array<{ root: string; paths: string[]; message: string }> = []
  const logged: AgentRunLogEntry[] = []
  const notified: AgentRunLogEntry[] = []
  const recorder = createAgentRunRecorder({
    commitRun: async (root, claims, message) => {
      const paths = claims.map((claim) => claim.path)
      commits.push({ root, paths, message })
      return { ok: true, revision: 'feedbeef00', files: paths.map((path) => ({ status: 'A', path })) }
    },
    appendLog: async (_root, entry) => { logged.push(entry) },
    notifyFailure: (_root, entry) => { notified.push(entry) },
  })
  return { recorder, commits, logged, notified }
}

describe('sandbox agent host: run commits and run log (A2)', () => {
  it('records a run: claimed writes become one commit; tool calls and models go to the log', async () => {
    const { recorder, commits, logged } = recorderFor()
    const { host, runs } = hostWith({ recorder })
    const { sender, sent } = fakeSender()
    host.start(sender, { requestId: 'agentrun_1', prompt: 'Close done tasks', vaultRoot: '/vault', trigger: 'chat' })
    at(runs, 0).options.onEvent({ kind: 'line', line: '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"patch_object","input":{"id":"task_a"}}]}}' })
    const modelCall = at(runs, 0).options.handleBridgeRequest('run_model', { messages: [] }, new AbortController().signal)
    const request = sent.filter((entry) => entry.channel === 'agent:bridge-request').at(-1)
    host.bridgeResponse(sender, { requestId: 'agentrun_1', callId: request?.payload.callId as number, ok: true, result: { text: '', toolCalls: [], model: 'ollama/qwen3:8b' } })
    await modelCall
    expect(await host.claimPaths(sender, { requestId: 'agentrun_1', paths: ['task/task_a.toml'] })).toEqual({ ok: true })
    expect(host.holdsPath('/vault', 'task/task_a.toml')).toBe(true)
    at(runs, 0).finish(0)
    const entry = await host.finishRun(sender, 'agentrun_1')
    expect(commits).toHaveLength(1)
    expect(entry).toMatchObject({ status: 'ok', trigger: 'chat', models: ['ollama/qwen3:8b'], toolCalls: [{ name: 'patch_object' }], commit: { shortRevision: 'feedbee' } })
    expect(logged).toHaveLength(1)
  })

  it('logs and notifies a scheduled run that cannot even launch', async () => {
    const { recorder, logged, notified } = recorderFor()
    const { host, setInstalled } = hostWith({ recorder })
    setInstalled(false)
    const result = host.start(fakeSender().sender, { requestId: 'agentrun_2', prompt: 'Daily', vaultRoot: '/vault', trigger: 'schedule', routineId: 'routine_d', agentName: 'Daily' })
    expect(result).toEqual({ ok: false, reason: 'runtime-missing' })
    await vi.waitFor(() => expect(notified).toHaveLength(1))
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ status: 'error', trigger: 'schedule', routineId: 'routine_d' })
  })

  it('refuses path claims for runs without a vault and marks aborted runs', async () => {
    const { recorder, logged } = recorderFor()
    const { host, runs } = hostWith({ recorder })
    const { sender } = fakeSender()
    host.start(sender, { requestId: 'agentrun_3', prompt: 'hi' })
    await expect(host.claimPaths(sender, { requestId: 'agentrun_3', paths: ['task/a.toml'] })).rejects.toThrow('The agent run has no vault.')
    host.start(sender, { requestId: 'agentrun_4', prompt: 'hi', vaultRoot: '/vault' })
    host.abort(sender, 'agentrun_4')
    at(runs, 1).finish(1)
    await host.finishRun(sender, 'agentrun_4')
    expect(logged.at(-1)).toMatchObject({ runId: 'agentrun_4', status: 'aborted', trigger: 'chat' })
  })

  it('only the window that started a run answers its bridge calls, claims its paths, aborts it or finishes it (SEC-R3)', async () => {
    const { recorder } = recorderFor()
    const { host, runs } = hostWith({ recorder })
    const one = fakeSender(1)
    const other = fakeSender(2).sender
    host.start(one.sender, { requestId: 'agentrun_5', prompt: 'hi', vaultRoot: '/vault' })
    const call = at(runs, 0).options.handleBridgeRequest('run_model', { messages: [] }, new AbortController().signal)
    const callId = one.sent.find((entry) => entry.channel === 'agent:bridge-request')?.payload.callId as number
    host.bridgeResponse(other, { requestId: 'agentrun_5', callId, ok: true, result: { text: 'forged' } })
    host.bridgeResponse(one.sender, { requestId: 'agentrun_5', callId, ok: true, result: { text: 'real' } })
    await expect(call).resolves.toEqual({ text: 'real' })
    await expect(host.claimPaths(other, { requestId: 'agentrun_5', paths: ['task/task_a.toml'] })).rejects.toThrow('Agent run commits are unavailable.')
    expect(host.holdsPath('/vault', 'task/task_a.toml')).toBe(false)
    expect(host.abort(other, 'agentrun_5')).toEqual({ ok: false, reason: 'not-running' })
    expect(at(runs, 0).aborted).toBe(false)
    at(runs, 0).finish(0)
    await expect(host.finishRun(other, 'agentrun_5')).resolves.toBeNull()
    expect(() => host.start(other, { requestId: 'agentrun_5', prompt: 'hi' })).toThrow('A sandbox agent run with this id is already active.')
    // The same window is the same webContents id, whichever sender object carries it.
    await expect(host.finishRun(fakeSender(1).sender, 'agentrun_5')).resolves.toMatchObject({ runId: 'agentrun_5', status: 'ok' })
  })

  it('a run whose window closes still finishes: its claimed writes are committed once and its log entry says why', async () => {
    const { recorder, commits, logged } = recorderFor()
    const { host, runs } = hostWith({ recorder })
    // Closed mid-run: the child is aborted and the run finishes when it exits, without waiting for the grace timer.
    const midRun = fakeSender(1)
    host.start(midRun.sender, { requestId: 'agentrun_6', prompt: 'hi', vaultRoot: '/vault' })
    expect(await host.claimPaths(midRun.sender, { requestId: 'agentrun_6', paths: ['task/task_a.toml'] })).toEqual({ ok: true })
    midRun.close()
    expect(at(runs, 0).aborted).toBe(true)
    expect(host.holdsPath('/vault', 'task/task_a.toml')).toBe(true)
    at(runs, 0).finish(1)
    await vi.waitFor(() => expect(logged).toHaveLength(1), { timeout: 1_000 })
    expect(commits).toEqual([expect.objectContaining({ root: '/vault', paths: ['task/task_a.toml'] })])
    expect(logged[0]).toMatchObject({ runId: 'agentrun_6', status: 'aborted', error: sandboxAgentWindowClosedReason, files: [{ path: 'task/task_a.toml' }], commit: { shortRevision: 'feedbee' } })
    expect(host.holdsPath('/vault', 'task/task_a.toml')).toBe(false)
    await expect(host.finishRun(midRun.sender, 'agentrun_6')).resolves.toBeNull()
    // Closed after the child exited, before the window finished it: it finishes now, as the run ended.
    const afterExit = fakeSender(2)
    host.start(afterExit.sender, { requestId: 'agentrun_7', prompt: 'hi', vaultRoot: '/vault' })
    expect(await host.claimPaths(afterExit.sender, { requestId: 'agentrun_7', paths: ['task/task_b.toml'] })).toEqual({ ok: true })
    at(runs, 1).finish(0)
    afterExit.close()
    await vi.waitFor(() => expect(logged).toHaveLength(2), { timeout: 1_000 })
    expect(commits.at(-1)?.paths).toEqual(['task/task_b.toml'])
    expect(logged[1]).toMatchObject({ runId: 'agentrun_7', status: 'ok' })
    expect(at(logged, 1).error).toBeUndefined()
    expect(commits).toHaveLength(2)
  })

  it('quitting stops every run ("app quit") and finishes each before the app exits, though no window finishes it', async () => {
    const { recorder, commits, logged } = recorderFor()
    const { host, runs } = hostWith({ recorder })
    const window = fakeSender(1)
    host.start(window.sender, { requestId: 'agentrun_8', prompt: 'hi', vaultRoot: '/vault' })
    expect(await host.claimPaths(window.sender, { requestId: 'agentrun_8', paths: ['task/task_a.toml'] })).toEqual({ ok: true })
    // Exited before the quit, its window not yet finished with it: the quit finishes it as it ended.
    host.start(window.sender, { requestId: 'agentrun_9', prompt: 'hi', vaultRoot: '/vault' })
    at(runs, 1).finish(0)
    let quitDone = false
    const quit = host.quitRuns().then(() => { quitDone = true })
    expect(at(runs, 0).aborted).toBe(true)
    await Promise.resolve()
    expect(quitDone).toBe(false)
    at(runs, 0).finish(null)
    await quit
    expect(commits).toEqual([expect.objectContaining({ root: '/vault', paths: ['task/task_a.toml'] })])
    expect(logged.map(({ runId, status, error }) => ({ runId, status, error }))).toEqual(expect.arrayContaining([
      { runId: 'agentrun_8', status: 'aborted', error: sandboxAgentAppQuitReason },
      { runId: 'agentrun_9', status: 'ok', error: undefined },
    ]))
    expect(logged).toHaveLength(2)
    expect(host.holdsPath('/vault', 'task/task_a.toml')).toBe(false)
    expect(recorder.unfinishedHolds().size).toBe(0)
  })

  it('a run whose child did not stop after its abort finishes aborted, saying so', async () => {
    const { recorder, logged } = recorderFor()
    const { host, runs } = hostWith({ recorder })
    const window = fakeSender(1)
    host.start(window.sender, { requestId: 'agentrun_10', prompt: 'hi', vaultRoot: '/vault' })
    expect(host.abort(window.sender, 'agentrun_10')).toEqual({ ok: true })
    // The broker SIGKILLed it at its kill deadline and ended the run.
    at(runs, 0).finish(null, { didNotStop: true })
    await host.finishRun(window.sender, 'agentrun_10')
    expect(logged[0]).toMatchObject({ runId: 'agentrun_10', status: 'aborted', error: sandboxAgentDidNotStopReason })
  })
})

describe('sandbox agent host: runtime status', () => {
  it('reports whether the runtime is installed and the helper is present (Settings -> Components installs it)', () => {
    const { host, setInstalled } = hostWith()
    setInstalled(false)
    expect(host.runtimeStatus()).toEqual({ state: 'not-installed', pythonVersion: '3.13.15', packages: ['numpy==2'], helperAvailable: true })
    setInstalled(true)
    expect(host.runtimeStatus()).toMatchObject({ state: 'installed', packages: ['numpy==2'] })
  })

  it('reports unsupported architectures', () => {
    const { host } = hostWith({ arch: null })
    expect(host.runtimeStatus().state).toBe('unsupported')
  })
})
