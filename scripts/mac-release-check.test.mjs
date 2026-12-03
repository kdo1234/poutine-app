import { sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { builtAppProblems, gitPushArgvHits, nonAppleCryptoHits, releaseConfigProblems } from './mac-release-check.mjs'
import { notarizeProfileMessage } from './mac-sign.mjs'
import { teamIdPlaceholder } from './lib/signingTeam.mjs'

/** A 64-bit little-endian Mach-O header of `fileType` (2 executable, 6 dylib). */
function machO(fileType) {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32LE(0xfeedfacf, 0)
  bytes.writeUInt32LE(fileType, 12)
  return bytes
}
const entitlementsXml = (group) => `<plist><dict><key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.application-groups</key><array><string>${group}</string></array></dict></plist>`

const ready = {
  build: {
    mac: { notarize: false, hardenedRuntime: true },
    afterSign: 'scripts/mac-after-sign.mjs',
  },
}

describe('mac release check', () => {
  it('requires notarization to stay off in electron-builder unless a profile is configured', () => {
    expect(releaseConfigProblems(ready, {})).toEqual([])
    expect(releaseConfigProblems(ready, { POUTINE_NOTARIZE: '1' })).toEqual([notarizeProfileMessage])
    expect(releaseConfigProblems(ready, { POUTINE_NOTARIZE: '1', POUTINE_NOTARY_PROFILE: 'poutine' })).toEqual([])
    expect(releaseConfigProblems(ready, { POUTINE_RELEASE_BUILD: '1' })).toEqual(['POUTINE_RELEASE_BUILD requires POUTINE_HELPER_SIGN_IDENTITY'])
    expect(releaseConfigProblems({ build: { mac: { notarize: true, hardenedRuntime: false }, afterSign: 'other' } }, {})).toEqual([
      'mac.notarize must be false',
      'mac.hardenedRuntime must be true',
      'afterSign must be scripts/mac-after-sign.mjs',
    ])
  })

  it('verifies the built app, matches the appex version to the host and checks the appex binary and entitlements', () => {
    const group = `${teamIdPlaceholder}.com.poutine.desktop.share`
    const plist = (version, build) => `<key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleVersion</key><string>${build}</string><key>PoutineAppGroupIdentifier</key><string>${group}</string>`
    const appex = '/dist/Poutine.app/Contents/PlugIns/PoutineShareExtension.appex'
    const calls = []
    const ok = builtAppProblems('/dist/Poutine.app', {
      exists: () => true,
      run: (command, args) => { calls.push(`${command} ${args.join(' ')}`); return args[0] === '-d' ? entitlementsXml(group) : '' },
      read: (path) => plist(path.includes('PlugIns') ? '0.1.0' : '0.1.0', '9'),
      readBytes: (path) => (path.split(sep).join('/') === `${appex}/Contents/MacOS/PoutineShareExtension` ? machO(2) : null),
    })
    expect(ok).toEqual([])
    const slash = (path) => path.split(sep).join('/')
    expect(calls.map(slash)).toEqual(['/usr/bin/codesign --verify --deep --strict --verbose=2 /dist/Poutine.app', `/usr/bin/codesign -d --entitlements - --xml ${appex}`])
    const drifted = builtAppProblems('/dist/Poutine.app', {
      exists: (path) => path.endsWith('.app') || path.endsWith('Info.plist'),
      run: () => { throw new Error('failed') },
      read: (path) => (path.includes('PlugIns') ? plist('1.0', '1') : plist('0.1.0', '9')),
      readBytes: () => machO(6),
    })
    expect(drifted.join('\n')).toMatch(/codesign --verify failed[\s\S]*appex version 1\.0 does not match host 0\.1\.0[\s\S]*appex build 1 does not match host 9[\s\S]*could not read the appex entitlements[\s\S]*a Mach-O dylib, not an executable/)
  })

  it('counts non-Apple crypto imports and git push arguments', () => {
    expect(nonAppleCryptoHits([{ text: 'import CryptoKit\nimport Crypto\n' }])).toBe(0)
    expect(nonAppleCryptoHits([{ text: 'import OpenSSL\nimport CNIOBoringSSL\n' }])).toBe(2)
    const verb = ['pu', 'sh'].join('')
    const push = `execFileSync('git', ['${verb}'])`
    expect(gitPushArgvHits([{ text: push }])).toBe(1)
    expect(gitPushArgvHits([{ text: `execFileSync(gitBin, ['${verb}'])` }])).toBe(1)
    expect(gitPushArgvHits([{ text: "spawn('git', ['status'])" }])).toBe(0)
    expect(gitPushArgvHits([{ text: 'spawnSync(gitBin, ["status"])' }])).toBe(0)
  })
})
