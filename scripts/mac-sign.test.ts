import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { macShareAppGroupFromInfoPlist, macShareAppGroupSuffix } from '../electron/macShareQueue'
import { teamIdPlaceholder } from './lib/signingTeam.mjs'
import {
  CLI_ENTITLEMENTS,
  HELPER_ENTITLEMENTS,
  HOST_ENTITLEMENTS,
  INHERIT_ENTITLEMENTS,
  SHARE_ENTITLEMENTS,
  SWIFT_HELPER_IDENTIFIERS,
  codesignArgs,
  entitlementsForSignedPath,
  finishSignedMacApp,
  identifierForSignedPath,
  macNotarizeConfigProblems,
  notarizeProfileMessage,
  perFileSignOptions,
  shareAppexSignArgs,
  machOKind,
  shareAppexProblems,
  signMacApp,
  teamEntitlementsFiles,
} from './mac-sign.mjs'
import afterSign from './mac-after-sign.mjs'
import { at } from '../src/test/at'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('mac-sign-test-')
const appPath = '/dist/mac-arm64/Poutine.app'
const unpacked = `${appPath}/Contents/Resources/app.asar.unpacked/node_modules`
const identity = 'Developer ID Application: Owner (TEAM)'

function appGroups(path: string): string[] {
  const block = /<key>com\.apple\.security\.application-groups<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(readFileSync(path, 'utf8'))?.[1] ?? ''
  return [...block.matchAll(/<string>([^<]+)<\/string>/gu)].map((match) => at(match, 1))
}

function plistKeys(path: string): string[] {
  return [...readFileSync(path, 'utf8').matchAll(/<key>([^<]+)<\/key>/gu)].map((match) => at(match, 1))
}

