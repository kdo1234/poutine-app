// Which Swift gates a change set needs: SwiftFormat + SwiftLint, `swift test` for the affected
// packages, and the iOS simulator build. Pure: the caller supplies the package graph and a
// lookup of which packages' Swift files mention a repo path (shared contract JSON that Swift
// tests read at runtime). scripts/gate.mjs builds both; scripts/run-swift-tests.mjs runs the result.
import { basename, posix } from 'node:path'
import { hostPlatform } from '../../electron/platform/host.ts'
import { resolveUnderPath } from '../../src/domain/vaultPathIdentity.ts'
import { swiftCommitGateEnv, swiftSkipArgs } from './slowTests.mjs'

/** Packages `swift test` runs, in run order (ios/PoutinePlugins and mac/ShareExtension have no tests here). */
export const testedSwiftPackages = [
  'swift/PoutineFileProtection',
  'swift/PoutinePermissionWords',
  'swift/PoutineRegistry',
  'swift/PoutineSyncCore',
  'swift/PoutineGitCore',
  'swift/PoutineIndexCore',
  'ios/PoutineMobileCore',
  'ios/PoutineSpeechCore',
  'ios/PoutineWatchCore',
  'ios/PoutineListeningCore',
  'mac/BluetoothSyncHelper',
  'mac/SandboxHelper',
]

/** A change to one of these can affect every package's run. */
const everyPackageFiles = new Set(['scripts/run-swift-tests.mjs', '.swiftlint.yml', 'scripts/lib/swiftSelection.mjs'])
const lintConfigFiles = new Set(['.swiftlint.yml', '.swiftformat', 'scripts/run-swiftlint.mjs', 'scripts/run-swiftformat-check.mjs'])
const simulatorScripts = new Set([
  'scripts/lib/mobile-build-check-runner.mjs',
  'scripts/mobile-simulator-build-check.mjs',
  'scripts/patch-ios-config.mjs',
])

