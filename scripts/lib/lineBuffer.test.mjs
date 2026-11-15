import { execFileSync, spawn } from 'node:child_process'
import { ccBin } from './systemBins.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as waitMs } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { childEnvForSwiftStep, lineBufferedChildEnv } from './lineBuffer.mjs'

const root = mkdtempSync(join(tmpdir(), 'poutine-linebuf-test-'))
let binary = ''

beforeAll(() => {
  const source = join(root, 'printf-alive.c')
  binary = join(root, 'printf-alive')
  writeFileSync(source, `#include <stdio.h>
#include <unistd.h>
int main(void) {
  printf("poutine-line\\n");
  sleep(5);
  return 0;
}
`)
  execFileSync(ccBin, ['-o', binary, source], { stdio: ['ignore', 'pipe', 'pipe'] })
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function envWithoutInsertedLibraries() {
  const env = { ...process.env }
  delete env.DYLD_INSERT_LIBRARIES
  return env
}

async function readPipedPrintf(env, stopAtLine) {
  const child = spawn(binary, [], { stdio: ['ignore', 'pipe', 'pipe'], env })
  let text = ''
  let stderr = ''
  let spawnError = ''
  child.stdout.on('data', (chunk) => { text += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.on('error', (error) => { spawnError = error.message })
  let stop = () => {}
  const line = new Promise((resolve) => { stop = resolve })
  const onData = () => {
    if (stopAtLine && text.includes('poutine-line')) stop()
  }
  child.stdout.on('data', onData)
  if (stopAtLine && text.includes('poutine-line')) stop()
  try {
    await Promise.race([line, waitMs(1000)])
    // A busy worker can take the 1s timer in the timers phase before poll delivers
    // bytes the child already wrote. One more turn reads that pipe without waiting longer.
    await waitMs(0)
    child.stdout.off('data', onData)
    return {
      text,
      detail: spawnError || stderr,
      alive: child.exitCode === null && child.signalCode === null,
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
}

describe('line buffer dylib', () => {
  it('shows a piped printf within 1s while the process is still alive', async () => {
    const result = await readPipedPrintf(lineBufferedChildEnv(envWithoutInsertedLibraries()), true)
    expect(result.alive, result.detail).toBe(true)
    expect(result.text, result.detail).toContain('poutine-line')
  })

  it('stays silent for that long when the dylib is not inserted', async () => {
    const result = await readPipedPrintf(envWithoutInsertedLibraries(), false)
    expect(result.detail).toBe('')
    expect(result.alive).toBe(true)
    expect(result.text).toBe('')
  })
})

describe('childEnvForSwiftStep', () => {
  it('prepends the dylib for swift test only, and keeps an existing insert list after it', () => {
    const env = { PATH: '/bin', DYLD_INSERT_LIBRARIES: '/tmp/other.dylib' }
    expect(childEnvForSwiftStep('npm', ['run', 'swift:lint'], env)).toBe(env)
    expect(childEnvForSwiftStep('mkdir', ['-p', '/cache'], env)).toBe(env)
    const swiftEnv = childEnvForSwiftStep('swift', ['test', '--package-path', 'swift/PoutineSyncCore'], env)
    const lockfEnv = childEnvForSwiftStep('lockf', ['-k', '/x.lock', 'swift', 'test'], env)
    const wrapped = childEnvForSwiftStep('env', ['FOO=1', 'swift', 'test'], env)
    for (const next of [swiftEnv, lockfEnv, wrapped]) {
      expect(next.PATH).toBe('/bin')
      expect(next.DYLD_INSERT_LIBRARIES.endsWith(':/tmp/other.dylib')).toBe(true)
      expect(next.DYLD_INSERT_LIBRARIES.startsWith('/tmp/other.dylib')).toBe(false)
    }
    expect(lineBufferedChildEnv({ PATH: '/bin' }).DYLD_INSERT_LIBRARIES).toMatch(/\/poutine-linebuf\/linebuf-\d+-[0-9a-f]+\.dylib$/u)
  })
})
