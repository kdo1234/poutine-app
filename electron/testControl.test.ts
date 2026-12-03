import { rmSync, statSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hostPlatform } from './platform/host.ts'
import { startTestControlServer, testControlSocketPath } from './testControl'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// SEC-1: the e2e harness's control socket reaches main's own state, so it exists only for a
// temporary profile of an unpackaged (development or test) build, and only its owner may connect.

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('test control socket', () => {
  const env = { POUTINE_TEST_CONTROL_SOCKET: '/tmp/poutine-test-control.sock' }

  it('opens only for a temporary profile of an unpackaged build', () => {
    expect(testControlSocketPath(env, { isTemporaryProfile: true, isPackaged: false })).toBe('/tmp/poutine-test-control.sock')
    // The attack: a packaged app started with the variable (a temporary profile is an env var too).
    expect(testControlSocketPath(env, { isTemporaryProfile: true, isPackaged: true })).toBeNull()
    expect(testControlSocketPath(env, { isTemporaryProfile: false, isPackaged: false })).toBeNull()
    expect(testControlSocketPath({ POUTINE_TEST_CONTROL_SOCKET: 'relative.sock' }, { isTemporaryProfile: true, isPackaged: false })).toBeNull()
    if (hostPlatform() === 'win32') {
      expect(testControlSocketPath({ POUTINE_TEST_CONTROL_SOCKET: 'C:\\temp\\control.sock' }, { isTemporaryProfile: true, isPackaged: false })).toBe('C:\\temp\\control.sock')
    }
  })

  it('creates its socket with owner-only permissions', async () => {
    const folder = temp.make('poutine-tc-')
    folders.push(folder)
    const socketPath = join(folder, 'control.sock')
    const server = startTestControlServer(socketPath, { ping: () => 'pong' })
    await new Promise<void>((resolve) => { if (server.listening) resolve(); else server.once('listening', () => resolve()) })
    if (hostPlatform() !== 'win32') expect(statSync(socketPath).mode & 0o777).toBe(0o600)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
})
