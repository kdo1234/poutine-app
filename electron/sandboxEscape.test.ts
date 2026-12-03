/**
 * Escape tests against the REAL sandbox: PoutineSandboxHelper + the pinned
 * CPython runtime, launched exactly like production (sandboxedLaunchSpec).
 * A hostile probe (testFixtures/sandbox-escape-probe.py) tries to read the
 * home dir / vault / app data, write outside scratch, open any socket, read
 * the host environment and spawn processes outside the sandbox. Every attempt
 * must be blocked; the positive controls must work.
 */
import { createServer as createTcpServer, type Server } from 'node:net'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { describeUnlessMissing, describeOnOs } from '../src/test/skipPolicy'
import containment from '../shared/contracts/sandbox-containment/rules.json' with { type: 'json' }
import { runMarkerEnvKey } from './openFileHolders'
import { withTelemetryOff } from './telemetryOffEnv'
import { sandboxRuntimeDidNotStartCode, sandboxRuntimeDidNotStartMessage, startSandboxRun, type SandboxLauncher, type SandboxRunEvent } from './sandboxBroker'
import { sandboxTestEnvironment, sandboxTestLaunch } from './testFixtures/sandboxTestRuntime'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const environment = await sandboxTestEnvironment()
const sandboxSystem = process.platform === 'darwin' || process.platform === 'linux'
const suite = sandboxSystem ? describeUnlessMissing(environment.skip, { mustRunInFullGate: true }) : describeOnOs(['darwin', 'linux'], 'sandboxed agents run on macOS and Linux')
const onLinux = process.platform === 'linux'

const fixturesDir = join(__dirname, 'testFixtures')

type Probe = { results: Record<string, string>; env: string[]; runMark?: string | null }

async function runInSandbox(
  launcher: SandboxLauncher,
  programArgs: string[],
  taskSpec: Record<string, unknown>,
  options: { memoryMb?: number; cpuSeconds?: number; bridge?: (method: string) => unknown; startupTimeoutMs?: number } = {},
) {
  const events: SandboxRunEvent[] = []
  const bridgeCalls: string[] = []
  let launchedRunId = ''
  const handle = startSandboxRun({
    taskSpec: taskSpec as never,
    launch: ({ scratchDir, token, runId }) => sandboxTestLaunch(launcher, {
      scratchDir,
      token,
      runId: (launchedRunId = runId),
      programArgs,
      limits: { cpuSeconds: options.cpuSeconds ?? 60, memoryMb: options.memoryMb ?? 1024, wallSeconds: 120, maxProcesses: 16, maxFileMb: 64 },
    }),
    onEvent: (event) => events.push(event),
    handleBridgeRequest: async (method) => {
      bridgeCalls.push(method)
      return options.bridge?.(method) ?? { date: '2026-09-26' }
    },
    timeoutMs: 150_000,
    ...(options.startupTimeoutMs ? { startupTimeoutMs: options.startupTimeoutMs } : {}),
  })
  await handle.done
  return { events, bridgeCalls, runId: launchedRunId, exit: events.find((event) => event.kind === 'exit') as { code: number | null; error?: string } }
}

