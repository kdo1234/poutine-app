import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { linuxAgentLaunchSpec, linuxPrlimitPath } from './agentLaunch'
import { runLimitExceeded } from './runLimits'

it('wraps the Python agent in bubblewrap with no network, the fd 3 bridge, limits, and the token out of argv', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'poutine-linux-agent-'))
  try {
    const spec = linuxAgentLaunchSpec(
      { python: '/opt/python/bin/python3', agentDir: '/opt/agent' },
      { scratchDir: scratch, token: 'secret-token', runId: 'run-1', limits: { cpuSeconds: 7, memoryMb: 64, wallSeconds: 9, maxProcesses: 3, maxFileMb: 2 } },
    )
    expect(spec.file).toBe(linuxPrlimitPath)
    expect(spec.args.slice(0, 4)).toEqual(['--cpu=7', `--fsize=${2 * 1024 * 1024}`, '--', '/usr/bin/bwrap'])
    expect(spec.args).toEqual(expect.arrayContaining(['--unshare-net', '--disable-userns', '--unshare-pid', '--die-with-parent']))
    expect(spec.args).not.toContain('--share-net')
    // No program directory of the system's: only libraries, so nothing else can be started.
    expect(spec.args.filter((arg) => arg === '/usr' || arg === '/bin')).toEqual([])
    expect(spec.args.join(' ')).not.toContain('secret-token')
    expect(spec.env.POUTINE_BRIDGE_FD).toBe('3')
    expect(spec.env.POUTINE_BRIDGE_PORT).toBeUndefined()
    expect(spec.watch).toBeTypeOf('function')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

it('stops a run over its memory or process limit, and no run within them', () => {
  const limits = { memoryMb: 100, maxProcesses: 4 }
  expect(runLimitExceeded({ processes: 5, residentKb: 100 * 1024 }, limits)).toBeUndefined()
  expect(runLimitExceeded({ processes: 1, residentKb: 100 * 1024 + 1 }, limits)).toEqual({ code: 121, message: 'The agent exceeded the memory limit.' })
  expect(runLimitExceeded({ processes: 6, residentKb: 0 }, limits)?.message).toMatch(/more processes/u)
})