/** Repo-relative package directories a Package.swift at `packageDir` names with `.package(path:)`. */
export function parsePackageDependencies(packageDir, text) {
  const deps = []
  for (const match of text.matchAll(/\.package\(\s*(?:name:\s*"[^"]*"\s*,\s*)?path:\s*"([^"]+)"/gu)) {
    deps.push(posix.normalize(posix.join(packageDir, match[1])))
  }
  return deps
}

/** The package directory (longest prefix) holding `file`, or undefined. */
function packageOf(file, packages) {
  let best
  for (const dir of packages) {
    if ((file === dir || file.startsWith(`${dir}/`)) && (!best || dir.length > best.length)) best = dir
  }
  return best
}

/** `packages` plus every package that depends on one of them, directly or not. */
export function withDependents(packages, dependencies) {
  const selected = new Set(packages)
  let grew = true
  while (grew) {
    grew = false
    for (const [dir, deps] of Object.entries(dependencies)) {
      if (!selected.has(dir) && deps.some((dep) => selected.has(dep))) {
        selected.add(dir)
        grew = true
      }
    }
  }
  return selected
}

/**
 * The ways a Swift test can spell `path`: whole, or cut into consecutive pieces it joins at run
 * time (`appendingPathComponent`). A cut into three or more pieces matches whole words only, so a
 * short directory piece (`person`, `merge`) never matches inside a longer identifier.
 */
export function pathPieceSets(path) {
  const parts = path.split('/')
  const sets = []
  for (let cuts = 0; cuts < 2 ** (parts.length - 1); cuts += 1) {
    const pieces = [parts[0]]
    for (let index = 1; index < parts.length; index += 1) {
      if (cuts & (1 << (index - 1))) pieces.push(parts[index])
      else pieces[pieces.length - 1] += `/${parts[index]}`
    }
    sets.push({ pieces, wholeWords: pieces.length > 2 })
  }
  return sets
}

/** True when a change to `file` can change what the iOS simulator build produces. */
export function affectsSimulatorBuild(file) {
  if (simulatorScripts.has(file) || /^capacitor\.config\.[^/]+$/u.test(file)) return true
  if (file.startsWith('shared/contracts/native/')) return true
  if (file.endsWith('.md')) return false
  if (file.startsWith('ios/')) return !file.startsWith('ios/App/App/App/public/')
  return file.startsWith('swift/')
}

/**
 * True when a change to `file` can stop the iOS UI-test targets (AppUITests, PoutineWatchUITests)
 * compiling: their own sources and the app sources, project, shared Swift and native contracts
 * they build against, and the build-check scripts that run the compile. Capacitor config and
 * patch-ios-config.mjs change the app build, not what the UI-test targets compile.
 */
export function affectsUiTestBuild(file) {
  if (file === 'scripts/lib/mobile-build-check-runner.mjs' || file === 'scripts/mobile-simulator-build-check.mjs') return true
  if (file === 'scripts/patch-ios-config.mjs' || /^capacitor\.config\.[^/]+$/u.test(file)) return false
  return affectsSimulatorBuild(file)
}

/**
 * The Swift gates for `changed` (repo-relative paths).
 * `dependencies`: package dir -> package dirs it depends on (every Package.swift, tested or not).
 * `mentions(path)`: tested package dirs whose Swift files mention that repo path.
 */
export function selectSwiftGates(changed, { dependencies, mentions }) {
  const packageDirs = Object.keys(dependencies)
  const lintFiles = changed.filter((file) => file.endsWith('.swift') || lintConfigFiles.has(file))
  const everyFile = changed.find((file) => everyPackageFiles.has(file))
  const reasons = []
  let packages
  if (everyFile) {
    packages = [...testedSwiftPackages]
    reasons.push(`every package (${everyFile})`)
  } else {
    const containing = new Set()
    for (const file of changed) {
      if (file.endsWith('.md')) continue
      const dir = packageOf(file, packageDirs)
      if (dir) containing.add(dir)
    }
    const affected = withDependents(containing, dependencies)
    const mentioned = new Set()
    for (const file of changed.filter((path) => path.startsWith('shared/'))) {
      for (const dir of mentions(file)) if (!affected.has(dir)) mentioned.add(dir)
    }
    packages = testedSwiftPackages.filter((dir) => affected.has(dir) || mentioned.has(dir))
    if (containing.size) reasons.push(`changed ${[...containing].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join(', ')}`)
    const dependents = packages.filter((dir) => affected.has(dir) && !containing.has(dir))
    if (dependents.length) reasons.push(`dependents ${dependents.join(', ')}`)
    if (mentioned.size) reasons.push(`shared paths read by ${[...mentioned].join(', ')}`)
  }
  const lint = Boolean(everyFile) || lintFiles.length > 0
  const simulatorFile = changed.find(affectsSimulatorBuild)
  const parts = []
  if (lint) parts.push(`lint (${everyFile ?? lintFiles[0]})`)
  parts.push(packages.length ? `swift test ${packages.length}: ${reasons.join('; ')}` : 'no swift test')
  if (simulatorFile) parts.push(`simulator build (${simulatorFile})`)
  const none = !lint && packages.length === 0 && !simulatorFile
  return {
    lint,
    packages,
    simulatorBuild: Boolean(simulatorFile),
    uiTestBuild: changed.some(affectsUiTestBuild),
    reason: none ? 'swift: nothing Swift-related changed' : `swift: ${parts.join('; ')}`,
  }
}

/** The command prefix that holds `file` locked while a command runs. Windows runs one gate at a time. */
export function fileLock(platform, file) {
  if (platform === 'darwin') return ['lockf', '-k', file]
  return platform === 'linux' ? ['flock', file] : []
}

/** The Swift style checks a system can run: SwiftFormat is checked on macOS, and SwiftLint has no Windows build. */
export function swiftLintScripts(platform) {
  if (platform === 'darwin') return ['swift:format:check', 'swift:lint']
  return platform === 'linux' ? ['swift:lint'] : []
}

/**
 * The part of a selection that can run on `platform` (`packagesHere`: the packages
 * config/test-platforms.json runs there), and the names of the steps that cannot. Those are not
 * dropped: scripts/platform-verify.mjs requires them from a system that can before a landing (PORT-2).
 */
export function swiftSelectionOn(selection, platform, packagesHere) {
  const packages = selection.packages.filter((dir) => packagesHere.includes(dir))
  const lint = selection.lint && swiftLintScripts(platform).length > 0
  const simulatorBuild = selection.simulatorBuild && platform === 'darwin'
  const deferred = [
    ...(selection.lint ? ['swift:format:check', 'swift:lint'].filter((script) => !swiftLintScripts(platform).includes(script)) : []),
    ...selection.packages.filter((dir) => !packagesHere.includes(dir)),
    ...(selection.simulatorBuild && !simulatorBuild ? ['ios:simulator'] : []),
  ]
  return { selection: { ...selection, packages, lint, simulatorBuild }, deferred }
}

/**
 * The name run-swift-tests.mjs reports a step under: the package of a `swift test`, the npm
 * script of a lint step, or null for a setup step (`mkdir`).
 */
export function swiftStepLabel(command, args) {
  if (command === 'npm') return args.at(-1)
  const at = args.indexOf('--package-path')
  return at >= 0 ? args[at + 1] : null
}

/**
 * `swift test` arguments for `dir`. A run uses only the versions in the package's
 * Package.resolved and fails when it is out of date: plain `swift test` re-resolves and rewrites
 * the committed file in whichever worktree runs it (swift-crypto 4.5.0 -> 4.5.2 once).
 */
export function swiftTestArgs(dir, extra = []) {
  return ['test', '--package-path', dir, '--disable-automatic-resolution', ...extra]
}

/**
 * GH10: `--parallel` runs each package's tests in 12 workers. Opt-in only (POUTINE_SWIFT_PARALLEL=1
 * on a full gate, with the slow tests): some suites share files, ports or state, and 12 workers
 * inside a merge gate add the CPU pressure the Swift tests already fail under.
 */
export const swiftParallelArgs = ['--parallel', '--num-workers', '12']

/**
 * The commands scripts/run-swift-tests.mjs runs for its arguments. No arguments: lint and every
 * package. `--packages a,b` limits the tests (empty: none), `--no-lint` skips format and lint.
 * `--scratch-root <dir>` builds each package in `<dir>/<package name>` (kept across runs, so builds
 * are incremental) under `lockf` on `<dir>/<package name>.lock`, so two runs never share a build.
 * `--skip-slow` passes `--skip` filters for the package's slow tests and runs the reduced ones
 * under `env` with their smaller settings (scripts/lib/slowTests.mjs). `--parallel` adds
 * `swiftParallelArgs` (GH10, opt-in).
 */
export function swiftTestCommands(argv, { platform = hostPlatform(), wrapper = process.env.POUTINE_SWIFT_WRAPPER } = {}) {
  let packages = testedSwiftPackages
  let parallel = false
  let lint = true
  let scratchRoot = null
  let skipSlow = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--no-lint') lint = false
    else if (arg === '--skip-slow') skipSlow = true
    else if (arg === '--parallel') parallel = true
    else if (arg === '--scratch-root') {
      scratchRoot = argv[++index]
      if (!scratchRoot || !scratchRoot.startsWith('/')) throw new Error('--scratch-root needs an absolute directory')
    }
    else if (arg === '--packages' || arg.startsWith('--packages=')) {
      const value = arg === '--packages' ? argv[++index] : arg.slice('--packages='.length)
      if (value === undefined) throw new Error('--packages needs a comma-separated list (it may be empty)')
      packages = value.split(',').map((dir) => dir.trim()).filter(Boolean)
      const unknown = packages.filter((dir) => !testedSwiftPackages.includes(dir))
      if (unknown.length) throw new Error(`unknown Swift package(s) ${unknown.join(', ')}; known: ${testedSwiftPackages.join(', ')}`)
      packages = testedSwiftPackages.filter((dir) => packages.includes(dir))
    } else throw new Error(`unknown argument ${arg}`)
  }
  const test = (dir) => {
    const skips = [...(skipSlow ? swiftSkipArgs(dir) : []), ...(parallel ? swiftParallelArgs : [])]
    const env = skipSlow ? swiftCommitGateEnv(dir) : []
    const swift = env.length ? ['env', ...env, 'swift'] : ['swift']
    // Linux's toolchain may need its wrapper (the paths and libraries `npm run linux:setup` installs).
    const toolchain = platform === 'linux' && wrapper ? [wrapper] : []
    const command = (args) => { const all = [...toolchain, ...args]; return [all[0], all.slice(1)] }
    if (!scratchRoot) return command([...swift, ...swiftTestArgs(dir, skips)])
    const scratch = resolveUnderPath(scratchRoot, basename(dir))
    const [program, args] = command([...swift, ...swiftTestArgs(dir, ['--scratch-path', scratch, ...skips])])
    const lock = fileLock(platform, `${scratch}.lock`)
    return lock.length ? [lock[0], [...lock.slice(1), program, ...args]] : [program, args]
  }
  return [
    ...(lint ? swiftLintScripts(platform).map((script) => ['npm', ['run', script]]) : []),
    ...(scratchRoot && packages.length ? [['mkdir', ['-p', scratchRoot]]] : []),
    ...packages.map(test),
  ]
}