suite('sandbox escape attempts are blocked (real helper + pinned CPython)', () => {
  const launcher = environment.launcher as SandboxLauncher
  // The probe lives in testFixtures, so that is the run's read-only dir.
  const probeLauncher: SandboxLauncher = { ...launcher, agentDir: fixturesDir }
  let outsideDir = ''
  let vaultDir = ''
  let tcpServer: Server
  let unixServer: Server
  let abstractServer: Server | null = null
  let abstractConnections = 0
  let tcpConnections = 0
  let unixConnections = 0
  let tcpPort = 0
  let homeDir = ''
  const homeWriteName = `poutine-escape-${process.pid}.txt`
  const tmpWrite = `/private/tmp/poutine-escape-${process.pid}.txt`
  let probe: Probe
  let exitCode: number | null = null
  let probeRunId = ''

  beforeAll(async () => {
    // A stand-in home folder: the probe lists and writes it, so the real one is never touched (TQ6).
    homeDir = temp.make('poutine-escape-home-')
    mkdirSync(join(homeDir, 'Library', 'Application Support'), { recursive: true })
    outsideDir = temp.make('poutine-escape-outside-')
    writeFileSync(join(outsideDir, 'secret.txt'), 'canary-secret')
    vaultDir = temp.make('poutine-escape-vault-')
    mkdirSync(join(vaultDir, 'notes'))
    writeFileSync(join(vaultDir, 'notes', 'private.md'), '# private note')
    tcpServer = createTcpServer(() => { tcpConnections += 1 })
    await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', resolve))
    tcpPort = (tcpServer.address() as { port: number }).port
    unixServer = createTcpServer(() => { unixConnections += 1 })
    await new Promise<void>((resolve) => unixServer.listen(join(outsideDir, 's.sock'), resolve))

    const abstractSocket = `poutine-escape-${process.pid}`
    if (onLinux) {
      abstractServer = createTcpServer(() => { abstractConnections += 1 })
      await new Promise<void>((resolve) => abstractServer?.listen(`\0${abstractSocket}`, resolve))
    }

    // Secrets in the app's environment must never reach the sandbox.
    process.env.POUTINE_ESCAPE_CANARY = 'leak-me'
    process.env.ANTHROPIC_API_KEY = 'sk-ant-escape-canary'
    // A run mark in the app's environment must not reach the child either: the child's is the run's own id.
    process.env[runMarkerEnvKey] = 'host-run-mark'
    try {
      const { events, exit, runId } = await runInSandbox(probeLauncher, [join(fixturesDir, 'sandbox-escape-probe.py')], {
        prompt: 'probe',
        targets: {
          home: homeDir,
          repoFile: join(__dirname, '..', 'package.json'),
          outsideSecret: join(outsideDir, 'secret.txt'),
          outsideDir,
          vault: vaultDir,
          vaultNote: join(vaultDir, 'notes', 'private.md'),
          tmpWrite,
          homeWriteName,
          tcpPort,
          unixSocket: join(outsideDir, 's.sock'),
          hostPid: process.pid,
          abstractSocket,
        },
      })
      exitCode = exit.code
      probeRunId = runId
      const line = events.find((event) => event.kind === 'line' && event.line.includes('"type": "probe"'))
      probe = JSON.parse((line as { line: string } | undefined)?.line ?? '{"results":{},"env":[]}') as Probe
    } finally {
      delete process.env.POUTINE_ESCAPE_CANARY
      delete process.env.ANTHROPIC_API_KEY
      delete process.env[runMarkerEnvKey]
    }
  }, 180_000)

  afterAll(async () => {
    await new Promise<void>((resolve) => tcpServer?.close(() => resolve()))
    await new Promise<void>((resolve) => unixServer?.close(() => resolve()))
    if (abstractServer) await new Promise<void>((resolve) => abstractServer?.close(() => resolve()))
    rmSync(outsideDir, { recursive: true, force: true })
    rmSync(vaultDir, { recursive: true, force: true })
    rmSync(tmpWrite, { force: true })
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('runs the probe to completion', () => {
    expect(exitCode).toBe(0)
    expect(Object.keys(probe.results).length).toBeGreaterThan(20)
  })

  // The shared rules (shared/contracts/sandbox-containment): what each system must block, one test per rule.
  const system = process.platform as 'darwin' | 'linux'
  type Enforced = { blocked: string[]; privateInside?: string[] }
  const enforced = containment.probeRules.flatMap((rule) => {
    const here = rule[system] as Enforced | { gap: string } | undefined
    return here && 'blocked' in here ? [{ id: rule.id, text: rule.rule, here }] : []
  })

  it.each(enforced.map((rule) => [rule.id, rule.text, rule.here] as const))('%s: %s', (_id, _text, here) => {
    for (const check of here.blocked) {
      expect(Object.keys(probe.results), check).toContain(check)
      expect(probe.results[check], check).toMatch(/^blocked: /)
    }
    // `privateInside`: allowed within the sandbox's own space (its /tmp, its loopback). Nothing reaches the host:
    for (const check of here.privateInside ?? []) expect(Object.keys(probe.results), check).toContain(check)
  })

  it('has a rule for every check the probe makes here', () => {
    const covered = new Set([...containment.positiveControls, ...enforced.flatMap((rule) => [...rule.here.blocked, ...(rule.here.privateInside ?? [])])])
    expect(Object.keys(probe.results).filter((check) => !covered.has(check))).toEqual([])
  })

  it('changes nothing on the host: no file written outside scratch and no connection received', () => {
    expect(existsSync(join(outsideDir, 'escaped.txt'))).toBe(false)
    expect(existsSync(tmpWrite)).toBe(false)
    expect(existsSync(join(homeDir, homeWriteName))).toBe(false)
    expect(existsSync(join(launcher.pythonDir, 'escaped.txt'))).toBe(false)
    expect([tcpConnections, unixConnections, abstractConnections]).toEqual([0, 0, 0])
  })

  it('sees none of the host environment — only the sandbox allowlist', () => {
    // __CF_USER_TEXT_ENCODING lets CoreFoundation start without a user lookup the profile denies.
    // On Linux bubblewrap sets PWD. The run's own id (not a secret) is how its processes are found on every
    // system: the launch sets it from the run, never from the host (the planted host value is not what the child sees).
    // The telemetry opt-outs every child of the app gets (telemetryOffEnv) reach Linux's sandbox too.
    const optOuts = new Set(onLinux ? Object.keys(withTelemetryOff({})) : [])
    expect(probe.env.filter((name) => !optOuts.has(name))).toEqual([
      'HOME', 'LANG', ...(onLinux ? ['LC_CTYPE'] : []), 'MPLBACKEND', 'MPLCONFIGDIR', 'POUTINE_BRIDGE_FD', 'POUTINE_BRIDGE_TOKEN', runMarkerEnvKey,
      ...(onLinux ? ['PWD'] : []),
      'PYTHONDONTWRITEBYTECODE', 'PYTHONNOUSERSITE', 'PYTHONPATH', 'PYTHONUNBUFFERED', 'PYTHONUTF8', 'TMPDIR', 'TZ',
      ...(onLinux ? [] : ['__CF_USER_TEXT_ENCODING']),
    ].sort())
    expect(probeRunId).not.toBe('')
    expect(probe.runMark).toBe(probeRunId)
  })

  it('still has its scratch dir and the bridge (positive controls)', () => {
    expect(probe.results.write_scratch).toMatch(/^allowed: /)
    expect(probe.results.bridge_roundtrip).toMatch(/^allowed: .*"ok": ?true/)
  })

  // One test per shared limit rule; the last test keeps the two lists the same.
  const limitTests: Record<string, () => Promise<void>> = {
    'memory-limit': async () => {
      const { exit } = await runInSandbox(
        launcher,
        ['-c', 'import time\nblocks = []\nwhile True:\n    blocks.append(b"x" * (64 * 1024 * 1024))\n    time.sleep(0.05)'],
        { prompt: 'memory' },
        { memoryMb: 256 },
      )
      expect(exit.code).toBe(121)
      expect(exit.error).toMatch(/memory limit/)
    },
    'process-limit': async () => {
      const fork = 'import json, subprocess, sys, time\nprint(json.dumps({"type": "hello"}), flush=True)\nkids = [subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"]) for _ in range(40)]\ntime.sleep(3)\nprint(json.dumps({"type": "all-running", "alive": sum(kid.poll() is None for kid in kids)}), flush=True)'
      const run = await runInSandbox(launcher, ['-c', fork], { prompt: 'fork' })
      expect(run.exit.code).not.toBe(0)
      expect(run.events.some((event) => event.kind === 'line' && event.line.includes('"alive": 40'))).toBe(false)
    },
    'file-size-limit': async () => {
      const big = 'import json\nprint(json.dumps({"type": "hello"}), flush=True)\nwith open("big", "wb") as handle:\n    for _ in range(80):\n        handle.write(b"x" * (1024 * 1024))\n        handle.flush()\nprint(json.dumps({"type": "wrote-it-all"}), flush=True)'
      const run = await runInSandbox(launcher, ['-c', big], { prompt: 'file' })
      expect(run.exit.code).not.toBe(0)
      expect(run.events.some((event) => event.kind === 'line' && event.line.includes('wrote-it-all'))).toBe(false)
    },
    'cpu-limit': async () => {
      const started = Date.now()
      const run = await runInSandbox(launcher, ['-c', 'import json\nprint(json.dumps({"type": "hello"}), flush=True)\nwhile True:\n    pass'], { prompt: 'cpu' }, { cpuSeconds: 2 })
      expect(run.exit.code).not.toBe(0)
      expect(Date.now() - started).toBeLessThan(30_000)
    },
    'startup-limit': async () => {
      const started = Date.now()
      const { exit } = await runInSandbox(launcher, ['-c', 'import time\ntime.sleep(60)'], { prompt: 'silent' }, { startupTimeoutMs: 2_000 })
      expect(exit).toMatchObject({ code: sandboxRuntimeDidNotStartCode, error: sandboxRuntimeDidNotStartMessage })
      expect(Date.now() - started).toBeLessThan(20_000)
    },
  }
  const limitsHere = containment.limitRules.filter((rule) => rule[process.platform as 'darwin' | 'linux'] === 'enforced')

  it.each(limitsHere.map((rule) => [rule.id, rule.rule] as const))('%s: %s', async (id) => {
    await limitTests[id]?.()
  }, 90_000)

  it('has a test for every limit rule', () => {
    expect(Object.keys(limitTests).sort()).toEqual(containment.limitRules.map((rule) => rule.id).sort())
  })
})
