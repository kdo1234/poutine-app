import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFile, rm } from 'node:fs/promises'

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { itOnOs } from '../src/test/skipPolicy'
import { createLearnKernelHost, learnContentDirectory, type LearnKernelHostDeps, type LearnKernelSender } from './learnKernelHost'
import { learnKernelLimits } from './learnKernelLaunch'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

vi.mock('./logger', () => ({
  logElectronError: vi.fn(),
  poutineElectronLogger: { warn: vi.fn(), exception: vi.fn(), info: vi.fn() },
}))

const paths = {
  helper: '/app/PoutineSandboxHelper',
  pythonDir: '/rt',
  python: '/rt/bin/python3',
  kernelDir: '/sandbox',
  learnDir: '/learn',
}

const scratch = '/tmp/learn-scratch'
const missingHelper = '/nonexistent/poutine-no-such-helper'

/**
 * A real child process standing in for the sandbox helper, driven over stdin: `ping` answers an
 * empty stdout line (it has installed its handlers), `stream`/`text` writes to stdout or stderr,
 * `exit` ends it. With `onTerm: 'ready'` it answers SIGTERM with a ready line and exits 0.
 */
const stubSource = `
const { stdout, stderr } = process
if (process.env.STUB_ON_TERM === 'ready') process.on('SIGTERM', () => { stdout.write(JSON.stringify({ type: 'ready' }) + '\\n'); process.exit(0) })
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (let at = buffer.indexOf('\\n'); at >= 0; at = buffer.indexOf('\\n')) {
    const command = JSON.parse(buffer.slice(0, at))
    buffer = buffer.slice(at + 1)
    if (command.ping) stdout.write('\\n')
    else if (command.stream) process[command.stream].write(command.text)
    else process.exit(command.exit)
  }
})
`

const liveStubs: ChildProcess[] = []

afterEach(() => {
  for (const child of liveStubs.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
})

function stubProcess(onTerm: 'default' | 'ready' = 'default') {
  const child = spawn(process.execPath, ['-e', stubSource], { stdio: 'pipe', env: { STUB_ON_TERM: onTerm } })
  liveStubs.push(child)
  return child
}

/** Sends the stub one command line. */
function tell(child: ChildProcess, command: object) {
  child.stdin!.write(`${JSON.stringify(command)}\n`)
}

/** Resolves when the stub has installed its handlers and the host has read its answer. */
async function armed(child: ChildProcess) {
  const answered = once(child.stdout!, 'data')
  tell(child, { ping: true })
  await answered
}

/** Makes the stub write `text` to its stdout or stderr; resolves after the host has read it. */
async function emitFrom(child: ChildProcess, stream: 'stdout' | 'stderr', text: string) {
  const read = once(child[stream]!, 'data')
  tell(child, { stream, text })
  await read
}

async function exited(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) await once(child, 'close')
}

function fakeSender(id: number): LearnKernelSender {
  return { id, send: vi.fn(), isDestroyed: () => false, once: () => {} }
}

function kernelFixture(id: number, overrides: Partial<Omit<LearnKernelHostDeps, 'resolve'>> = {}, onTerm: 'default' | 'ready' = 'default') {
  const child = stubProcess(onTerm)
  const removeScratch = vi.fn(async () => {})
  const sender = fakeSender(id)
  const spawned: { file: string; args: string[]; cwd: string }[] = []
  const kernel = createLearnKernelHost({
    resolve: () => ({ ok: true, paths }),
    spawnProcess: (file, args, options) => {
      spawned.push({ file, args, cwd: options.cwd })
      return child as never
    },
    makeScratch: async () => scratch,
    removeScratch,
    ...overrides,
  })
  return { child, removeScratch, sender, kernel, spawned }
}

