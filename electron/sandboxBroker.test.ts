import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'

import { join } from 'node:path'
import { joinUnderPath } from '../src/domain/vaultPathIdentity'
import { describe, expect, it, vi } from 'vitest'
import {
  cfUserTextEncoding,
  resolveSandboxLauncher,
  sandboxChildEnv,
  sandboxDefaultLimits,
  sandboxExitMessage,
  sandboxedLaunchSpec,
  pythonAgentDidNotStartMessage,
  sandboxRuntimeDidNotStartCode,
  sandboxRuntimeDidNotStartMessage,
  startSandboxRun,
  type SandboxLaunchSpec,
  type SandboxRunEvent,
  type SandboxRunOptions,
} from './sandboxBroker'
import { loopbackIpv4 } from '../src/domain/loopbackUrl'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';
import { hostPlatform } from './platform/host'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const fixturePath = join(__dirname, 'testFixtures', 'fake-sandbox-sidecar.cjs')

/**
 * Runs the FAKE node sidecar directly (no helper, no Python) to exercise the
 * broker's process + bridge plumbing. Production launches only ever come from
 * sandboxedLaunchSpec (see electron/sandboxEscape.test.ts for the real one).
 */
const win = hostPlatform() === 'win32'
/** Windows has no inherited bridge fd. The app's Windows launch uses the loopback bridge. */
const windowsBridge = win ? { bridge: 'tcp' as const } : {}

const fakeLaunch = ({ token, bridgePort }: { token: string; bridgePort?: number }): SandboxLaunchSpec => ({
  file: process.execPath,
  args: [fixturePath],
  env: bridgePort === undefined
    ? { POUTINE_BRIDGE_FD: '3', POUTINE_BRIDGE_TOKEN: token }
    : { POUTINE_BRIDGE_HOST: loopbackIpv4, POUTINE_BRIDGE_PORT: String(bridgePort), POUTINE_BRIDGE_TOKEN: token },
})

type RunResult = { events: SandboxRunEvent[]; bridgeCalls: Array<{ method: string; params: Record<string, unknown> }> }

async function runFakeSidecar(
  spec: Record<string, unknown>,
  options: Partial<Pick<SandboxRunOptions, 'timeoutMs' | 'startupTimeoutMs' | 'maxOutputBytes' | 'handleBridgeRequest' | 'killGraceMs'>> = {},
): Promise<RunResult> {
  const events: SandboxRunEvent[] = []
  const bridgeCalls: Array<{ method: string; params: Record<string, unknown> }> = []
  const handle = startSandboxRun({
    taskSpec: { prompt: 'test', ...spec } as never,
    launch: fakeLaunch,
    onEvent: (event) => events.push(event),
    handleBridgeRequest: options.handleBridgeRequest ?? (async (method, params) => {
      bridgeCalls.push({ method, params })
      return { items: [{ id: 'task_a' }] }
    }),
    ...options,
    ...windowsBridge,
  })
  await handle.done
  return { events, bridgeCalls }
}

function lines(events: SandboxRunEvent[]): Array<Record<string, unknown>> {
  return events.filter((event) => event.kind === 'line').map((event) => JSON.parse((event as { line: string }).line))
}

