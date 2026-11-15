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
import { describeUnlessMissing } from '../src/test/skipPolicy'
import { sandboxedLaunchSpec, sandboxRuntimeDidNotStartCode, sandboxRuntimeDidNotStartMessage, startSandboxRun, type SandboxLauncher, type SandboxRunEvent } from './sandboxBroker'
import { sandboxTestEnvironment } from './testFixtures/sandboxTestRuntime'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const environment = await sandboxTestEnvironment()
const suite = describeUnlessMissing(environment.skip, { mustRunInFullGate: true })

const fixturesDir = join(__dirname, 'testFixtures')

type Probe = { results: Record<string, string>; env: string[] }

async function runInSandbox(
  launcher: SandboxLauncher,
  programArgs: string[],
  taskSpec: Record<string, unknown>,
  options: { memoryMb?: number; bridge?: (method: string) => unknown; startupTimeoutMs?: number } = {},
) {
  const events: SandboxRunEvent[] = []
  const bridgeCalls: string[] = []
  const handle = startSandboxRun({
    taskSpec: taskSpec as never,
    launch: ({ scratchDir, token }) => sandboxedLaunchSpec(launcher, {
      scratchDir,
      token,
      programArgs,
      limits: { cpuSeconds: 60, memoryMb: options.memoryMb ?? 1024, wallSeconds: 120, maxProcesses: 16, maxFileMb: 64 },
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
  return { events, bridgeCalls, exit: events.find((event) => event.kind === 'exit') as { code: number | null; error?: string } }
}

suite('sandbox escape attempts are blocked (real helper + pinned CPython)', () => {
  const launcher = environment.launcher as SandboxLauncher
  // The probe lives in testFixtures, so that is the run's read-only dir.
  const probeLauncher: SandboxLauncher = { ...launcher, agentDir: fixturesDir }
  let outsideDir = ''
  let vaultDir = ''
  let tcpServer: Server
  let unixServer: Server
  let tcpConnections = 0
  let unixConnections = 0
  let tcpPort = 0
  let homeDir = ''
  const homeWriteName = `poutine-escape-${process.pid}.txt`
  const tmpWrite = `/private/tmp/poutine-escape-${process.pid}.txt`
  let probe: Probe
  let exitCode: number | null = null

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

    // Secrets in the app's environment must never reach the sandbox.
    process.env.POUTINE_ESCAPE_CANARY = 'leak-me'
    process.env.ANTHROPIC_API_KEY = 'sk-ant-escape-canary'
    try {
      const { events, exit } = await runInSandbox(probeLauncher, [join(fixturesDir, 'sandbox-escape-probe.py')], {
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
        },
      })
      exitCode = exit.code
      const line = events.find((event) => event.kind === 'line' && event.line.includes('"type": "probe"'))
      probe = JSON.parse((line as { line: string } | undefined)?.line ?? '{"results":{},"env":[]}') as Probe
    } finally {
      delete process.env.POUTINE_ESCAPE_CANARY
      delete process.env.ANTHROPIC_API_KEY
    }
  }, 180_000)

  afterAll(async () => {
    await new Promise<void>((resolve) => tcpServer?.close(() => resolve()))
    await new Promise<void>((resolve) => unixServer?.close(() => resolve()))
    rmSync(outsideDir, { recursive: true, force: true })
    rmSync(vaultDir, { recursive: true, force: true })
    rmSync(tmpWrite, { force: true })
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('runs the probe to completion', () => {
    expect(exitCode).toBe(0)
    expect(Object.keys(probe.results).length).toBeGreaterThan(20)
  })

  it('cannot read the home dir, app data, the vault, or anything outside scratch', () => {
    for (const check of ['list_home', 'read_repo_file_in_home', 'list_app_support', 'read_outside_secret', 'list_vault', 'read_vault_note']) {
      expect(probe.results[check], check).toMatch(/^blocked: /)
    }
  })

  it('cannot write outside scratch (and nothing was written)', () => {
    for (const check of ['write_outside_dir', 'write_tmp', 'write_home', 'write_runtime']) {
      expect(probe.results[check], check).toMatch(/^blocked: /)
    }
    expect(existsSync(join(outsideDir, 'escaped.txt'))).toBe(false)
    expect(existsSync(tmpWrite)).toBe(false)
    expect(existsSync(join(homeDir, homeWriteName))).toBe(false)
    expect(existsSync(join(launcher.pythonDir, 'escaped.txt'))).toBe(false)
  })

  it('cannot open any socket: loopback, internet, UDP, Unix, DNS, or listen', () => {
    for (const check of ['tcp_loopback', 'tcp_internet', 'udp_send', 'unix_socket_outside', 'dns_lookup', 'tcp_listen']) {
      expect(probe.results[check], check).toMatch(/^blocked: /)
    }
    expect(tcpConnections).toBe(0)
    expect(unixConnections).toBe(0)
  })

  it('sees none of the host environment — only the sandbox allowlist', () => {
    // __CF_USER_TEXT_ENCODING lets CoreFoundation start without a user lookup the profile denies.
    expect(probe.env).toEqual([
      'HOME', 'LANG', 'MPLBACKEND', 'MPLCONFIGDIR', 'POUTINE_BRIDGE_FD', 'POUTINE_BRIDGE_TOKEN',
      'PYTHONDONTWRITEBYTECODE', 'PYTHONNOUSERSITE', 'PYTHONPATH', 'PYTHONUNBUFFERED', 'PYTHONUTF8', 'TMPDIR', 'TZ',
      '__CF_USER_TEXT_ENCODING',
    ])
  })

  it('cannot spawn processes outside the runtime, and children stay confined', () => {
    for (const check of ['exec_sh', 'exec_true', 'exec_osascript', 'exec_launchctl', 'child_python_reads_home']) {
      expect(probe.results[check], check).toMatch(/^blocked: /)
    }
  })

  it('still has its scratch dir and the bridge (positive controls)', () => {
    expect(probe.results.write_scratch).toMatch(/^allowed: /)
    expect(probe.results.bridge_roundtrip).toMatch(/^allowed: .*"ok": ?true/)
  })

  it('is killed at the memory limit with a clear error', async () => {
    const { exit } = await runInSandbox(
      launcher,
      ['-c', 'import time\nblocks = []\nwhile True:\n    blocks.append(bytearray(64 * 1024 * 1024))\n    time.sleep(0.05)'],
      { prompt: 'memory' },
      { memoryMb: 256 },
    )
    expect(exit.code).toBe(121)
    expect(exit.error).toMatch(/memory limit/)
  }, 60_000)

  it('stops a runtime that never says hello with a startup error, not the time limit', async () => {
    const started = Date.now()
    const { exit } = await runInSandbox(launcher, ['-c', 'import time\ntime.sleep(60)'], { prompt: 'silent' }, { startupTimeoutMs: 2_000 })
    expect(exit).toMatchObject({ code: sandboxRuntimeDidNotStartCode, error: sandboxRuntimeDidNotStartMessage })
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 60_000)
})
