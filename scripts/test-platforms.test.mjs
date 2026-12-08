import { splitLines } from './lib/splitLines.mjs'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { buildProblems, buildsFirst, commandEnv, hostCommand, loadManifest, manifestProblems, packagePlatformProblems, repositoryProblems, statusOn, suiteCommands, swiftListProblems, untrackedOsConditions } from './test-platforms.mjs'

const suite = (extra) => ({ id: 'unit', files: ['**/*.test.ts'], commands: [['run']], darwin: 'run', linux: 'run', win32: 'run', ...extra })
const workers = (count) => `--maxWorkers=${count}`
const manifest = (...suites) => ({ platforms: ['darwin', 'linux', 'win32'], suites })

describe('test platform tracking (config/test-platforms.json)', () => {
  it('accounts for every test file, Swift package and OS condition in the repository', () => {
    expect(repositoryProblems()).toEqual([])
  }, 60_000)

  it('runs PoutineGitCore one test at a time on Windows, where parallel tests that block on Node stall the run', () => {
    const suite = loadManifest().suites.find((entry) => entry.id === 'swift-git')
    expect(suiteCommands(suite, 'win32')[0]).toContain('--no-parallel')
    expect(suiteCommands(suite, 'linux')[0]).not.toContain('--no-parallel')
  })

  it('keeps the Linux scope the maintainer asked for', () => {
    const on = Object.fromEntries(loadManifest().suites.map((entry) => [entry.id, statusOn(entry, 'linux').status]))
    const run = ['checks', 'typecheck', 'lint', 'swiftlint', 'vitest', 'browser', 'electron', 'python-sandbox', 'swift-sync', 'swift-git', 'swift-permission-words', 'swift-registry']
    expect(run.filter((id) => on[id] !== 'run')).toEqual([])
    expect(['mobile', 'swift-extra', 'security', 'stress', 'live', 'performance'].filter((id) => on[id] !== 'excluded')).toEqual([])
  })

  it('fails a test file with no suite or two, and an uncounted Swift package', () => {
    expect(manifestProblems(manifest(suite({})), ['a.test.ts', 'b.spec.ts'], [])).toEqual(['b.spec.ts belongs to no suite in config/test-platforms.json'])
    expect(manifestProblems(manifest(suite({}), suite({ id: 'again' })), ['a.test.ts'], [])).toEqual(['a.test.ts belongs to more than one suite: unit, again'])
    expect(manifestProblems(manifest(suite({})), ['a.test.ts'], ['swift/New'])).toEqual(['Swift package swift/New must belong to exactly one suite (it is in 0)'])
  })

  it('fails a suite that leaves a system out or gives no reason', () => {
    expect(manifestProblems(manifest(suite({ win32: undefined, linux: { excluded: ' ' } })), ['a.test.ts'], [])).toEqual([
      'suite unit is excluded on linux without a reason',
      'suite unit does not say whether it runs on win32',
    ])
  })

  it('fails an OS skip that does not use the helpers, and an early return that reports a pass', () => {
    expect(untrackedOsConditions('a.test.ts', "itUnlessMissing(process.platform !== 'darwin' && 'mac')('x', () => {})")).toHaveLength(1)
    expect(untrackedOsConditions('a.e2e.ts', "  test.skip(process.platform !== 'darwin', 'mac')")).toHaveLength(1)
    expect(untrackedOsConditions('a.test.ts', "  it('x', () => {\n    if (hostPlatform() !== 'win32') return\n")).toHaveLength(1)
    expect(untrackedOsConditions('a.test.ts', "itOnOs(['darwin'], 'mac')('x', () => {})\nonlyOnOs(test, ['darwin'], 'mac')")).toEqual([])
    expect(untrackedOsConditions('a.test.ts', "function helper() {\n  if (process.platform !== 'win32') return\n}")).toEqual([])
  })

  it('fails a Swift exclusion of a file that is not there', () => {
    expect(swiftListProblems({ PoutineGitCoreTests: { darwinOnly: { 'GoneTests.swift': 'why' } } })).toEqual(['config/swift-test-platforms.json: swift/PoutineGitCore/Tests/PoutineGitCoreTests/GoneTests.swift does not exist'])
  })

  it('knows only macOS-only entries: there is no list of tests one other system skips', () => {
    expect(swiftListProblems({ PoutineGitCoreTests: { linux: {} } })).toEqual(['config/swift-test-platforms.json: PoutineGitCoreTests.linux is not darwinOnly or darwinOnlyTests'])
  })

  it('runs a sharded suite in shards, with the heavy files by themselves', () => {
    expect(suiteCommands({ commands: [['vitest', 'run']], shards: 2, shardWorkers: 2, apartWorkers: 1, apart: ['heavy.test.ts'] })).toEqual([
      ['vitest', 'run', '--shard=1/2', workers(2), '--project=!apart'],
      ['vitest', 'run', '--shard=2/2', workers(2), '--project=!apart'],
      ['vitest', 'run', 'heavy.test.ts', workers(1)],
    ])
  })

  it('builds a Swift package that has no test target instead of testing it, and the manifest names only its own packages', () => {
    const suite = loadManifest().suites.find((entry) => entry.id === 'swift-mac')
    const commands = suiteCommands(suite, 'darwin')
    expect(commands).toContainEqual(['swift', 'build', '--package-path', 'mac/ShareExtension', '-j', '4'])
    expect(commands.filter((command) => command[1] === 'test').map((command) => command[3])).toEqual(['mac/BluetoothSyncHelper', 'mac/SandboxHelper'])
    const stray = { suites: [{ id: 'x', title: 'x', swiftPackage: ['a'], swiftBuildOnly: ['b'], darwin: 'run', linux: 'run', win32: 'run' }], platforms: ['darwin', 'linux', 'win32'] }
    expect(manifestProblems(stray, [], ['a', 'b']).join('\n')).toContain('swiftBuildOnly b is not one of its swiftPackage entries')
  })

  it('leaves the files that run apart out of every shard, as vitest itself lists them', () => {
    const suite = loadManifest().suites.find((entry) => entry.id === 'vitest')
    const commands = suiteCommands(suite, 'linux')
    // The files a command would run: the same arguments, given to `vitest list`.
    const listed = ([, vitest, , ...args]) => execFileSync(process.execPath, [vitest, 'list', '--filesOnly', ...args.filter((arg) => !/^--(shard|maxWorkers)=/u.test(arg))], { encoding: 'utf8' })
    const inShards = listed(commands[0])
    // The runner ends with one command per file that runs apart, in the manifest's order.
    const byThemselves = commands.slice(-suite.apart.length)
    for (const [index, file] of suite.apart.entries()) {
      expect(inShards, file).not.toContain(file)
      expect(listed(byThemselves[index]), file).toContain(file)
    }
    expect(inShards).toContain('scripts/test-platforms.test.mjs')
  }, 30_000)
  it('gives capped commands a heap the typed lint fits in, and keeps one already set', () => {
    expect(commandEnv(true, { A: '1' })).toEqual({ A: '1', NODE_OPTIONS: '--max-old-space-size=4096' })
    expect(commandEnv(true, { NODE_OPTIONS: '--x' })).toEqual({ NODE_OPTIONS: '--x' })
    expect(commandEnv(false, {})).toEqual({})
    // Inside the Swift wrapper nothing may wrap again; outside it the wrapper stays for the tools to use.
    expect(commandEnv(false, { POUTINE_SWIFT_WRAPPER: '/tools/swift-env' }, true)).toEqual({ POUTINE_SWIFT_WRAPPER: '' })
    expect(commandEnv(false, { POUTINE_SWIFT_WRAPPER: '/tools/swift-env' })).toEqual({ POUTINE_SWIFT_WRAPPER: '/tools/swift-env' })
  })
})

