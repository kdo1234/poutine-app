import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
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

describe('esbuildExitLog', () => {
  it('logs the real binary exit code and passes it on', () => {
    const { bin, log } = fakeEsbuild('exit 3')
    const r = spawnSync(wrapper, [], { env: { ...process.env, POUTINE_ESBUILD_REAL: bin, POUTINE_ESBUILD_EXIT_LOG: log } })
    expect(r.status).toBe(3)
    expect(readFileSync(log, 'utf8')).toMatch(/exit code=3 signal=none/)
  })

  it('logs a signal that kills the real binary', () => {
    const { bin, log } = fakeEsbuild('kill -9 $$')
    const r = spawnSync(wrapper, [], { env: { ...process.env, POUTINE_ESBUILD_REAL: bin, POUTINE_ESBUILD_EXIT_LOG: log } })
    expect(r.status).toBe(128 + 9)
    expect(readFileSync(log, 'utf8')).toMatch(/exit code=none signal=SIG[A-Z]+/)
  })
})