describe('learn kernel host (SEC-3)', () => {
  it('spawns the no-network spec in a fresh scratch directory and forwards a ready line', async () => {
    const { child, sender, kernel, spawned } = kernelFixture(7)
    await expect(kernel.start(sender)).resolves.toEqual({ ok: true })
    expect(spawned[0]?.file).toBe(paths.helper)
    expect(spawned[0]?.args).not.toContain('--local-port')
    expect(spawned[0]?.cwd).toBe(scratch)
    expect(spawned[0]?.args).toContain(`POUTINE_LEARN_SCRATCH=${scratch}`)
    // Session wall, not the 600s open-Learn kill. 0 is not unlimited; see learnKernelLaunch.test.ts.
    expect(spawned[0]?.args).toEqual(expect.arrayContaining([
      '--wall-seconds', String(learnKernelLimits.wallSeconds),
      '--cpu-seconds', String(learnKernelLimits.cpuSeconds),
      '--memory-mb', '2048',
      '--max-processes', '16',
    ]))
    expect(learnKernelLimits.wallSeconds).toBeGreaterThan(600)
    await emitFrom(child, 'stdout', `${JSON.stringify({ type: 'ready', pyodide: 'cpython-3', numpy: '2', ms: 1 })}\n`)
    expect(sender.send).toHaveBeenCalledWith('learn-kernel:message', { type: 'ready', pyodide: 'cpython-3', numpy: '2', ms: 1 })
  })

  it('reports a spawn failure and removes the scratch directory', async () => {
    let failed: Promise<unknown[]> = Promise.resolve([])
    const { removeScratch, sender, kernel } = kernelFixture(8, {
      spawnProcess: () => {
        const missing = spawn(missingHelper, [], { stdio: 'pipe' })
        failed = once(missing, 'error')
        return missing as never
      },
    })
    await kernel.start(sender)
    await failed
    expect(sender.send).toHaveBeenCalledWith('learn-kernel:message', {
      type: 'fatal',
      message: `spawn ${missingHelper} ENOENT`,
    })
    expect(removeScratch).toHaveBeenCalledWith(scratch)
  })

  it('does not spawn when stop wins the scratch await, and the following start does', async () => {
    const releases: Array<(dir: string) => void> = []
    const marks: string[] = []
    const { removeScratch, sender, kernel } = kernelFixture(9, {
      spawnProcess: () => {
        marks.push('spawn')
        return stubProcess() as never
      },
      makeScratch: () => new Promise((resolve) => { releases.push(resolve) }),
    })
    const starting = kernel.start(sender)
    const joined = kernel.start(sender)
    kernel.stop(sender.id)
    releases[0]!('/tmp/old-scratch')
    await expect(starting).resolves.toEqual({ ok: false, message: 'The Learn kernel stopped before it started.' })
    await expect(joined).resolves.toEqual({ ok: false, message: 'The Learn kernel stopped before it started.' })
    expect(marks).toEqual([])
    expect(removeScratch).toHaveBeenCalledWith('/tmp/old-scratch')
    const again = kernel.start(sender)
    releases[1]!('/tmp/new-scratch')
    await expect(again).resolves.toEqual({ ok: true })
    expect(marks).toEqual(['spawn'])
  })

  it('stops the kernel by pid through the supervisor stop, not a bare kill', async () => {
    const { child, sender, kernel } = kernelFixture(9)
    await kernel.start(sender)
    await armed(child)
    kernel.stop(sender.id)
    await exited(child)
    if (process.platform !== 'win32') expect(child.signalCode).toBe('SIGTERM')
  })

  it('removes the scratch directory when the stopped child exits, and does not deliver that exit', async () => {
    const { child, removeScratch, sender, kernel } = kernelFixture(10, {}, 'ready')
    await kernel.start(sender)
    await armed(child)
    kernel.stop(sender.id)
    expect(removeScratch).not.toHaveBeenCalled()
    await exited(child)
    expect(sender.send).not.toHaveBeenCalled()
    expect(removeScratch).toHaveBeenCalledTimes(1)
    expect(removeScratch).toHaveBeenCalledWith(scratch)
  })

  it('ends the kernel on an oversized stdout chunk and still removes the scratch directory', async () => {
    const { child, removeScratch, sender, kernel } = kernelFixture(11, { maxOutputBytes: 8 })
    await kernel.start(sender)
    await armed(child)
    await emitFrom(child, 'stdout', '0123456789')
    await exited(child)
    if (process.platform !== 'win32') expect(child.signalCode).toBe('SIGTERM')
    expect(sender.send).toHaveBeenCalledWith('learn-kernel:message', {
      type: 'fatal',
      message: 'The Learn kernel exceeded the output limit.',
    })
    expect(removeScratch).toHaveBeenCalledWith(scratch)
  })

  it('surfaces the helper stderr line on exit 122 and 125', async () => {
    const cases = [
      [12, 122, 'poutine-sandbox: The agent exceeded the wall-time limit (28800 s).'],
      [13, 125, 'poutine-sandbox: The sandbox profile could not be applied: denied.'],
    ] as const
    for (const [id, code, line] of cases) {
      const { child, removeScratch, sender, kernel } = kernelFixture(id)
      await kernel.start(sender)
      await armed(child)
      await emitFrom(child, 'stderr', `${line}\n`)
      tell(child, { exit: code })
      await exited(child)
      expect(sender.send).toHaveBeenCalledWith('learn-kernel:message', {
        type: 'fatal',
        message: `The Learn kernel stopped (${code}). ${line}`,
      })
      expect(removeScratch).toHaveBeenCalledWith(scratch)
    }
  })

  itOnOs(['darwin', 'linux'], 'the output-cap monitor records a POSIX signal name')('SIGTERMs the monitor when stdout passes the cap and the grandchild is dead', async () => {
    const dir = await temp.make('poutine-learn-cap-')
    const recordPath = join(dir, 'signal')
    const pidPath = join(dir, 'grandchild')
    const spawned: { child?: ChildProcess } = {}
    try {
      const { sender, kernel } = kernelFixture(14, {
        maxOutputBytes: 1024,
        spawnProcess: () => {
          const child = spawn(process.execPath, [outputCapMonitorPath], {
            stdio: 'pipe',
            env: { POUTINE_SIGNAL_RECORD: recordPath, POUTINE_GRANDCHILD_PID: pidPath },
          })
          spawned.child = child
          return child as never
        },
      })
      await kernel.start(sender)
      const monitor = spawned.child
      if (!monitor) throw new Error('The output-cap monitor was not spawned')
      const deadline = Date.now() + 8000
      let record = ''
      let grandchild = 0
      while (Date.now() < deadline) {
        record = await readFile(recordPath, 'utf8').catch(() => '')
        grandchild = Number(await readFile(pidPath, 'utf8').catch(() => ''))
        const exited = monitor.exitCode !== null || monitor.signalCode !== null
        if (record === 'SIGTERM\n' && Number.isInteger(grandchild) && grandchild > 0 && !processAlive(grandchild) && exited) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(record).toBe('SIGTERM\n')
      expect(grandchild).toBeGreaterThan(0)
      expect(processAlive(grandchild)).toBe(false)
      expect(monitor.exitCode !== null || monitor.signalCode !== null).toBe(true)
      expect(sender.send).toHaveBeenCalledWith('learn-kernel:message', {
        type: 'fatal',
        message: 'The Learn kernel exceeded the output limit.',
      })
    } finally {
      const monitor = spawned.child
      if (monitor && monitor.exitCode === null && monitor.signalCode === null) monitor.kill('SIGKILL')
      const grandchild = Number(await readFile(pidPath, 'utf8').catch(() => ''))
      if (Number.isInteger(grandchild) && grandchild > 0 && processAlive(grandchild)) {
        try { process.kill(-grandchild, 'SIGKILL') } catch { /* already gone */ }
        try { process.kill(grandchild, 'SIGKILL') } catch { /* already gone */ }
      }
      await rm(dir, { recursive: true, force: true })
    }
  }, 15_000)
})

const outputCapMonitorPath = join(__dirname, 'testFixtures', 'outputCapMonitor.cjs')

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

describe('learn lesson directory (SEC-3)', () => {
  it('uses the extraResource when the app is packaged, even if the archive also has the lessons', () => {
    const exists = (path: string) => path === '/App.asar/dist/learn/manifest.json' || path === '/App.asar/public/learn/manifest.json'
    expect(learnContentDirectory({
      packaged: true,
      appPath: '/App.asar',
      rendererRoot: '/App.asar/dist',
      resourcesPath: '/Resources',
      exists,
    })).toBe(join('/Resources', 'learn'))
  })

  it('uses the repo public/learn directory when the app is not packaged', () => {
    expect(learnContentDirectory({
      packaged: false,
      appPath: '/repo',
      rendererRoot: '/repo/dist',
      resourcesPath: '/Resources',
      exists: (path) => path === join('/repo', 'public', 'learn', 'manifest.json'),
    })).toBe(join('/repo', 'public', 'learn'))
  })
})