describe('a suite whose tests launch the built app builds it first', () => {
  const harness = "import { launchWithControlSocket } from '../tests/electron/electronHarness'\n"
  const vitestSuite = suite({ files: ['**/*.test.ts'], commands: [['node', 'node_modules/vitest/vitest.mjs', 'run']] })

  it('fails a suite that holds such a test and neither builds nor runs under a runner that builds', () => {
    expect(buildProblems(manifest(vitestSuite), { 'electron/crash.chaos.test.ts': harness, 'src/a.test.ts': 'plain\n' })).toEqual(['suite unit: electron/crash.chaos.test.ts launches the built app, so the suite must build it first ("build")'])
    expect(buildProblems(manifest({ ...vitestSuite, build: [['electron-vite', 'build']] }), { 'electron/crash.chaos.test.ts': harness })).toEqual([])
    expect(buildProblems(manifest(suite({ files: ['**/*.e2e.ts'], commands: [['node', 'node_modules/@playwright/test/cli.js', 'test']] })), { 'tests/electron/a.e2e.ts': harness })).toEqual([])
  })

  it('runs the build commands in order and stops at the first that fails, so no test runs on a missing build', async () => {
    const ran = []
    const runner = (failing) => async (command) => { ran.push(command[0]); return command[0] !== failing }
    expect(await buildsFirst({ build: [['one'], ['two']] }, runner(null))).toBe(true)
    expect(await buildsFirst({ build: [['one'], ['two']] }, runner('one'))).toBe(false)
    expect(ran).toEqual(['one', 'two', 'one'])
    expect(await buildsFirst({}, runner(null))).toBe(true)
  })

  it('builds the app before any Vitest command, also on a run that names the suite alone', () => {
    const out = execFileSync(process.execPath, ['scripts/test-platforms.mjs', 'run', '--suite', 'vitest', '--dry-run', '--platform', 'linux'], { encoding: 'utf8' })
    const steps = splitLines(out).filter((line) => line.startsWith('== vitest: '))
    expect(steps[0]).toBe('== vitest: build: node node_modules/electron-vite/bin/electron-vite.js build')
    expect(steps.slice(1).every((line) => line.includes('vitest.mjs run'))).toBe(true)
  })
})

describe('hostCommand', () => {
  it('names the npm and npx batch files on Windows and leaves other commands and systems alone', () => {
    expect(hostCommand(['npm', 'run', 'lint'], 'win32')).toEqual(['npm.cmd', 'run', 'lint'])
    expect(hostCommand(['npx', 'tsc', '-b'], 'win32')).toEqual(['npx.cmd', 'tsc', '-b'])
    expect(hostCommand(['node', 'x.mjs'], 'win32')).toEqual(['node', 'x.mjs'])
    expect(hostCommand(['npm', 'run', 'lint'], 'linux')).toEqual(['npm', 'run', 'lint'])
  })
})

describe('a package that says it builds on a system (PORT-2)', () => {
  const suite = { id: 's', swiftPackage: 'swift/A', darwin: 'run', linux: { excluded: 'later' }, win32: 'run' }
  const text = '#if os(Windows) || os(Linux)\n#endif\n'

  it('must run its tests there', () => {
    expect(packagePlatformProblems({ suites: [suite] }, () => text)).toEqual(['suite s: swift/A/Package.swift has conditions for linux, so the suite must "run" there'])
    expect(packagePlatformProblems({ suites: [{ ...suite, linux: 'run' }] }, () => text)).toEqual([])
    expect(packagePlatformProblems({ suites: [suite] }, () => '// portable')).toEqual([])
  })
})
