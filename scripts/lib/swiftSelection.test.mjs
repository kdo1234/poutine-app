import { splitLines } from './splitLines.mjs'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { delimiter, join } from 'node:path'
import { hostPlatform } from '../../electron/platform/host.ts'
import { describe, expect, it } from 'vitest'
import { summarizeSwiftOutput } from './gate-summaries.mjs'
import { swiftSkipArgs } from './slowTests.mjs'
import { affectsSimulatorBuild, affectsUiTestBuild, swiftStepLabel, parsePackageDependencies, selectSwiftGates, swiftSelectionOn, swiftTestCommands, testedSwiftPackages, withDependents, pathPieceSets } from './swiftSelection.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const onMac = (args) => swiftTestCommands(args, { platform: 'darwin' })

const temp = useTempDirs('poutine-', { until: 'all' })

// A fixture copy of the repo's package graph, written as Package.swift text.
const fixturePackages = {
  'swift/PoutineSyncCore': '',
  'swift/PoutineGitCore': '  dependencies: [\n    .package(path: "../PoutineSyncCore"),\n  ],',
  'swift/PoutineIndexCore': '.package(path: "../PoutineSyncCore")',
  'ios/PoutineMobileCore': [
    '.package(path: "../../swift/PoutineSyncCore"),',
    '.package(path: "../../swift/PoutineGitCore"),',
    '.package(path: "../../swift/PoutineIndexCore"),',
    '.package(path: "../PoutineWatchCore"),',
  ].join('\n'),
  'ios/PoutineSpeechCore': '',
  'ios/PoutineWatchCore': '.package(path: "../../swift/PoutineSyncCore")',
  'ios/PoutineListeningCore': '.package(url: "https://example.invalid/x", from: "1.0.0")',
  'ios/PoutinePlugins': [
    '.package(path: "../PoutineMobileCore"),',
    '.package(path: "../PoutineSpeechCore"),',
    '.package(name: "Listening", path: "../PoutineListeningCore"),',
    '.package(path: "../../swift/PoutineSyncCore"),',
    '.package(path: "../../swift/PoutineGitCore"),',
  ].join('\n'),
  'mac/BluetoothSyncHelper': '.package(path: "../../swift/PoutineSyncCore"), .package(path: "../../swift/PoutineGitCore"), .package(path: "../../ios/PoutineSpeechCore")',
  'mac/SandboxHelper': '',
  'mac/ShareExtension': '.package(path: "../../swift/PoutineSyncCore")',
}
const dependencies = Object.fromEntries(Object.entries(fixturePackages).map(([dir, text]) => [dir, parsePackageDependencies(dir, text)]))
const mentionsOf = (table = {}) => (path) => table[path] ?? []
const select = (changed, mentions = {}) => selectSwiftGates(changed, { dependencies, mentions: mentionsOf(mentions) })

