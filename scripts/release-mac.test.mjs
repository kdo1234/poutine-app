import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitBin } from './lib/gitBin.mjs'
import { notarizeProfileMessage } from './mac-sign.mjs'
import { teamIdPlaceholder } from './lib/signingTeam.mjs'
import {
  bundledCodingAgentRelPaths,
  changelogBaseline,
  changelogSection,
  groupChangeSubjects,
  pushCommand,
  releaseEnvironment,
  runMacRelease,
  zipNamesToDelete,
} from './release-mac.mjs'

const readyPackage = {
  version: '0.1.0',
  build: {
    productName: 'Poutine',
    mac: { notarize: false, hardenedRuntime: true },
    afterSign: 'scripts/mac-after-sign.mjs',
  },
}

const appGroup = `${teamIdPlaceholder}.com.poutine.desktop.share`
const plist = (version, build) => `<key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleVersion</key><string>${build}</string><key>PoutineAppGroupIdentifier</key><string>${appGroup}</string>`
/** The packaged appex's executable header (64-bit Mach-O, MH_EXECUTE) and the entitlements codesign -d prints for it. */
const appexExecutable = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0])
const appexEntitlements = `<plist><dict><key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.application-groups</key><array><string>${appGroup}</string></array></dict></plist>`

function harness(argv, env, { programs = true, calls = [], logs = [] } = {}) {
  const writes = []
  const removed = []
  const rels = bundledCodingAgentRelPaths('darwin', 'arm64')
  const root = '/repo'
  const tree = { dirty: false }
  runMacRelease({
    argv,
    env,
    root,
    platform: 'darwin',
    arch: 'arm64',
    log: (line) => logs.push(line),
    readPackage: () => readyPackage,
    mkdir: () => {},
    listDir: () => [
      'Poutine-0.1.0-1.app.zip',
      'Poutine-0.1.0-2.app.zip',
      'Poutine-0.1.0-3.app.zip',
      'Poutine-0.1.0-4242.app.zip',
      'notes.txt',
    ],
    remove: (path) => removed.push(path),
    exists: (path) => {
      const name = path.split(sep).join('/')
      if (name.endsWith('Poutine.app') || name.endsWith('Info.plist')) return true
      if (!programs && name.endsWith('/claude')) return false
      return rels.some((rel) => name.endsWith(rel))
    },
    readText: (path) => (path.endsWith('Info.plist') ? plist('0.1.0', '4242') : ''),
    readBytes: (path) => (path.split(sep).join('/').endsWith('.appex/Contents/MacOS/PoutineShareExtension') ? appexExecutable : null),
    writeText: (path, text) => {
      writes.push({ path, text })
      if (path.endsWith('CHANGELOG.md')) tree.dirty = true
    },
    run: (command, args, options = {}) => {
      calls.push({ command, args, env: options.env })
      if (command === '/usr/bin/codesign' && args[0] === '-d') return appexEntitlements
      if (command !== gitBin) return ''
      if (args[0] === 'status') return tree.dirty ? ' M CHANGELOG.md\n' : ''
      if (args[0] === 'commit') tree.dirty = false
      if (args[0] === 'rev-list') return '4242\n'
      if (args[0] === 'tag' && args[1] === '--list') return ''
      if (args[0] === 'for-each-ref') {
        return 'cfg-note\t2026-11-05\nmarker-newest\t2026-07-06\nmarker-older\t2026-06-29\n'
      }
      if (args[0] === 'log' && args.includes('--format=%s')) return 'fix: one\nfeat(ios): two\ndocs: three\nchore: skip\n'
      if (args[0] === 'log') return '2026-11-06T15:04:05Z\n'
      if (args[0] === 'tag' || args[0] === 'add' || args[0] === 'commit') return ''
      throw new Error(`unexpected git ${args.join(' ')}`)
    },
  })
  return { calls, writes, removed, rels, root, logs, tree }
}

