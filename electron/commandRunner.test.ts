import { realpathSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commandOutputCapBytes, runCommand, runGit } from './commandRunner'
import { gitPathspecCall } from './workspaceGit'
import { telemetryOffEnv } from './telemetryOffEnv'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('runCommand', () => {
  it('runs a user CLI with exactly the run environment, in its folder', async () => {
    const dir = realpathSync(temp.make('poutine-command-runner-'))
    dirs.push(dir)
    const result = await runCommand('/bin/sh', ['-c', 'pwd; env'], { cwd: dir, userCliEnv: { PATH: '/usr/bin:/bin', RUN_ONLY: 'yes' } })
    expect(result.code).toBe(0)
    const [cwd, ...env] = result.stdout.trim().split('\n')
    expect(cwd).toBe(dir)
    expect(env).toContain('RUN_ONLY=yes')
    expect(env.some((line) => line.startsWith('HOME='))).toBe(false)
    for (const key of Object.keys(telemetryOffEnv)) expect(env.some((line) => line.startsWith(`${key}=`))).toBe(false)
  })

  it('runs an exact-environment child without the app environment, telemetry off', async () => {
    process.env.PROC_LEFT_AMBIENT = 'leaked'
    try {
      const result = await runCommand('/usr/bin/env', [], { exactEnv: true, env: { PATH: '/usr/bin:/bin', ONLY_THIS: 'yes' } })
      expect(result.stdout).not.toContain('PROC_LEFT_AMBIENT')
      expect(result.stdout).toContain('ONLY_THIS=yes')
      for (const [key, value] of Object.entries(telemetryOffEnv)) expect(result.stdout).toContain(`${key}=${value}`)
    } finally {
      delete process.env.PROC_LEFT_AMBIENT
    }
  })

  it('tells the caller when the child exists', async () => {
    let started = false
    const result = await runCommand('/bin/echo', ['ok'], { onStarted: () => { started = true } })
    expect(started).toBe(true)
    expect(result.stdout).toContain('ok')
  })

  it('starts every other child with telemetry off', async () => {
    const result = await runCommand('/usr/bin/env', [])
    for (const [key, value] of Object.entries(telemetryOffEnv)) expect(result.stdout).toContain(`${key}=${value}`)
  })

  it('stops a child at its time limit and reports a failure', async () => {
    const started = Date.now()
    const result = await runCommand('/bin/sleep', ['10'], { timeoutMs: 100 })
    expect(result.code).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('stops a child that ignores SIGTERM once its time limit and stop grace pass', async () => {
    const started = Date.now()
    const result = await runCommand(process.execPath, ['-e', 'process.on("SIGTERM",()=>{}); setTimeout(()=>{}, 60000)'], { timeoutMs: 100, stopGraceMs: 400 })
    expect(result).toMatchObject({ code: 1, stderr: 'The command timed out.' })
    // The stop waits out its grace, then sends SIGKILL: signalling the child once would leave it running its 60 s.
    expect(Date.now() - started).toBeGreaterThan(450)
    expect(Date.now() - started).toBeLessThan(12_000)
  }, 20_000)
})

describe('runGit and runCommand limits (W12a, PF4, PF5)', () => {
  const repo = async () => {
    const dir = realpathSync(temp.make('poutine-command-runner-'))
    dirs.push(dir)
    await runGit(dir, ['init', '-q'])
    return dir
  }

  it('stops a git call at its time limit', async () => {
    const dir = await repo()
    const started = Date.now()
    // A shell alias that waits; its output is redirected so the stopped git leaves no pipe open.
    const result = await runGit(dir, ['-c', 'alias.wait=!exec sleep 10 >/dev/null 2>&1', 'wait'], { timeoutMs: 100 })
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(result).toMatchObject({ code: 1, stderr: 'The command timed out.' })
  })

  it('stops a child that writes past the output cap and says so', async () => {
    const result = await runCommand('/usr/bin/head', ['-c', String(commandOutputCapBytes + 1_000_000), '/dev/zero'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('more output than the limit')
  })

  it('decodes 6,000 non-ASCII names once, whole', async () => {
    const dir = await repo()
    const names = Array.from({ length: 6000 }, (_, index) => `ñé-日本語-${String(index).padStart(5, '0')}.txt`)
    for (const name of names) writeFileSync(join(dir, name), '')
    const result = await runGit(dir, ['ls-files', '-z', '--others'])
    expect(result.stdout.split('\0').filter(Boolean).sort()).toEqual(names)
  })

  it('passes 100k paths over stdin, not argv', async () => {
    const dir = await repo()
    const paths = Array.from({ length: 100_000 }, (_, index) => `folder/a-fairly-long-file-name-${index}.md`)
    const pathspec = gitPathspecCall(paths)
    const result = await runGit(dir, ['rm', '-q', '--cached', '--ignore-unmatch', ...pathspec.args], pathspec.options)
    expect(result).toMatchObject({ code: 0 })
  })

  it('says a child timed out, and pipes stdin to a command', async () => {
    const timedOut = await runCommand('/bin/sleep', ['10'], { timeoutMs: 100 })
    expect(timedOut).toMatchObject({ code: 1, stderr: 'The command timed out.' })
    expect(await runCommand('/bin/cat', [], { input: Buffer.from('hello') })).toMatchObject({ code: 0, stdout: 'hello' })
  })

  it('resolves code 1 when the spawn throws synchronously', async () => {
    const dir = await repo()
    expect(await runGit(dir, ['status', 'bad\0argument'])).toMatchObject({ code: 1 })
  })
})
