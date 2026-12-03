#!/usr/bin/env node
// Which tests run on which operating system (config/test-platforms.json).
//   node scripts/test-platforms.mjs check                       fails on any untracked test or OS condition
//   node scripts/test-platforms.mjs list [--platform linux]     every suite and its status there
//   node scripts/test-platforms.mjs run [--platform linux] [--suite a,b] [--dry-run]
//
// `run` runs the suites whose status is `run`, one command at a time, and ends non-zero when a command
// fails. A `gap` suite is in scope but cannot run yet: it is printed, never counted as passed.
// A suite's `build` commands run before its own, every time, so a test that launches the built app
// never meets a fresh worktree's missing or an older tree's stale build; a failed build runs none of them.
// On Linux each command runs under a memory cap when systemd-run works (POUTINE_TEST_MEMORY_MAX, 4800M),
// so a step that grows too large is killed alone. POUTINE_SWIFT_WRAPPER names a command that sets up the
// Swift toolchain for the suites marked `swiftToolchain`.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, matchesGlob, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostPlatform } from '../electron/platform/host.ts'
import { runWithTimeout } from './lib/runWithTimeout.mjs'
import { trackedOrUntrackedFiles } from './lib/scanExcludes.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const statuses = ['run', 'gap', 'excluded', 'not-applicable']

/** Every file that is a test by its name. A new naming convention is added here, with its suite. */
const testFileName = /(\.test\.(ts|tsx|mjs|js)|\.spec\.ts|\.e2e\.ts|\.audit\.ts|(^|\/)test_[^/]+\.py)$/u
/** Test inputs and fixtures that are named like tests. */
const notATest = /(^|\/)(fixtures|node_modules)\//u

export function loadManifest(root = repoRoot) {
  return JSON.parse(readFileSync(join(root, 'config/test-platforms.json'), 'utf8'))
}

/** `{ status, reason }` of a suite on a system. */
export function statusOn(suite, platform) {
  const value = suite[platform]
  if (value === 'run') return { status: 'run', reason: '' }
  const [status, reason] = Object.entries(value ?? {})[0] ?? []
  return { status, reason }
}

const asList = (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value])
const matches = (suite, file) => asList(suite.files).some((glob) => matchesGlob(file, glob)) && !asList(suite.notFiles).some((glob) => matchesGlob(file, glob))

export function manifestProblems(manifest, testFiles, packageDirs) {
  const problems = []
  const ids = new Set()
  for (const suite of manifest.suites) {
    if (ids.has(suite.id)) problems.push(`suite ${suite.id} is declared twice`)
    ids.add(suite.id)
    for (const platform of manifest.platforms) {
      const { status, reason } = statusOn(suite, platform)
      if (!statuses.includes(status)) problems.push(`suite ${suite.id} does not say whether it runs on ${platform}`)
      else if (status !== 'run' && !String(reason ?? '').trim()) problems.push(`suite ${suite.id} is ${status} on ${platform} without a reason`)
      if (status === 'run' && !suite.commands && !suite.swiftPackage) problems.push(`suite ${suite.id} runs on ${platform} but has no command`)
    }
    for (const glob of asList(suite.files)) {
      if (!testFiles.some((file) => matchesGlob(file, glob)) && !glob.includes('perf') && !glob.includes('.test.js') && !glob.includes('.spec.test')) problems.push(`suite ${suite.id}: ${glob} matches no test file`)
    }
  }
  for (const file of testFiles) {
    const owners = manifest.suites.filter((suite) => matches(suite, file)).map((suite) => suite.id)
    if (owners.length !== 1) problems.push(owners.length ? `${file} belongs to more than one suite: ${owners.join(', ')}` : `${file} belongs to no suite in config/test-platforms.json`)
  }
  for (const dir of packageDirs) {
    const owners = manifest.suites.filter((suite) => asList(suite.swiftPackage).includes(dir))
    if (owners.length !== 1) problems.push(`Swift package ${dir} must belong to exactly one suite (it is in ${owners.length})`)
  }
  for (const suite of manifest.suites) {
    for (const dir of asList(suite.swiftPackage)) if (!packageDirs.includes(dir)) problems.push(`suite ${suite.id}: ${dir} is not a Swift package`)
    for (const dir of asList(suite.swiftBuildOnly)) if (!asList(suite.swiftPackage).includes(dir)) problems.push(`suite ${suite.id}: swiftBuildOnly ${dir} is not one of its swiftPackage entries`)
  }
  return problems
}