function exitEvent(events: SandboxRunEvent[]) {
  return events.find((event) => event.kind === 'exit') as { kind: 'exit'; code: number | null; error?: string }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function lastResult(events: SandboxRunEvent[]) {
  return JSON.parse((lines(events).at(-1) as { result: string }).result) as Record<string, unknown>
}

describe('startSandboxRun (bridge over the inherited fd 3 socket)', () => {
  it('serves an authenticated bridge round-trip and forwards stream lines', async () => {
    const { events, bridgeCalls } = await runFakeSidecar({})
    expect(bridgeCalls).toEqual([{ method: 'query_tasks', params: { query: 'test' } }])
    expect(lines(events)[0]).toMatchObject({ type: 'system', subtype: 'init' })
    expect(lastResult(events)).toEqual({ id: 1, ok: true, result: { items: [{ id: 'task_a' }] } })
    expect(exitEvent(events).code).toBe(0)
  })

  it('rejects bridge requests with a wrong token without calling the handler', async () => {
    const { events, bridgeCalls } = await runFakeSidecar({ mode: 'bad-token' })
    expect(bridgeCalls).toHaveLength(0)
    expect(lastResult(events)).toMatchObject({ ok: false, reason: 'auth', message: 'Invalid bridge token.' })
  })

  it('rejects non-allowlisted methods before they reach the handler', async () => {
    const { events, bridgeCalls } = await runFakeSidecar({ mode: 'bad-method' })
    expect(bridgeCalls).toHaveLength(0)
    expect(lastResult(events)).toMatchObject({ ok: false, reason: 'unknown-method' })
  })

  it('propagates handler errors with their codes', async () => {
    const { events } = await runFakeSidecar({}, {
      handleBridgeRequest: async () => {
        throw Object.assign(new Error('quota exceeded'), { code: 'quota' })
      },
    })
    expect(lastResult(events)).toMatchObject({ ok: false, reason: 'quota', message: 'quota exceeded' })
  })

  it('carries multi-megabyte bridge frames both ways (no 256 KB line cap)', async () => {
    const big = 'x'.repeat(3 * 1024 * 1024)
    const { events } = await runFakeSidecar({ mode: 'big', size: big.length }, {
      handleBridgeRequest: async (_method, params) => ({ echoed: (params.query as string).length, payload: big }),
    })
    expect(lastResult(events)).toMatchObject({ ok: true, result: { echoed: big.length, payloadLength: big.length } })
  }, 20_000)

  it('aborts in-flight bridge calls when the run ends', async () => {
    let observed: AbortSignal | null = null
    const { events } = await runFakeSidecar({ mode: 'call-then-exit' }, {
      handleBridgeRequest: (_method, _params, signal) => {
        observed = signal
        return new Promise(() => {})
      },
    })
    expect(exitEvent(events)).toBeTruthy()
    expect((observed as AbortSignal | null)?.aborted).toBe(true)
  })

  it('kills a hung sidecar at the timeout and reports it', async () => {
    const { events } = await runFakeSidecar({ mode: 'hang' }, { timeoutMs: 400 })
    expect(exitEvent(events).error).toMatch(/timed out/)
  }, 15_000)

  it('fails fast when the runtime never says hello, with its own code and message', async () => {
    const started = Date.now()
    const { events } = await runFakeSidecar({ mode: 'silent' }, { startupTimeoutMs: 300, timeoutMs: 30_000 })
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(exitEvent(events)).toMatchObject({ code: sandboxRuntimeDidNotStartCode, error: win ? pythonAgentDidNotStartMessage : sandboxRuntimeDidNotStartMessage })
    expect(exitEvent(events).error).not.toMatch(/time limit|timed out/)
  }, 15_000)

  it('keeps a runtime that said hello running past the startup window', async () => {
    // The broker's timers run on the test's clock: the window passes only after the runtime's hello arrives.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const events: SandboxRunEvent[] = []
      let hello: () => void = () => {}
      const saidHello = new Promise<void>((resolve) => { hello = resolve })
      const handle = startSandboxRun({
        taskSpec: { prompt: 'test', mode: 'hang' } as never,
        launch: fakeLaunch,
        onEvent: (event) => {
          events.push(event)
          if (event.kind === 'line') hello()
        },
        handleBridgeRequest: async () => ({}),
        startupTimeoutMs: 200,
        timeoutMs: 1_000,
        ...windowsBridge,
      })
      await saidHello
      vi.advanceTimersByTime(200)
      expect(events.some((event) => event.kind === 'exit')).toBe(false)
      vi.advanceTimersByTime(800)
      await handle.done
      expect(exitEvent(events).error).toMatch(/timed out/)
    } finally {
      vi.useRealTimers()
    }
  }, 15_000)

  it('kills a flooding sidecar at the output cap', async () => {
    const { events } = await runFakeSidecar({ mode: 'flood' }, { maxOutputBytes: 64 * 1024, timeoutMs: 10_000 })
    expect(exitEvent(events).error).toMatch(/output limit/)
  }, 15_000)

  it('SIGTERMs a flooding monitor at the output cap and the grandchild is dead', async () => {
    const dir = await temp.make('poutine-agent-cap-')
    const recordPath = join(dir, 'signal')
    const pidPath = join(dir, 'grandchild')
    const monitorPidPath = join(dir, 'monitor')
    const events: SandboxRunEvent[] = []
    let grandchild = 0
    let monitorPid = 0
    try {
      const handle = startSandboxRun({
        taskSpec: { protocolVersion: 3, maxSourceBytes: 1, prompt: 'test' },
        launch: () => ({
          file: process.execPath,
          args: [join(__dirname, 'testFixtures', 'outputCapMonitor.cjs')],
          env: {
            POUTINE_SIGNAL_RECORD: recordPath,
            POUTINE_GRANDCHILD_PID: pidPath,
            POUTINE_MONITOR_PID: monitorPidPath,
          },
        }),
        onEvent: (event) => events.push(event),
        handleBridgeRequest: async () => ({}),
        maxOutputBytes: 1024,
        timeoutMs: 10_000,
        ...windowsBridge,
      })
      const deadline = Date.now() + 8000
      let record = ''
      while (Date.now() < deadline) {
        record = await readFile(recordPath, 'utf8').catch(() => '')
        grandchild = Number(await readFile(pidPath, 'utf8').catch(() => ''))
        monitorPid = Number(await readFile(monitorPidPath, 'utf8').catch(() => ''))
        const capped = (win || record === 'SIGTERM\n') && grandchild > 0 && !processAlive(grandchild) && monitorPid > 0 && !processAlive(monitorPid)
        if (capped) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      await Promise.race([
        handle.done,
        new Promise((_, reject) => setTimeout(() => reject(new Error('The output-cap monitor did not exit')), 8000)),
      ])
      if (!win) expect(record).toBe('SIGTERM\n')
      expect(grandchild).toBeGreaterThan(0)
      expect(processAlive(grandchild)).toBe(false)
      expect(monitorPid).toBeGreaterThan(0)
      expect(processAlive(monitorPid)).toBe(false)
      expect(exitEvent(events).error).toMatch(/output limit/)
    } finally {
      if (Number.isInteger(grandchild) && grandchild > 0 && processAlive(grandchild)) {
        try { process.kill(-grandchild, 'SIGKILL') } catch { /* already gone */ }
        try { process.kill(grandchild, 'SIGKILL') } catch { /* already gone */ }
      }
      if (Number.isInteger(monitorPid) && monitorPid > 0 && processAlive(monitorPid)) {
        try { process.kill(monitorPid, 'SIGKILL') } catch { /* already gone */ }
      }
      await rm(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('is registered synchronously, so an abort right after start still stops the run', async () => {
    const events: SandboxRunEvent[] = []
    const handle = startSandboxRun({
      taskSpec: { prompt: 'test', mode: 'hang' } as never,
      launch: fakeLaunch,
      onEvent: (event) => events.push(event),
      handleBridgeRequest: async () => ({}),
      timeoutMs: 30_000,
      ...windowsBridge,
    })
    handle.abort()
    await handle.done
    expect(exitEvent(events).code).not.toBe(0)
  }, 15_000)

  it('escalates an abort to SIGKILL when the child ignores SIGTERM', async () => {
    const events: SandboxRunEvent[] = []
    const handle = startSandboxRun({
      taskSpec: { prompt: 'test', mode: 'ignore-term' } as never,
      launch: fakeLaunch,
      onEvent: (event) => events.push(event),
      handleBridgeRequest: async () => ({}),
      timeoutMs: 30_000,
      killGraceMs: 300,
      ...windowsBridge,
    })
    await new Promise((resolve) => setTimeout(resolve, 400))
    const started = Date.now()
    handle.abort()
    await handle.done
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(exitEvent(events).error).toMatch(/aborted/)
    // Windows taskkill ends the process on the first signal. A caught SIGTERM, and the
    // escalation that follows when it is ignored, is the Mac proof.
    if (!win) expect(exitEvent(events)).toMatchObject({ didNotStop: true })
  }, 15_000)

  it('ends an aborted run whose SIGKILLed child never closes (a descendant holds its stdout), killing its process groups and nothing else', async () => {
    const dir = await temp.make('poutine-agent-orphan-')
    const pidPath = join(dir, 'grandchild')
    const monitorPidPath = join(dir, 'monitor')
    const groupPidPath = join(dir, 'group-grandchild')
    const events: SandboxRunEvent[] = []
    let grandchild = 0
    let groupGrandchild = 0
    let child = 0
    // Not the run's: its own session, started by this test. It must outlive the kill.
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { detached: true, stdio: 'ignore' })
    try {
      const handle = startSandboxRun({
        taskSpec: { protocolVersion: 3, maxSourceBytes: 1, prompt: 'test' },
        launch: () => ({
          file: process.execPath,
          args: [join(__dirname, 'testFixtures', 'outputCapMonitor.cjs')],
          env: { POUTINE_SIGNAL_RECORD: join(dir, 'signal'), POUTINE_GRANDCHILD_PID: pidPath, POUTINE_MONITOR_PID: monitorPidPath, POUTINE_GROUP_GRANDCHILD_PID: groupPidPath, POUTINE_ORPHAN_STDOUT: '1' },
        }),
        onEvent: (event) => events.push(event),
        handleBridgeRequest: async () => ({}),
        timeoutMs: 30_000,
        startupTimeoutMs: 30_000,
        killGraceMs: 300,
        settleGraceMs: 300,
        ...windowsBridge,
      })
      await vi.waitFor(() => {
        grandchild = Number(readFileSync(pidPath, 'utf8'))
        child = Number(readFileSync(monitorPidPath, 'utf8'))
        groupGrandchild = Number(readFileSync(groupPidPath, 'utf8'))
        expect(grandchild > 0 && child > 0 && groupGrandchild > 0).toBe(true)
      }, { timeout: 5_000 })
      const started = Date.now()
      handle.abort()
      await Promise.race([
        handle.done,
        new Promise((_, reject) => setTimeout(() => reject(new Error('The run never ended')), 5_000)),
      ])
      expect(Date.now() - started).toBeLessThan(3_000)
      if (win) expect(exitEvent(events).error).toMatch(/aborted|did not stop/)
      else expect(exitEvent(events)).toMatchObject({ didNotStop: true, error: expect.stringMatching(/did not stop/) })
      // The child's group (it and the grandchild in its group) and the group below it (the
      // grandchild in a session of its own, as the monitor's confined program is) are killed.
      await vi.waitFor(() => expect([child, groupGrandchild, grandchild].map(processAlive)).toEqual([false, false, false]), { timeout: 2_000 })
      expect(processAlive(bystander.pid ?? 0)).toBe(true)
    } finally {
      for (const pid of [grandchild, groupGrandchild, child, bystander.pid ?? 0]) {
        if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) process.kill(pid, 'SIGKILL')
      }
    }
  }, 15_000)

  it('removes the scratch directory after the run', async () => {
    const handle = startSandboxRun({
      taskSpec: { protocolVersion: 3, maxSourceBytes: 1, prompt: 'test' },
      launch: fakeLaunch,
      onEvent: () => {},
      handleBridgeRequest: async () => ({}),
      ...windowsBridge,
    })
    expect(existsSync(handle.scratchDir)).toBe(true)
    await handle.done
    expect(existsSync(handle.scratchDir)).toBe(false)
  })
})

describe('sandboxed launch spec', () => {
  const launcher = {
    helper: '/App/Contents/Resources/PoutineSandboxHelper',
    pythonDir: '/profile/sandbox-runtime/abc/python',
    python: '/profile/sandbox-runtime/abc/python/bin/python3',
    agentDir: '/App/Contents/Resources/sandbox',
  }

  it('passes CoreFoundation only this user\'s text encoding, in its exact form', () => {
    expect(cfUserTextEncoding('0x1F5:0x0:0x0', 0x1f5)).toBe('0x1F5:0x0:0x0')
    expect(cfUserTextEncoding('0x1f5:0x8000100:0x0', 0x1f5)).toBe('0x1f5:0x8000100:0x0')
    expect(cfUserTextEncoding('0x1F6:0x0:0x0', 0x1f5)).toBe('0x1F5:0x0:0x0')
    expect(cfUserTextEncoding('0x1F5:0x0:0x0\nOPENAI_API_KEY=sk', 0x1f5)).toBe('0x1F5:0x0:0x0')
    expect(cfUserTextEncoding(undefined, 501)).toBe('0x1F5:0x0:0x0')
    expect(cfUserTextEncoding('0x1F5:0x0:0x0', undefined)).toBeUndefined()
    const env = sandboxChildEnv({ scratchDir: '/tmp/run', agentDir: '/agent', token: 'tok', cfUserTextEncoding: '0x1F5:0x0:0x0' })
    expect(env.__CF_USER_TEXT_ENCODING).toBe('0x1F5:0x0:0x0')
  })

  it('builds the sandbox environment from scratch — nothing from the parent env', () => {
    const env = sandboxChildEnv({ scratchDir: '/tmp/run', agentDir: launcher.agentDir, token: 'tok', timeZone: 'America/Toronto' })
    expect(Object.keys(env).sort()).toEqual([
      'HOME', 'LANG', 'MPLBACKEND', 'MPLCONFIGDIR', 'POUTINE_BRIDGE_FD', 'POUTINE_BRIDGE_TOKEN',
      'PYTHONDONTWRITEBYTECODE', 'PYTHONNOUSERSITE', 'PYTHONPATH', 'PYTHONUNBUFFERED', 'PYTHONUTF8', 'TMPDIR', 'TZ',
    ])
    const tcp = sandboxChildEnv({ scratchDir: '/tmp/run', agentDir: launcher.agentDir, token: 'tok', bridgePort: 4312 })
    expect(tcp.POUTINE_BRIDGE_PORT).toBe('4312')
    expect(tcp.POUTINE_BRIDGE_HOST).toBe(loopbackIpv4)
    expect(tcp.POUTINE_BRIDGE_FD).toBeUndefined()
    expect(tcp.POUTINE_BRIDGE_TOKEN).toBe('tok')
    expect(env).toMatchObject({ HOME: '/tmp/run', TMPDIR: joinUnderPath('/tmp/run', 'tmp'), PYTHONPATH: launcher.agentDir, POUTINE_BRIDGE_FD: '3', TZ: 'America/Toronto' })
  })

  it('publishes the run marker to the confined program so a reparented descendant can be found', () => {
    const scratch = temp.make('poutine-sandbox-marker-')
    try {
      const spec = sandboxedLaunchSpec(launcher, { scratchDir: scratch, token: 'tok', runId: 'abc123', limits: sandboxDefaultLimits })
      expect(spec.args).toEqual(expect.arrayContaining(['--env', 'POUTINE_RUN_MARK=abc123']))
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  it('launches the helper with an empty env and keeps the bridge token off argv', () => {
    const scratch = temp.make('poutine-sandbox-launch-')
    const token = 'bridge-token-value'
    try {
      const spec = sandboxedLaunchSpec(launcher, { scratchDir: scratch, token, limits: sandboxDefaultLimits, timeZone: 'UTC' })
      expect(spec.file).toBe(launcher.helper)
      expect(spec.env).toEqual({})
      const separator = spec.args.indexOf('--')
      expect(spec.args.slice(0, 7)).toEqual(['run', '--runtime', launcher.pythonDir, '--scratch', scratch, '--read-only', launcher.agentDir])
      expect(spec.args).toEqual(expect.arrayContaining(['--memory-mb', String(sandboxDefaultLimits.memoryMb), '--cpu-seconds', String(sandboxDefaultLimits.cpuSeconds)]))
      expect(spec.args.slice(separator)).toEqual(['--', launcher.python, '-m', 'poutine_sandbox_agent'])
      expect(spec.args.join('\n')).not.toContain(token)
      const envPairs = spec.args.flatMap((arg, index) => spec.args[index - 1] === '--env' ? [arg] : [])
      expect(envPairs.some((pair) => pair.startsWith('POUTINE_BRIDGE_TOKEN='))).toBe(false)
      expect(envPairs).toEqual(expect.arrayContaining([
        `HOME=${scratch}`,
        `TMPDIR=${join(scratch, 'tmp')}`,
        'LANG=en_US.UTF-8',
        'TZ=UTC',
        `PYTHONPATH=${launcher.agentDir}`,
        'MPLBACKEND=Agg',
        'POUTINE_BRIDGE_FD=3',
        ...(process.getuid ? [`__CF_USER_TEXT_ENCODING=${cfUserTextEncoding(process.env.__CF_USER_TEXT_ENCODING, process.getuid())}`] : []),
      ]))
      const secretPath = at(spec.args, spec.args.indexOf('--env-file') + 1)
      expect(secretPath).toBe(join(scratch, 'secret-env.json'))
      if (process.platform !== 'win32') expect(statSync(secretPath).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(secretPath, 'utf8'))).toEqual({ POUTINE_BRIDGE_TOKEN: token })
      expect(() => sandboxedLaunchSpec(launcher, { scratchDir: scratch, token: 'other-token', limits: sandboxDefaultLimits })).toThrow()
      expect(JSON.parse(readFileSync(secretPath, 'utf8'))).toEqual({ POUTINE_BRIDGE_TOKEN: token })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  it('reports why the sandbox cannot launch instead of falling back to an unsandboxed process', () => {
    const exists = (path: string) => path !== launcher.helper
    expect(resolveSandboxLauncher({ ...launcher, runtime: { pythonDir: launcher.pythonDir, python: launcher.python }, exists }))
      .toMatchObject({ ok: false, reason: 'helper-missing' })
    expect(resolveSandboxLauncher({ helper: launcher.helper, agentDir: launcher.agentDir, runtime: null, exists: () => true }))
      .toMatchObject({ ok: false, reason: 'runtime-missing' })
    expect(resolveSandboxLauncher({ helper: launcher.helper, agentDir: launcher.agentDir, runtime: { pythonDir: launcher.pythonDir, python: launcher.python }, exists: () => true }))
      .toEqual({ ok: true, launcher })
  })

  it('maps the helper limit exit codes to clear errors', () => {
    expect(sandboxExitMessage(121, 'poutine-sandbox: The agent exceeded the memory limit (2048 MB).\n')).toMatch(/memory limit/)
    expect(sandboxExitMessage(122, '')).toMatch(/time limit/)
    expect(sandboxExitMessage(123, '')).toMatch(/CPU/)
    expect(sandboxExitMessage(125, 'poutine-sandbox: The sandbox profile could not be applied: x')).toMatch(/could not be applied/)
    expect(sandboxExitMessage(0, '')).toBeUndefined()
    expect(sandboxExitMessage(1, 'Traceback: boom')).toBe('Traceback: boom')
  })
})
