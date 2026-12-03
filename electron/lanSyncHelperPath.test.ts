import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { lanSyncHelperEnv, lanSyncHelperSpawn, resolveLanSyncHelperPath } from './lanSyncHelperPath'

const appPath = '/repo'
const resourcesPath = join(appPath, 'node_modules/electron/dist/Electron.app/Contents/Resources')
const release = join(appPath, 'mac/BluetoothSyncHelper/.build/release/PoutineLanSyncHelper')
const debug = join(appPath, 'mac/BluetoothSyncHelper/.build/debug/PoutineLanSyncHelper')

describe('LAN sync helper location', () => {
  it('an unpackaged build without a dev server (dev:temp, e2e) uses the repo build, not Electron.app resources', () => {
    // Before: `isDev` (ELECTRON_RENDERER_URL) chose the repo build, so dev:temp looked in
    // Electron.app/Contents/Resources, found nothing, and LAN sync never started.
    expect(resolveLanSyncHelperPath({ env: {}, isPackaged: false, appPath, resourcesPath, mtimeMs: (path) => (path === release ? 1 : null) })).toBe(release)
  })

  it('falls back to the debug build when there is no release build', () => {
    expect(resolveLanSyncHelperPath({ env: {}, isPackaged: false, appPath, resourcesPath, mtimeMs: () => null })).toBe(debug)
  })

  it('takes the newer of the release and debug builds', () => {
    const times: Record<string, number> = { [release]: 5, [debug]: 9 }
    expect(resolveLanSyncHelperPath({ env: {}, isPackaged: false, appPath, resourcesPath, mtimeMs: (path) => times[path] ?? null })).toBe(debug)
    times[debug] = 2
    expect(resolveLanSyncHelperPath({ env: {}, isPackaged: false, appPath, resourcesPath, mtimeMs: (path) => times[path] ?? null })).toBe(release)
  })

  it('a packaged app uses its bundled helper', () => {
    expect(resolveLanSyncHelperPath({ env: {}, isPackaged: true, appPath, resourcesPath, mtimeMs: () => 1 })).toBe(join(resourcesPath, 'PoutineLanSyncHelper'))
  })

  it('POUTINE_LAN_SYNC_HELPER wins in an unpackaged build and is ignored when packaged (SC1)', () => {
    const env = { POUTINE_LAN_SYNC_HELPER: '/x/helper' }
    expect(resolveLanSyncHelperPath({ env, isPackaged: false, appPath, resourcesPath, mtimeMs: () => 1 })).toBe('/x/helper')
    expect(resolveLanSyncHelperPath({ env, isPackaged: true, appPath, resourcesPath, mtimeMs: () => 1 })).toBe(join(resourcesPath, 'PoutineLanSyncHelper'))
  })

  it('a temporary profile keeps its helper identity and trust store in its own files, never the Keychain', () => {
    expect(lanSyncHelperEnv({ env: { PATH: '/bin' }, isTemporaryProfile: true, userData: '/tmp/p/userData' }))
      .toEqual({ PATH: '/bin', POUTINE_HELPER_TEST_TRUST_DIR: join('/tmp/p/userData', 'lan-sync-identity') })
  })

  it('the real profile keeps the Keychain identity', () => {
    expect(lanSyncHelperEnv({ env: { PATH: '/bin' }, isTemporaryProfile: false, userData: '/u' })).toEqual({ PATH: '/bin' })
    // A file trust store named by the launch environment never reaches the real profile (SC1).
    expect(lanSyncHelperEnv({ env: { PATH: '/bin', POUTINE_HELPER_TEST_TRUST_DIR: '/tmp/seeded' }, isTemporaryProfile: false, userData: '/u' })).toEqual({ PATH: '/bin' })
  })

  it('passes the identity and launch repo as arguments only when set, with piped stdio, the profile environment and the app version for the vault-format gate', () => {
    expect(lanSyncHelperSpawn({ deviceId: 'dev-1', deviceName: 'Mac', launchRepo: '/vault', env: { PATH: '/bin' }, isTemporaryProfile: true, userData: '/tmp/p/userData', appVersion: '0.1.0' })).toEqual({
      args: ['--device-id', 'dev-1', '--device-name', 'Mac', '--repo-path', '/vault'],
      options: { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/bin', POUTINE_HELPER_TEST_TRUST_DIR: join('/tmp/p/userData', 'lan-sync-identity'), POUTINE_APP_VERSION: '0.1.0' } },
    })
    expect(lanSyncHelperSpawn({ deviceId: '', deviceName: '', launchRepo: null, env: { PATH: '/bin' }, isTemporaryProfile: false, userData: '/u' })).toEqual({
      args: [],
      options: { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/bin' } },
    })
  })

  it('electron/main.ts resolves and spawns the helper through these', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    expect(main).toMatch(/resolveLanSyncHelperPath\(\{/u)
    expect(main).toMatch(/lanSyncHelper = spawnSupervised\('lan-sync-helper', helperPath, helperSpawn\.args, \{ \.\.\.helperSpawn\.options, env: withTelemetryOff\(helperSpawn\.options\.env\) \}\)/u)
  })
})