/** A test that imports the Electron harness launches the built app (tests/electron/electronHarness.ts asks for out/ and dist/). */
const launchesBuiltApp = /from ['"][^'"]*\/electronHarness(?:\.ts)?['"]/u
/** Playwright's Electron configs build the app in their global setup (tests/electron/globalSetup.ts). */
const runnerBuilds = (suite) => (suite.commands ?? []).some((command) => command.some((part) => part.includes('playwright')))

/** Suites that hold a test launching the built app but neither build it first (`build`) nor run under a runner that does. */
export function buildProblems(manifest, testTexts) {
  return Object.entries(testTexts).filter(([, text]) => launchesBuiltApp.test(text)).flatMap(([file]) => manifest.suites
    .filter((suite) => matches(suite, file) && !runnerBuilds(suite) && !suite.build?.length)
    .map((suite) => `suite ${suite.id}: ${file} launches the built app, so the suite must build it first ("build")`))
}

const platformRead = /process\.platform|hostPlatform\(\)|sys\.platform/u
const comparison = String.raw`(?:process\.platform|hostPlatform\(\)) [!=]== '\w+'`
const skipCall = /\b(?:it|describe)UnlessMissing\(|\bskipTestIfMissing\(|\b(?:test|it|describe)(?:\.describe)?\.(?:skip|fixme|skipIf|runIf)\(/u
const earlyReturn = new RegExp(String.raw`^\s*if \(${comparison}(?: (?:&&|\|\|) ${comparison})*\) (?:\{ )?return(?: \})?;?\s*$`, 'u')

/** Lines of a test file that decide by operating system without naming it through a helper. */
export function untrackedOsConditions(file, text) {
  const found = []
  const lines = text.split(/\r?\n/u)
  lines.forEach((line, index) => {
    // The helpers' own owners read the platform; a conditional that ends in an OS helper is tracked.
    if (/OnOs\(/u.test(line)) return
    if (skipCall.test(line) && platformRead.test(line)) found.push(`${file}:${index + 1} skips by operating system without itOnOs, describeOnOs or onlyOnOs`)
    // A return directly under a test's opening line reports a pass for a test that did not run.
    else if (earlyReturn.test(line) && /\b(?:it|test)(?:\.each\(.*\))?\(.*\{\s*$/u.test(lines[index - 1] ?? '')) found.push(`${file}:${index + 1} returns early by operating system, so the test passes without running; use itOnOs or onlyOnOs`)
  })
  return found
}

export function swiftListProblems(table, root = repoRoot) {
  const problems = []
  for (const [target, entry] of Object.entries(table)) {
    if (target.startsWith('$')) continue
    const dir = `swift/${target.replace(/Tests$/u, '')}/Tests/${target}`
    for (const key of Object.keys(entry)) {
      if (key !== 'darwinOnly' && key !== 'darwinOnlyTests') problems.push(`config/swift-test-platforms.json: ${target}.${key} is not darwinOnly or darwinOnlyTests`)
    }
    for (const [file, reason] of Object.entries(entry.darwinOnly ?? {})) {
      if (!existsSync(join(root, dir, file))) problems.push(`config/swift-test-platforms.json: ${dir}/${file} does not exist`)
      if (!reason.trim()) problems.push(`config/swift-test-platforms.json: ${file} has no reason`)
    }
    for (const name of Object.keys(entry.darwinOnlyTests ?? {})) {
      const [type, method] = name.split('.')
      const path = join(root, dir, `${type}.swift`)
      const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
      if (!text.includes(`func ${method}(`) || !text.includes('// platform: darwin')) problems.push(`config/swift-test-platforms.json: ${name} is missing, or its file has no "// platform: darwin" mark`)
    }
  }
  return problems
}

function listedFiles(root) {
  const listed = trackedOrUntrackedFiles(root)
  if (!listed) throw new Error(`cannot list the files of ${root}: not a git repository`)
  return [...listed].filter((file) => existsSync(join(root, file)))
}

export function repositoryProblems(root = repoRoot) {
  const files = listedFiles(root)
  const testFiles = files.filter((file) => testFileName.test(file) && !notATest.test(file))
  const packageDirs = files.filter((file) => /(^|\/)Package\.swift$/u.test(file) && !notATest.test(file)).map((file) => dirname(file))
  const table = JSON.parse(readFileSync(join(root, 'config/swift-test-platforms.json'), 'utf8'))
  const texts = Object.fromEntries(testFiles
    // This checker's own test plants the violations it looks for.
    .filter((file) => /\.(ts|tsx|mjs|js)$/u.test(file) && file !== 'scripts/test-platforms.test.mjs')
    .map((file) => [file, readFileSync(join(root, file), 'utf8')]))
  const conditions = Object.entries(texts).flatMap(([file, text]) => untrackedOsConditions(file, text))
  const manifest = loadManifest(root)
  const named = packagePlatformProblems(manifest, (dir) => readFileSync(join(root, dir, 'Package.swift'), 'utf8'))
  return [...manifestProblems(manifest, testFiles, packageDirs), ...named, ...conditions, ...buildProblems(manifest, texts), ...swiftListProblems(table, root)]
}

/** The Swift package folders whose suite runs on `platform`. */
export function swiftPackagesOn(platform, manifest = loadManifest()) {
  return manifest.suites.filter((suite) => statusOn(suite, platform).status === 'run').flatMap((suite) => asList(suite.swiftPackage))
}

/** The systems a Package.swift names in its own platform conditions. */
const namedSystems = { linux: /os\(Linux\)/u, win32: /os\(Windows\)/u }

/** A Swift package that has its own conditions for a system says it builds there, so its tests run there (PORT-2). */
export function packagePlatformProblems(manifest, readPackage) {
  return manifest.suites.flatMap((suite) => asList(suite.swiftPackage).flatMap((dir) => {
    const text = readPackage(dir)
    return Object.entries(namedSystems)
      .filter(([platform, named]) => named.test(text) && suite[platform] !== 'run')
      .map(([platform]) => `suite ${suite.id}: ${dir}/Package.swift has conditions for ${platform}, so the suite must "run" there`)
  }))
}

/** The commands a suite runs on `platform`, each with the name its log line carries. */
export function suiteCommands(suite, platform) {
  const wrap = (command) => command
  // A package with no test target (swiftBuildOnly) is built instead: `swift test` fails there with "no tests found".
  if (suite.swiftPackage && !suite.commands) return asList(suite.swiftPackage).map((dir) => wrap(asList(suite.swiftBuildOnly).includes(dir)
    ? ['swift', 'build', '--package-path', dir, '-j', '4']
    : ['swift', 'test', '--package-path', dir, '-j', '4', ...(suite.swiftTestArgs?.[platform] ?? [])]))
  if (!suite.shards) return (suite.commands ?? []).map(wrap)
  const [base] = suite.commands
  const apart = asList(suite.apart)
  // The files that run apart are the vitest project `apart` (vitest.config.ts). `--exclude` would
  // not leave them out: vitest does not pass it to a project.
  const excluded = apart.length ? ['--project=!apart'] : []
  return [
    ...Array.from({ length: suite.shards }, (_, index) => [...base, `--shard=${index + 1}/${suite.shards}`, `--maxWorkers=${suite.shardWorkers}`, ...excluded]),
    ...apart.map((file) => [...base, file, `--maxWorkers=${suite.apartWorkers}`]),
  ]
}

async function memoryCap() {
  if (hostPlatform() !== 'linux') return []
  const cap = ['systemd-run', '--user', '--scope', '-q', '-p', `MemoryMax=${process.env.POUTINE_TEST_MEMORY_MAX ?? '4800M'}`, '-p', 'MemorySwapMax=768M', '--']
  const probe = await runWithTimeout(cap[0], [...cap.slice(1), 'true'], { timeoutMs: 20_000, stdio: 'ignore', log: () => {} })
  return probe.status === 0 ? cap : []
}

/** npm and npx are batch files on Windows, and a spawn finds one only by its full name. The arguments come from the committed manifest. */
export function hostCommand(command, platform = hostPlatform()) {
  const [program, ...args] = command
  return platform === 'win32' && (program === 'npm' || program === 'npx') ? [`${program}.cmd`, ...args] : command
}

/**
 * Under the memory cap, Node's own default heap is too small for the typed lint. A set NODE_OPTIONS wins.
 * A command started inside the Swift wrapper is told there is none: a tool it runs would wrap `swift` again,
 * and the second wrapper's mounts fail on Linux (too many levels of overlays).
 */
export function commandEnv(capped, env, wrapped = false) {
  const inside = wrapped ? { ...env, POUTINE_SWIFT_WRAPPER: '' } : env
  return capped && !env.NODE_OPTIONS ? { ...inside, NODE_OPTIONS: '--max-old-space-size=4096' } : inside
}

/** One command's limit: the longest suite (Electron) takes about 20 minutes. */
const commandTimeoutMs = 60 * 60_000

/** Runs a suite's `build` commands in order; false at the first that fails, so none of the suite's tests run on a missing build. */
export async function buildsFirst(suite, runCommand) {
  for (const command of suite.build ?? []) if (!await runCommand(command)) return false
  return true
}

async function run(manifest, platform, only, dryRun) {
  const unknown = only.filter((id) => !manifest.suites.some((suite) => suite.id === id))
  if (unknown.length) {
    console.error(`unknown suite: ${unknown.join(', ')}`)
    return 64
  }
  const chosen = manifest.suites.filter((suite) => !only.length || only.includes(suite.id))
  const cap = dryRun ? [] : await memoryCap()
  if (!dryRun && !cap.length) console.warn('test-platforms: no memory cap on this system')
  const failed = []
  for (const suite of chosen) {
    const { status, reason } = statusOn(suite, platform)
    if (status !== 'run') {
      if (status === 'gap' || only.length) console.log(`${status.toUpperCase()} ${suite.id}: ${reason}`)
      continue
    }
    const wrapper = suite.swiftToolchain && process.env.POUTINE_SWIFT_WRAPPER ? [process.env.POUTINE_SWIFT_WRAPPER] : []
    const runOne = async (command, label) => {
      const full = [...cap, ...wrapper, ...hostCommand(command)]
      console.log(`\n== ${suite.id}: ${label}${command.join(' ')}`)
      if (dryRun) return true
      const result = await runWithTimeout(full[0], full.slice(1), { cwd: repoRoot, env: commandEnv(cap.length > 0, process.env, wrapper.length > 0), stdio: ['ignore', 'inherit', 'inherit'], timeoutMs: commandTimeoutMs, label: command.join(' ') })
      if (result.status !== 0) failed.push(`${suite.id}: ${label}${command.join(' ')} (${result.signal ?? `exit ${result.status}`})`)
      return result.status === 0
    }
    if (!await buildsFirst(suite, (command) => runOne(command, 'build: '))) continue
    for (const command of suiteCommands(suite, platform)) await runOne(command, '')
  }
  if (!dryRun) console.log(failed.length ? `\nFAILED:\n${failed.join('\n')}` : '\nevery command passed')
  return failed.length ? 1 : 0
}

async function main(argv) {
  const [verb, ...rest] = argv
  const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined)
  const platform = option('--platform') ?? hostPlatform()
  const manifest = loadManifest()
  if (verb === 'check') {
    const problems = repositoryProblems()
    for (const problem of problems) console.error(problem)
    console.log(problems.length ? `test-platforms: ${problems.length} problem(s)` : 'test-platforms: every test file, Swift package and OS condition is tracked')
    return problems.length ? 1 : 0
  }
  if (!manifest.platforms.includes(platform)) {
    console.error(`unknown platform ${platform}`)
    return 64
  }
  if (verb === 'list') {
    for (const suite of manifest.suites) {
      const { status, reason } = statusOn(suite, platform)
      console.log(`${status.padEnd(15)}${suite.id.padEnd(24)}${reason || suite.title}`)
    }
    return 0
  }
  if (verb === 'run') return run(manifest, platform, (option('--suite') ?? '').split(',').filter(Boolean), rest.includes('--dry-run'))
  console.error('usage: node scripts/test-platforms.mjs check | list [--platform p] | run [--platform p] [--suite a,b] [--dry-run]')
  return 64
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