describe('Mac signing: entitlements per binary (RL2/RL3, D3)', () => {
  it.each([
    ['the host app', appPath, HOST_ENTITLEMENTS, null],
    ['the Share appex', `${appPath}/Contents/PlugIns/PoutineShareExtension.appex`, SHARE_ENTITLEMENTS, null],
    ['the appex executable', `${appPath}/Contents/PlugIns/PoutineShareExtension.appex/Contents/MacOS/PoutineShareExtension`, SHARE_ENTITLEMENTS, null],
    ['another appex (Windows separators)', `${appPath}\\Contents\\PlugIns\\Other.appex`, SHARE_ENTITLEMENTS, null],
    ['the LAN helper', `${appPath}/Contents/Resources/PoutineLanSyncHelper`, HELPER_ENTITLEMENTS, 'app.poutine.lan-sync-helper'],
    ['the Speech helper', `${appPath}/Contents/Resources/PoutineSpeechHelper`, HELPER_ENTITLEMENTS, 'app.poutine.speech-helper'],
    ['the Sandbox helper', `${appPath}/Contents/Resources/PoutineSandboxHelper`, HELPER_ENTITLEMENTS, 'app.poutine.sandbox-helper'],
    ['the Codex CLI', `${unpacked}/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex`, HELPER_ENTITLEMENTS, null],
    ['Codex ripgrep', `${unpacked}/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/codex-path/rg`, HELPER_ENTITLEMENTS, null],
    ['the Claude Code CLI', `${unpacked}/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`, CLI_ENTITLEMENTS, null],
    ['the Copilot runtime', `${unpacked}/@github/copilot-sdk-darwin-arm64/prebuilds/darwin-arm64/copilot-runtime`, CLI_ENTITLEMENTS, null],
    ['a Copilot native module', `${unpacked}/@github/copilot-sdk-darwin-arm64/prebuilds/darwin-arm64/runtime.node`, HELPER_ENTITLEMENTS, null],
    ['a nested Copilot install', `${unpacked}/@github/copilot-sdk/node_modules/@github/copilot-sdk-darwin-arm64/prebuilds/darwin-arm64/copilot-runtime`, CLI_ENTITLEMENTS, null],
    ['an Electron helper', `${appPath}/Contents/Frameworks/Poutine Helper (Renderer).app`, INHERIT_ENTITLEMENTS, null],
    ['the Electron framework', `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework`, INHERIT_ENTITLEMENTS, null],
    ['the main executable', `${appPath}/Contents/MacOS/Poutine`, INHERIT_ENTITLEMENTS, null],
    ['another unpacked native module', `${unpacked}/koffi/build/koffi/darwin_arm64/koffi.node`, INHERIT_ENTITLEMENTS, null],
    ['a helper-named file outside Resources', `${appPath}/Contents/MacOS/PoutineLanSyncHelper`, INHERIT_ENTITLEMENTS, null],
    ['an appex outside PlugIns', 'mac/ShareExtension/.build/PoutineShareExtension.appex', INHERIT_ENTITLEMENTS, null],
  ])('%s', (_name, path, entitlements, identifier) => {
    expect(entitlementsForSignedPath(path, appPath)).toBe(entitlements)
    expect(identifierForSignedPath(path, appPath)).toBe(identifier)
  })

  it('gives each binary only the entitlements its row names', () => {
    const relaxed = ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory', 'com.apple.security.cs.disable-library-validation']
    expect(plistKeys(HELPER_ENTITLEMENTS)).toEqual([])
    expect(plistKeys(CLI_ENTITLEMENTS)).toEqual(relaxed.slice(0, 2))
    expect(plistKeys(INHERIT_ENTITLEMENTS)).toEqual(relaxed)
    expect(plistKeys(HOST_ENTITLEMENTS)).toEqual([...relaxed, 'com.apple.security.automation.apple-events', 'com.apple.security.device.audio-input', 'com.apple.security.device.camera', 'com.apple.security.application-groups'])
    expect(plistKeys(SHARE_ENTITLEMENTS)).toEqual(['com.apple.security.app-sandbox', 'com.apple.security.application-groups'])
  })

  // The host is a member of the Share extension's app group, so it reads the handoff folder without
  // macOS 15+'s "access data from other apps" prompt; the id is Team-ID prefixed (RL11) because a
  // Developer ID build has no provisioning profile. Nothing else is in the group. No team id is
  // committed: every copy says $(TeamIdentifierPrefix), filled from the builder's team.
  it('puts the host and the appex, and only them, in the Team-ID-prefixed share app group', () => {
    const group = `$(TeamIdentifierPrefix)${macShareAppGroupSuffix}`
    expect(appGroups(SHARE_ENTITLEMENTS)).toEqual([group])
    expect(appGroups(HOST_ENTITLEMENTS)).toEqual([group])
    for (const path of [INHERIT_ENTITLEMENTS, HELPER_ENTITLEMENTS, CLI_ENTITLEMENTS]) expect(appGroups(path)).toEqual([])
    const plist = readFileSync('mac/ShareExtension/Info.plist', 'utf8')
    expect(plist).toContain(`<string>${group}</string>`)
    expect(macShareAppGroupFromInfoPlist(plist)).toBeNull()
    expect(macShareAppGroupFromInfoPlist(plist.replaceAll('$(TeamIdentifierPrefix)', `${teamIdPlaceholder}.`))).toBe(`${teamIdPlaceholder}.${macShareAppGroupSuffix}`)
    expect(readFileSync('mac/ShareExtension/PoutineShareExtension.swift', 'utf8')).toContain('forInfoDictionaryKey: "PoutineAppGroupIdentifier"')
  })

  it('signs the group-bearing plists with the team filled in, the rest from the repo, and refuses with no team', () => {
    const outDir = temp.make()
    const file = teamEntitlementsFiles({ repoRoot: process.cwd(), team: teamIdPlaceholder, outDir })
    for (const rel of [HOST_ENTITLEMENTS, SHARE_ENTITLEMENTS]) {
      expect(file(rel).startsWith(outDir)).toBe(true)
      expect(appGroups(file(rel))).toEqual([`${teamIdPlaceholder}.${macShareAppGroupSuffix}`])
    }
    expect(file(INHERIT_ENTITLEMENTS)).toBe(join(process.cwd(), INHERIT_ENTITLEMENTS))
    const none = teamEntitlementsFiles({ repoRoot: process.cwd(), team: null, outDir })
    expect(none(HELPER_ENTITLEMENTS)).toBe(join(process.cwd(), HELPER_ENTITLEMENTS))
    expect(() => none(SHARE_ENTITLEMENTS)).toThrow(/Signing\.local\.xcconfig/u)
  })

  // codesign embeds entitlements only in a Mach-O executable: a library appex would run with no sandbox and no group.
  it('passes only an executable appex whose signature carries the sandbox and the Info.plist app group', () => {
    const header = (magic: number, fileType: number) => {
      const bytes = Buffer.alloc(32)
      bytes.writeUInt32LE(magic, 0)
      bytes.writeUInt32LE(fileType, 12)
      return bytes
    }
    const fat = Buffer.alloc(64)
    fat.writeUInt32BE(0xcafebabe, 0)
    fat.writeUInt32BE(1, 4)
    fat.writeUInt32BE(32, 16)
    header(0xfeedfacf, 2).copy(fat, 32)
    expect([header(0xfeedfacf, 2), header(0xfeedfacf, 6), header(0xfeedfacf, 8), header(0xfeedfacf, 1), fat, Buffer.from('#!/bin/sh\nexit 0\n')].map((b) => machOKind(b))).toEqual(['executable', 'dylib', 'bundle', 'object', 'executable', null])
    const group = `${teamIdPlaceholder}.${macShareAppGroupSuffix}`
    const infoPlist = `<key>PoutineAppGroupIdentifier</key>\n<string>${group}</string>`
    const signed = (keys: string) => `<plist><dict>${keys}</dict></plist>`
    const sandbox = '<key>com.apple.security.app-sandbox</key><true/>'
    const groups = `<key>com.apple.security.application-groups</key><array><string>${group}</string></array>`
    const executable = header(0xfeedfacf, 2)
    expect(shareAppexProblems({ executable })).toEqual([])
    expect(shareAppexProblems({ executable, entitlementsXml: signed(sandbox + groups), infoPlist })).toEqual([])
    expect(shareAppexProblems({ executable: header(0xfeedfacf, 6) })).toEqual([expect.stringMatching(/a Mach-O dylib, not an executable/u)])
    expect(shareAppexProblems({ executable: null })).toEqual([expect.stringMatching(/not a Mach-O file/u)])
    expect(shareAppexProblems({ executable, entitlementsXml: '', infoPlist })).toEqual([
      'the signed appex lacks the com.apple.security.app-sandbox entitlement',
      `the signed appex lacks the app-group entitlement ${group}`,
    ])
    expect(shareAppexProblems({ executable, entitlementsXml: signed(sandbox + groups), infoPlist: infoPlist.replace(`${teamIdPlaceholder}.`, '$(TeamIdentifierPrefix)') })).toEqual(['the appex Info.plist names no filled PoutineAppGroupIdentifier'])
  })

  it('keeps the helper identifiers the embedded Info.plists declare', () => {
    for (const [plist, name] of [
      ['mac/BluetoothSyncHelper/Sources/PoutineLanSyncHelper/Info.plist', 'PoutineLanSyncHelper'],
      ['mac/BluetoothSyncHelper/Support/PoutineSpeechHelper-Info.plist', 'PoutineSpeechHelper'],
    ] as const) {
      expect(readFileSync(plist, 'utf8')).toMatch(new RegExp(`<key>CFBundleIdentifier</key>\\s*<string>${SWIFT_HELPER_IDENTIFIERS[name].replaceAll('.', '\\.')}</string>`, 'u'))
    }
  })

  it('signs every nested file hardened with a secure timestamp and keeps electron-builder requirements', () => {
    const helper = `${appPath}/Contents/Resources/PoutineSandboxHelper`
    const options = perFileSignOptions(helper, { appPath, repoRoot: '/repo', base: { requirements: '=designated', additionalArguments: ['--verbose'] } })
    expect(options).toEqual({
      entitlements: join('/repo', HELPER_ENTITLEMENTS),
      hardenedRuntime: true,
      timestamp: undefined,
      requirements: '=designated',
      additionalArguments: ['--verbose', '--identifier', 'app.poutine.sandbox-helper'],
    })
    expect(perFileSignOptions(appPath, { appPath, repoRoot: '/repo' }).additionalArguments).toEqual([])
  })

  it('signs the appex with the share plist, runtime and a secure timestamp', () => {
    expect(shareAppexSignArgs({ appPath, repoRoot: '/repo', identity })).toEqual([
      '--force', '--sign', identity, '--entitlements', join('/repo', SHARE_ENTITLEMENTS), '--options', 'runtime', '--timestamp',
      `${appPath}/Contents/PlugIns/PoutineShareExtension.appex`,
    ])
  })

  it('keeps the offline pre-sign on hardened runtime without a network timestamp', () => {
    const source = readFileSync('scripts/build-mac-share-extension.mjs', 'utf8')
    expect(source).toContain('codesignArgs')
    expect(source).toContain('secureTimestamp: false')
    const args = codesignArgs({ identity: 'ABC', entitlementsPath: '/e.plist', targetPath: '/build/PoutineShareExtension.appex', secureTimestamp: false })
    expect(args).toEqual(expect.arrayContaining(['--options', 'runtime', '--timestamp=none']))
    expect(args).not.toContain('--timestamp')
  })

  it('wires the custom sign and leaves no second entitlements map in package.json', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { build: Record<string, unknown> & { mac: Record<string, unknown> } }
    expect(pkg.build.mac.sign).toBe('scripts/mac-sign.mjs')
    expect(pkg.build.afterSign).toBe('scripts/mac-after-sign.mjs')
    expect(pkg.build.mac.notarize).toBe(false)
    expect(pkg.build.mac.hardenedRuntime).toBe(true)
    expect(macNotarizeConfigProblems(pkg.build.mac, pkg.build.afterSign)).toEqual([])
    for (const key of ['entitlements', 'entitlementsInherit', 'entitlementsLoginHelper', 'binaries', 'signIgnore']) expect(pkg.build.mac[key]).toBeUndefined()
  })

  it('verifies the seal and does not notarize unless POUTINE_NOTARIZE is set', async () => {
    const calls: string[] = []
    const run = (command: string, args: string[]) => { calls.push([command, ...args].join(' ')) }
    await expect(afterSign({ electronPlatformName: 'win32' })).resolves.toEqual({ notarized: false })
    expect(calls).toEqual([])
    await expect(finishSignedMacApp({ electronPlatformName: 'darwin' }, {
      appPath: '/dist/Poutine.app',
      env: {},
      run,
      notarize: async () => { throw new Error('notarize') },
    })).resolves.toEqual({ notarized: false })
    expect(calls).toEqual(['/usr/bin/codesign --verify --deep --strict --verbose=2 /dist/Poutine.app'])
  })

  it('fails closed when notarization was asked for without a stored profile', async () => {
    let notarized = false
    await expect(finishSignedMacApp({ electronPlatformName: 'darwin' }, {
      appPath: '/dist/Poutine.app',
      env: { POUTINE_NOTARIZE: '1' },
      run: () => {},
      notarize: async () => { notarized = true },
    })).rejects.toThrow(notarizeProfileMessage)
    expect(notarized).toBe(false)
  })

  it('notarizes only after the seal, then staples and assesses', async () => {
    const calls: string[] = []
    const profiles: string[] = []
    await expect(finishSignedMacApp({ electronPlatformName: 'darwin' }, {
      appPath: '/dist/Poutine.app',
      env: { POUTINE_NOTARIZE: '1', POUTINE_NOTARY_PROFILE: 'poutine' },
      run: (command: string, args: string[]) => { calls.push([command, ...args].join(' ')) },
      notarize: async ({ keychainProfile }: { keychainProfile: string }) => { profiles.push(keychainProfile) },
    })).resolves.toEqual({ notarized: true })
    expect(profiles).toEqual(['poutine'])
    expect(calls.map((call) => call.split(' ')[0])).toEqual(['/usr/bin/codesign', '/usr/bin/xcrun', '/usr/sbin/spctl'])
  })

  it('signs the appex first, then hands every other path to the osx-sign walk through the map', async () => {
    const steps: string[] = []
    let walked: ((path: string) => unknown) | undefined
    await signMacApp({ app: appPath, identity: 'HASH', keychain: '/k.keychain', optionsForFile: () => ({ entitlements: '/eb-default.plist', additionalArguments: [] }) }, {
      repoRoot: '/repo',
      entitlementsFile: (rel: string) => join('/repo', rel),
      appexExists: () => true,
      runCodesign: (args: string[]) => { steps.push(`codesign ${args.at(-1)}`) },
      sign: (opts: { app: string; identity: string; keychain: string; optionsForFile: (path: string) => unknown }) => {
        steps.push(`walk ${opts.app} ${opts.identity} ${opts.keychain}`)
        walked = opts.optionsForFile
        return Promise.resolve()
      },
    })
    expect(steps).toEqual([`codesign ${appPath}/Contents/PlugIns/PoutineShareExtension.appex`, `walk ${appPath} HASH /k.keychain`])
    expect(walked?.(`${unpacked}/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`)).toMatchObject({ entitlements: join('/repo', CLI_ENTITLEMENTS), hardenedRuntime: true })
    expect(walked?.(appPath)).toMatchObject({ entitlements: join('/repo', HOST_ENTITLEMENTS) })
    await expect(signMacApp({ app: appPath, identity: 'HASH' }, { appexExists: () => false, sign: async () => {} })).rejects.toThrow('share extension is missing')
  })
})
