import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hostPlatform } from '../../electron/platform/host.ts'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const wrapper = resolve(import.meta.dirname, 'esbuildExitLog.mjs')
const temp = useTempDirs('poutine-', { until: 'all' })

function fakeEsbuild(body) {
  const dir = temp.make('esbuild-exit-')
  const bin = join(dir, 'fake-esbuild')
  writeFileSync(bin, `#!/bin/sh\n${body}\n`)
  chmodSync(bin, 0o755)
  return { bin, log: join(dir, 'exits.txt') }
}

/** Windows cannot exec a shebang script. Node is the real binary there, and it forwards the wrapper's args (PORT-1). */
function runNodeBinary(log, script) {
  return spawnSync(process.execPath, [wrapper, '-e', script], {
    env: { ...process.env, POUTINE_ESBUILD_REAL: process.execPath, POUTINE_ESBUILD_EXIT_LOG: log },
  })
}

describe('esbuildExitLog', () => {
  it('logs the real binary exit code and passes it on', () => {
    if (hostPlatform() === 'win32') {
      const log = join(temp.make('esbuild-exit-'), 'exits.txt')
      const r = runNodeBinary(log, 'process.exit(3)')
      expect(r.status).toBe(3)
      expect(readFileSync(log, 'utf8')).toMatch(/exit code=3 signal=none/)
      return
    }
    const { bin, log } = fakeEsbuild('exit 3')
    const r = spawnSync(wrapper, [], { env: { ...process.env, POUTINE_ESBUILD_REAL: bin, POUTINE_ESBUILD_EXIT_LOG: log } })
    expect(r.status).toBe(3)
    expect(readFileSync(log, 'utf8')).toMatch(/exit code=3 signal=none/)
  })

  it('logs a signal that kills the real binary', () => {
    if (hostPlatform() === 'win32') {
      // TerminateProcess reports code 1 and no signal.
      const log = join(temp.make('esbuild-exit-'), 'exits.txt')
      const r = runNodeBinary(log, 'process.kill(process.pid, "SIGKILL")')
      expect(r.status).toBe(1)
      expect(readFileSync(log, 'utf8')).toMatch(/exit code=1 signal=none/)
      return
    }
    const { bin, log } = fakeEsbuild('kill -9 $$')
    const r = spawnSync(wrapper, [], { env: { ...process.env, POUTINE_ESBUILD_REAL: bin, POUTINE_ESBUILD_EXIT_LOG: log } })
    expect(r.status).toBe(128 + 9)
    expect(readFileSync(log, 'utf8')).toMatch(/exit code=none signal=SIG[A-Z]+/)
  })
})