describe('swift gate selection', () => {
  it('parses .package(path:) lines into repo-relative package dirs', () => {
    expect(dependencies['ios/PoutineMobileCore']).toEqual(['swift/PoutineSyncCore', 'swift/PoutineGitCore', 'swift/PoutineIndexCore', 'ios/PoutineWatchCore'])
    expect(dependencies['ios/PoutinePlugins']).toContain('ios/PoutineListeningCore')
    expect(dependencies['ios/PoutineListeningCore']).toEqual([])
    expect(dependencies['swift/PoutineGitCore']).toEqual(['swift/PoutineSyncCore'])
  })

  it('adds the transitive dependents', () => {
    expect([...withDependents(['ios/PoutineSpeechCore'], dependencies)].sort()).toEqual(['ios/PoutinePlugins', 'ios/PoutineSpeechCore', 'mac/BluetoothSyncHelper'])
    expect(withDependents(['swift/PoutineIndexCore'], dependencies)).toContain('ios/PoutinePlugins')
  })

  it('runs nothing for a JS-only or a docs-only change', () => {
    for (const changed of [['src/domain/note.ts', 'package.json', 'scripts/gate.mjs'], ['docs/technical-guide.md', 'swift/PoutineSyncCore/README.md', 'ios/README.md']]) {
      expect(select(changed)).toEqual({ lint: false, packages: [], simulatorBuild: false, uiTestBuild: false, reason: 'swift: nothing Swift-related changed' })
    }
  })

  it('runs SyncCore and every package that depends on it, and the simulator build, for a SyncCore source change', () => {
    const result = select(['swift/PoutineSyncCore/Sources/PoutineSyncCore/VaultIdentity.swift'])
    expect(result.lint).toBe(true)
    expect(result.packages).toEqual(['swift/PoutineSyncCore', 'swift/PoutineGitCore', 'swift/PoutineIndexCore', 'ios/PoutineMobileCore', 'ios/PoutineWatchCore', 'mac/BluetoothSyncHelper'])
    expect(result.simulatorBuild).toBe(true)
    expect(result.reason).toContain('dependents swift/PoutineGitCore')
  })

  it('runs only BluetoothSyncHelper and no simulator build for a change there', () => {
    const result = select(['mac/BluetoothSyncHelper/Sources/PoutineBluetoothSyncHelperCore/HelperProtocol.swift'])
    expect(result).toMatchObject({ lint: true, packages: ['mac/BluetoothSyncHelper'], simulatorBuild: false })
  })

  it('runs the packages whose Swift files mention a changed shared contract file', () => {
    const result = select(['shared/contracts/merge/files.json'], { 'shared/contracts/merge/files.json': ['swift/PoutineGitCore'] })
    expect(result).toMatchObject({ lint: false, packages: ['swift/PoutineGitCore'], simulatorBuild: false })
    expect(result.reason).toContain('shared paths read by swift/PoutineGitCore')
    expect(select(['shared/contracts/merge/files.json']).packages).toEqual([])
  })

  it('lints and builds for the simulator for a .swift change in a package without tests', () => {
    expect(select(['ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanSyncPlugin.swift'])).toMatchObject({ lint: true, packages: [], simulatorBuild: true })
  })

  it('treats a Package.swift or Package.resolved change as a change to that package', () => {
    expect(select(['ios/PoutineSpeechCore/Package.swift']).packages).toEqual(['ios/PoutineSpeechCore', 'mac/BluetoothSyncHelper'])
    expect(select(['swift/PoutineIndexCore/Package.resolved']).packages).toEqual(['swift/PoutineIndexCore', 'ios/PoutineMobileCore'])
    expect(select(['swift/PoutineIndexCore/Package.resolved']).lint).toBe(false)
  })

  it('runs every package and lint when the runner, the lint config or this selection changes', () => {
    for (const file of ['scripts/run-swift-tests.mjs', '.swiftlint.yml', 'scripts/lib/swiftSelection.mjs']) {
      expect(select([file])).toMatchObject({ lint: true, packages: testedSwiftPackages })
    }
    expect(select(['.swiftformat'])).toMatchObject({ lint: true, packages: [] })
  })

  it('builds for the simulator only for iOS, shared Swift, native contracts, Capacitor config and the build scripts', () => {
    for (const file of ['ios/App/App/AppDelegate.swift', 'ios/App/App/App.xcodeproj/project.pbxproj', 'swift/PoutineGitCore/Package.resolved', 'shared/contracts/native/plugins/PoutineGit.json', 'capacitor.config.json', 'scripts/patch-ios-config.mjs', 'scripts/lib/mobile-build-check-runner.mjs', 'scripts/mobile-simulator-build-check.mjs']) {
      expect(affectsSimulatorBuild(file), file).toBe(true)
    }
    for (const file of ['ios/App/App/App/public/index.html', 'ios/README.md', 'swift/PoutineSyncCore/README.md', 'mac/SandboxHelper/Sources/main.swift', 'src/app/App.tsx', 'shared/contracts/merge/files.json', 'docs/technical-guide.md']) {
      expect(affectsSimulatorBuild(file), file).toBe(false)
    }
  })

  it('compiles the UI-test targets only for UI-test, app, shared Swift, contract and build-check changes', () => {
    for (const file of ['ios/App/App/AppUITests/QuickCaptureUITests.swift', 'ios/WatchQuickCapture/UITests/PoutineWatchUITests.swift', 'ios/App/App/AppDelegate.swift', 'ios/App/App/App.xcodeproj/project.pbxproj', 'swift/PoutineGitCore/Sources/X.swift', 'shared/contracts/native/plugins/PoutineGit.json', 'scripts/lib/mobile-build-check-runner.mjs', 'scripts/mobile-simulator-build-check.mjs']) {
      expect(affectsUiTestBuild(file), file).toBe(true)
    }
    for (const file of ['capacitor.config.json', 'scripts/patch-ios-config.mjs', 'ios/App/App/App/public/index.html', 'ios/README.md', 'src/app/App.tsx', 'docs/technical-guide.md']) {
      expect(affectsUiTestBuild(file), file).toBe(false)
    }
    expect(select(['capacitor.config.json'])).toMatchObject({ simulatorBuild: true, uiTestBuild: false })
    expect(select(['ios/App/App/AppUITests/AppUITests.swift'])).toMatchObject({ simulatorBuild: true, uiTestBuild: true })
  })

  it('holds the same lock on Linux through flock, and runs the toolchain through its wrapper there', () => {
    const args = ['--packages', 'swift/PoutineRegistry', '--scratch-root', '/s']
    expect(swiftTestCommands(args, { platform: 'linux', wrapper: '/tools/swift-env' }).map(([command, rest]) => [command, rest.slice(0, 4)])).toEqual([
      ['npm', ['run', 'swift:lint']],
      ['mkdir', ['-p', '/s']],
      // A Linux command line, so its paths have `/` on whichever system runs this test.
      ['flock', ['/s/PoutineRegistry.lock', '/tools/swift-env', 'swift', 'test']],
    ])
    expect(swiftTestCommands(args, { platform: 'win32' }).map(([command]) => command)).toEqual(['mkdir', 'swift'])
  })

  it('names what a system cannot run instead of dropping it (PORT-2)', () => {
    const wanted = { lint: true, packages: ['swift/PoutineSyncCore', 'ios/PoutineMobileCore'], simulatorBuild: true, uiTestBuild: false }
    expect(swiftSelectionOn(wanted, 'linux', ['swift/PoutineSyncCore'])).toEqual({
      selection: { ...wanted, packages: ['swift/PoutineSyncCore'], simulatorBuild: false },
      deferred: ['swift:format:check', 'ios/PoutineMobileCore', 'ios:simulator'],
    })
    expect(swiftSelectionOn(wanted, 'darwin', wanted.packages)).toEqual({ selection: wanted, deferred: [] })
  })

  it('maps run-swift-tests arguments to commands, and no arguments to everything', () => {
    const all = onMac([])
    expect(all.slice(0, 2)).toEqual([['npm', ['run', 'swift:format:check']], ['npm', ['run', 'swift:lint']]])
    expect(all.slice(2).map(([, args]) => args[2])).toEqual(testedSwiftPackages)
    expect(onMac(['--packages', 'mac/SandboxHelper,swift/PoutineSyncCore', '--no-lint'])).toEqual([
      ['swift', ['test', '--package-path', 'swift/PoutineSyncCore', '--disable-automatic-resolution']],
      ['swift', ['test', '--package-path', 'mac/SandboxHelper', '--disable-automatic-resolution']],
    ])
    expect(onMac(['--packages', ''])).toHaveLength(2)
    // --skip-slow adds the slow-test filters of each package (scripts/lib/slowTests.mjs); a package without slow tests gets none.
    expect(onMac(['--packages', 'mac/SandboxHelper,swift/PoutineIndexCore', '--no-lint', '--skip-slow'])).toEqual([
      ['swift', ['test', '--package-path', 'swift/PoutineIndexCore', '--disable-automatic-resolution', ...swiftSkipArgs('swift/PoutineIndexCore')]],
      ['swift', ['test', '--package-path', 'mac/SandboxHelper', '--disable-automatic-resolution']],
    ])
    expect(swiftSkipArgs('swift/PoutineIndexCore').length).toBeGreaterThan(0)
    // A reduced entry runs under env with its smaller setting instead of being skipped.
    expect(onMac(['--packages', 'swift/PoutineGitCore', '--no-lint', '--skip-slow'])).toEqual([
      ['env', ['POUTINE_FUZZ_SEEDS=5', 'swift', 'test', '--package-path', 'swift/PoutineGitCore', '--disable-automatic-resolution', ...swiftSkipArgs('swift/PoutineGitCore')]],
    ])
    expect(onMac(['--packages', 'swift/PoutineGitCore', '--no-lint', '--skip-slow', '--scratch-root', '/s'])[1][1].slice(2, 5)).toEqual(['env', 'POUTINE_FUZZ_SEEDS=5', 'swift'])
    expect(onMac(['--packages', 'swift/PoutineGitCore', '--no-lint'])).toEqual([['swift', ['test', '--package-path', 'swift/PoutineGitCore', '--disable-automatic-resolution']]])
    expect(onMac(['--packages', 'swift/PoutineGitCore', '--no-lint', '--parallel'])).toEqual([['swift', ['test', '--package-path', 'swift/PoutineGitCore', '--disable-automatic-resolution', '--parallel', '--num-workers', '12']]])
    expect(onMac(['--packages=', '--no-lint'])).toEqual([])
    expect(() => onMac(['--packages', 'ios/PoutinePlugins'])).toThrow('unknown Swift package')
    expect(() => onMac(['--bogus'])).toThrow('unknown argument')
  })

  it('builds each package in its own kept scratch folder under a lock when given a scratch root', () => {
    expect(onMac(['--packages', 'swift/PoutineGitCore,mac/SandboxHelper', '--no-lint', '--scratch-root', '/cache/swift-build'])).toEqual([
      ['mkdir', ['-p', '/cache/swift-build']],
      ['lockf', ['-k', '/cache/swift-build/PoutineGitCore.lock', 'swift', 'test', '--package-path', 'swift/PoutineGitCore', '--disable-automatic-resolution', '--scratch-path', '/cache/swift-build/PoutineGitCore']],
      ['lockf', ['-k', '/cache/swift-build/SandboxHelper.lock', 'swift', 'test', '--package-path', 'mac/SandboxHelper', '--disable-automatic-resolution', '--scratch-path', '/cache/swift-build/SandboxHelper']],
    ])
    expect(new Set(testedSwiftPackages.map((dir) => dir.split('/').at(-1))).size).toBe(testedSwiftPackages.length)
    expect(onMac(['--packages', '', '--no-lint', '--scratch-root', '/cache/swift-build'])).toEqual([])
    expect(() => onMac(['--scratch-root', 'relative'])).toThrow('absolute')
  })

  it('runs every package after one fails, and ends with PASS/FAIL per package', () => {
    const bin = temp.make('poutine-fake-swift-')
    const calls = join(bin, 'calls.txt')
    try {
      // A fake swift that fails for PoutineSyncCore and passes everything else.
      // Windows cannot exec a shebang script. A copy of python.exe named swift.exe loads sitecustomize.py and exits (PORT-1).
      if (hostPlatform() === 'win32') {
        const python = spawnSync('where.exe', ['python'], { encoding: 'utf8' }).stdout.split(/\r?\n/u).map((line) => line.trim()).find((line) => line.toLowerCase().endsWith('python.exe') && !line.toLowerCase().includes('windowsapps'))
        if (!python) throw new Error('python.exe is required to stand in for swift on Windows')
        copyFileSync(python, join(bin, 'swift.exe'))
        writeFileSync(join(bin, 'sitecustomize.py'), `import os, sys\nline = " ".join(sys.argv)\nopen(${JSON.stringify(calls)}, "ab").write((line + "\\n").encode("utf-8"))\nif "PoutineSyncCore" in line:\n    sys.stdout.buffer.write(b"error: planted\\n")\n    sys.stdout.buffer.flush()\n    os._exit(1)\nsys.stdout.buffer.flush()\nos._exit(0)\n`)
      } else {
        writeFileSync(join(bin, 'swift'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(calls)}\ncase "$*" in *PoutineSyncCore*) echo "error: planted"; exit 1;; esac\nexit 0\n`)
        chmodSync(join(bin, 'swift'), 0o755)
      }
      const result = spawnSync(process.execPath, ['scripts/run-swift-tests.mjs', '--no-lint', '--packages', 'swift/PoutineSyncCore,mac/SandboxHelper'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
          // Linux's toolchain wrapper would put the real swift ahead of the stand-in.
          POUTINE_SWIFT_WRAPPER: '',
          ...(hostPlatform() === 'win32' ? { PYTHONPATH: bin, PYTHONNOUSERSITE: '1' } : {}),
        },
      })
      expect(result.status).toBe(1)
      expect(splitLines(readFileSync(join(bin, 'calls.txt'), 'utf8').trim())).toEqual(['test --package-path swift/PoutineSyncCore --disable-automatic-resolution', 'test --package-path mac/SandboxHelper --disable-automatic-resolution'])
      expect(result.stdout).toMatch(/FAIL swift\/PoutineSyncCore \(\d+ s\)\nPASS mac\/SandboxHelper \(\d+ s\)/u)
      const summary = summarizeSwiftOutput(result.stdout)
      expect(summary.counts).toBe('1 of 2 Swift steps passed')
      expect(summary.failures[0]).toMatch(/^ {2}FAIL swift\/PoutineSyncCore/u)
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
    expect(swiftStepLabel('npm', ['run', 'swift:lint'])).toBe('swift:lint')
    expect(swiftStepLabel('mkdir', ['-p', '/x'])).toBeNull()
    expect(swiftStepLabel('lockf', ['-k', '/x.lock', 'swift', 'test', '--package-path', 'ios/PoutineWatchCore'])).toBe('ios/PoutineWatchCore')
  })

  it('spells a shared path whole or cut into consecutive pieces, whole words from three pieces', () => {
    expect(pathPieceSets('shared/x.json')).toEqual([{ pieces: ['shared/x.json'], wholeWords: false }, { pieces: ['shared', 'x.json'], wholeWords: false }])
    const sets = pathPieceSets('shared/contracts/person/policy.json')
    expect(sets).toHaveLength(8)
    expect(sets).toContainEqual({ pieces: ['shared/contracts', 'person', 'policy.json'], wholeWords: true })
    expect(sets).toContainEqual({ pieces: ['shared/contracts/person', 'policy.json'], wholeWords: false })
  })
})