describe('release:mac', () => {
  it('builds a --local release without notarizing, pushing, or bumping the version', () => {
    expect(process.env.POUTINE_NOTARIZE).toBeUndefined()
    const { calls, writes, removed, root, logs, tree } = harness(['--local'], { POUTINE_HELPER_SIGN_IDENTITY: 'TEST-IDENTITY' })
    const commands = calls.map((call) => [call.command, ...call.args])
    expect(commands.map((command) => command.slice(0, 2).join(' '))).toEqual([
      `${gitBin} status`,
      `${gitBin} rev-list`,
      `${gitBin} tag`,
      `${join(root, 'scripts/heavy-run.sh')} npm`,
      'npm run',
      '/usr/bin/codesign --verify',
      '/usr/bin/codesign -d',
      '/usr/bin/ditto -c',
      'npm run',
      '/usr/bin/xcodebuild -project',
      '/usr/bin/xcodebuild -exportArchive',
      `${gitBin} for-each-ref`,
      `${gitBin} log`,
      `${gitBin} log`,
      `${gitBin} tag`,
      `${gitBin} add`,
      `${gitBin} commit`,
    ])
    expect(commands.some((command) => command.includes('push'))).toBe(false)
    expect(logs).toContain(pushCommand)
    expect(commands.some((command) => ['notarytool', 'stapler', 'spctl', 'security'].includes(command[0]) || command.includes('notarytool'))).toBe(false)
    const gate = calls.find((call) => call.command === join(root, 'scripts/heavy-run.sh'))
    expect(gate.args).toEqual(['npm', 'run', 'gate', '--', '--all'])
    expect(gate.env.POUTINE_NOTARIZE).toBeUndefined()
    const packed = calls.find((call) => call.command === 'npm' && call.args[1] === 'package:mac')
    expect(packed.env.POUTINE_NOTARIZE).toBeUndefined()
    expect(packed.env.POUTINE_RELEASE_BUILD).toBe('1')
    expect(packed.env.POUTINE_HELPER_SIGN_IDENTITY).toBe('TEST-IDENTITY')
    const synced = calls.find((call) => call.command === 'npm' && call.args[1] === 'mobile:sync')
    expect(synced.env.POUTINE_NOTARIZE).toBeUndefined()
    const archive = calls.find((call) => call.command === '/usr/bin/xcodebuild' && call.args.at(-1) === 'archive')
    expect(archive.args).toContain('ios/App/App/App.xcodeproj')
    expect(archive.args).toContain('Release')
    const exported = calls.find((call) => call.command === '/usr/bin/xcodebuild' && call.args[0] === '-exportArchive')
    expect(exported.args).not.toContain('upload')
    const tag = calls.find((call) => call.command === gitBin && call.args[1] === '-a')
    expect(tag.args).toEqual(['tag', '-a', 'v0.1.0+4242', '-m', 'Poutine 0.1.0+4242', 'HEAD'])
    expect(removed).toEqual([join(root, 'dist', 'releases', 'Poutine-0.1.0-1.app.zip')])
    const commit = calls.find((call) => call.command === gitBin && call.args[0] === 'commit')
    expect(commit.args).toEqual(['commit', '-m', 'docs: changelog for 0.1.0+4242', '--', 'CHANGELOG.md'])
    expect(tree.dirty).toBe(false)
    const changelog = writes.find((file) => file.path === join(root, 'CHANGELOG.md'))
    expect(changelog.text).toContain('Commits since `marker-newest`')
    expect(changelog.text).toContain('### fix:\n\n- fix: one')
    expect(changelog.text).toContain('### feat:\n\n- feat(ios): two')
    expect(changelog.text).toContain('### docs:\n\n- docs: three')
    expect(changelog.text).not.toContain('chore: skip')
    expect(changelog.text).not.toContain('marker-older')
    const plist = writes.find((file) => file.path.endsWith('ExportOptions.plist'))
    expect(plist.text).toContain('<string>app-store-connect</string>')
    expect(plist.text).toContain('<string>automatic</string>')
    expect(plist.text).toContain('<string>export</string>')
    expect(plist.text).not.toContain('upload')
    expect(writes.some((file) => file.path.endsWith('package.json'))).toBe(false)
    expect(readyPackage.version).toBe('0.1.0')
    expect(process.env.POUTINE_NOTARIZE).toBeUndefined()
  })

  it('builds, zips, tags and logs a --mac-only release with no iOS sync, archive or export', () => {
    const { calls, writes, logs } = harness(['--local', '--mac-only'], { POUTINE_HELPER_SIGN_IDENTITY: 'TEST-IDENTITY' })
    expect(calls.some((call) => call.command === 'npm' && call.args[1] === 'package:mac')).toBe(true)
    expect(calls.some((call) => call.command === '/usr/bin/ditto')).toBe(true)
    expect(calls.some((call) => call.command === 'npm' && call.args[1] === 'mobile:sync')).toBe(false)
    expect(calls.some((call) => call.command === '/usr/bin/xcodebuild')).toBe(false)
    expect(writes.some((file) => file.path.endsWith('ExportOptions.plist'))).toBe(false)
    expect(calls.some((call) => call.command === gitBin && call.args[1] === '-a')).toBe(true)
    expect(logs).toContain('Mac only: no iOS archive.')
  })

  it('fails closed before the gate or Apple when the notary profile is missing', () => {
    const calls = []
    expect(process.env.POUTINE_NOTARIZE).toBeUndefined()
    expect(() => runMacRelease({
      argv: [],
      env: { POUTINE_HELPER_SIGN_IDENTITY: 'TEST-IDENTITY' },
      platform: 'darwin',
      run: (command, args) => {
        calls.push([command, ...args])
        return ''
      },
      log: () => {},
      writeText: () => { throw new Error('should not write') },
    })).toThrow(notarizeProfileMessage)
    expect(calls).toEqual([])
    expect(process.env.POUTINE_NOTARIZE).toBeUndefined()
  })

  it('refuses an existing tag before the gate and does not push', () => {
    const calls = []
    expect(() => runMacRelease({
      argv: ['--local'],
      env: { POUTINE_HELPER_SIGN_IDENTITY: 'TEST-IDENTITY' },
      root: '/repo',
      platform: 'darwin',
      readPackage: () => readyPackage,
      log: () => {},
      run: (command, args) => {
        calls.push([command, ...args])
        if (command === gitBin && args[0] === 'status') return ''
        if (command === gitBin && args[0] === 'rev-list') return '4242\n'
        if (command === gitBin && args[0] === 'tag') return 'v0.1.0+4242\n'
        throw new Error(`unexpected ${command}`)
      },
    })).toThrow('release tag v0.1.0+4242 already exists')
    expect(calls.some((command) => command[0].endsWith('heavy-run.sh'))).toBe(false)
    expect(calls.some((command) => command.includes('push'))).toBe(false)
  })

  it('does not tag or zip a signed build that is missing a bundled program', () => {
    const calls = []
    expect(() => harness(['--local'], { POUTINE_HELPER_SIGN_IDENTITY: 'TEST-IDENTITY' }, { programs: false, calls })).toThrow(/bundled program missing/)
    expect(calls.some((call) => call.command === gitBin && call.args[1] === '-a')).toBe(false)
    expect(calls.some((call) => call.command === '/usr/bin/ditto')).toBe(false)
    expect(calls.some((call) => String(call.command).includes('notarytool'))).toBe(false)
  })

  it('keeps notarization off the process env and on the package step only', () => {
    const base = { POUTINE_HELPER_SIGN_IDENTITY: 'TEST', POUTINE_NOTARY_PROFILE: 'poutine-notary' }
    const notarized = releaseEnvironment(base, { local: false })
    expect(notarized.pack.POUTINE_NOTARIZE).toBe('1')
    expect(notarized.child.POUTINE_NOTARIZE).toBeUndefined()
    expect(releaseEnvironment({ ...base, POUTINE_NOTARIZE: '1' }, { local: true }).pack.POUTINE_NOTARIZE).toBeUndefined()
    expect(process.env.POUTINE_NOTARIZE).toBeUndefined()
    expect(pushCommand).toBe('git push origin main --follow-tags')
  })

  it('groups subjects, picks the milestone baseline, and keeps the last three zips', () => {
    const tags = [
      { name: 'cfg-note' },
      { name: 'marker-newest' },
      { name: 'marker-older' },
    ]
    expect(changelogBaseline(tags)).toEqual({ since: 'marker-newest', firstRelease: true })
    expect(changelogBaseline([{ name: 'cfg-note' }, { name: 'v0.1.0+9' }, ...tags])).toEqual({ since: 'v0.1.0+9', firstRelease: false })
    expect(groupChangeSubjects(['fix: a', 'feat: b', 'docs: c', 'refactor: d'])).toEqual({
      'fix:': ['fix: a'],
      'feat:': ['feat: b'],
      'docs:': ['docs: c'],
    })
    const section = changelogSection({
      version: '0.1.0',
      buildNumber: '9',
      date: '2026-11-06',
      baseline: { since: 'v0.1.0+8', firstRelease: false },
      groups: groupChangeSubjects(['fix: a']),
    })
    expect(section).toContain('## 0.1.0+9 (2026-11-06)')
    expect(section).toContain('Changes since v0.1.0+8.')
    expect(section).not.toContain('### feat:')
    expect(zipNamesToDelete([
      'Poutine-0.1.0-1.app.zip',
      'Poutine-0.1.0-10.app.zip',
      'Poutine-0.1.0-2.app.zip',
      'Poutine-0.1.0-3.app.zip',
      'notes.txt',
    ])).toEqual(['Poutine-0.1.0-1.app.zip'])
  })
})
