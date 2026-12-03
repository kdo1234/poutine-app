// Proves a guard test fails on a planted violation: applies a mutation to a source file, runs the
// guard tests (expecting FAIL), and always restores the file byte for byte.
//
//   node scripts/mutation-check.mjs <file> --search <text> --replace <text> -- <test files...>
//   node scripts/mutation-check.mjs <file> --transform <mutate.mjs> -- <test files...>
//
// --search/--replace is a literal replacement; the search text must occur exactly once.
// --transform names an ES module whose default export maps the old source text to the new text.
//   node scripts/mutation-check.mjs <file> --search A --replace B --swift <package dir> --filter <TestName>
// --command "<cmd>" replaces the default test command (npx vitest run, worker count from free cores).
// --swift <dir> --filter <name> runs `swift test --package-path <dir> --filter <name>` through scripts/heavy-run.sh.
// Exit 0: guard caught it (a test ran and failed). Exit 1: guard missed it (tests ran and passed). Exit 2:
// refused, the mutation did not apply, or "mutation run invalid": the run failed without a test failing (a
// build error, a tool error, a vitest load error, no test executed). An invalid run is never caught.
import { spawn, spawnSync } from 'node:child_process'
import { niceBin } from './systemBins.mjs'
import { gitBin } from './gitBin.mjs'
import { splitLines } from './splitLines.mjs'
import { resolvedPath } from '../../electron/atomicWrite.ts'
import { hardenedGitArgs, hardenedGitEnv } from '../../electron/hardenedGitEnv.ts'
import { hostPlatform } from '../../electron/platform/host.ts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, loadavg, totalmem } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { vitestWorkers } from '../gate.mjs'

export function parseArgs(argv) {
  const options = { tests: [] }
  const separator = argv.indexOf('--')
  const head = separator === -1 ? argv : argv.slice(0, separator)
  options.tests = separator === -1 ? [] : argv.slice(separator + 1)
  for (let i = 0; i < head.length; i += 1) {
    const arg = head[i]
    if (arg === '--search') options.search = head[++i]
    else if (arg === '--replace') options.replace = head[++i]
    else if (arg === '--transform') options.transform = head[++i]
    else if (arg === '--command') options.command = head[++i]
    else if (arg === '--swift') options.swift = head[++i]
    else if (arg === '--filter') options.filter = head[++i]
    else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`)
    else if (options.file === undefined) options.file = arg
    else throw new Error(`unexpected argument ${arg} (test files go after --)`)
  }
  if (!options.file) throw new Error('missing <file>')
  const hasLiteral = options.search !== undefined
  if (hasLiteral === (options.transform !== undefined)) throw new Error('give either --search/--replace or --transform')
  if (hasLiteral && options.replace === undefined) throw new Error('--search needs --replace')
  if (options.filter !== undefined && options.swift === undefined) throw new Error('--filter goes with --swift <package dir>')
  if (options.swift !== undefined) {
    if (!options.filter) throw new Error('--swift needs --filter <TestName>')
    if (options.command) throw new Error('give --swift or --command, not both')
  } else if (options.tests.length === 0 && !options.command) throw new Error('give test files after --')
  return options
}

const stripAnsi = (text) => text.replace(/\u001b\[[0-9;]*m/g, '')
const count = (text, re) => [...text.matchAll(re)].reduce((sum, m) => sum + Number(m[1]), 0)

/** The sum of `N <word>` on vitest's `Tests` summary lines (`Tests  2 failed | 9 passed (11)`). */
export function vitestTestsCount(output, word) {
  const number = new RegExp(`(?<!\\d)(\\d+) ${word}`, 'u')
  let total = 0
  for (const line of splitLines(output)) {
    const rest = line.trimStart()
    if (!/^Tests\s/u.test(rest)) continue
    const found = number.exec(rest.slice(6))
    if (found) total += Number(found[1])
  }
  return total
}

/**
 * Judges a test run from its exit status and output: 'failed' (a test ran and failed: the only thing that counts
 * as caught), 'passed' (tests ran and all passed), or 'invalid' (anything else: a build error, a tool error,
 * a vitest load error, no test executed). `kind` is 'swift' or 'vitest'.
 */
export function judgeRun(kind, status, rawOutput) {
  const output = stripAnsi(rawOutput)
  let failed
  let passed
  if (kind === 'swift') {
    // Swift Testing: "Test run with 3 tests in 1 suite passed|failed after 0.1 seconds [with 2 issues]"; XCTest: "Executed 3 tests, with 1 failure".
    failed = count(output, /Test run with \d+ tests? .*? failed after .*? with (\d+) issues?/g) + count(output, /Executed \d+ tests?, with (\d+) failures?/g)
    passed = count(output, /Test run with (\d+) tests? .*? passed after/g) + count(output, /Executed (\d+) tests?, with 0 failures/g)
  } else {
    failed = vitestTestsCount(output, 'failed')
    passed = vitestTestsCount(output, 'passed')
  }
  if (status !== 0 && failed > 0) return 'failed'
  if (status === 0 && failed === 0 && passed > 0) return 'passed'
  return 'invalid'
}

/** Returns the mutated text; throws when the mutation does not apply or changes nothing. */
export async function mutate(original, options, cwd) {
  let next
  if (options.search !== undefined) {
    const count = original.split(options.search).length - 1
    if (count !== 1) throw new Error(`search text must occur exactly once in ${options.file}, found ${count}`)
    next = original.replace(options.search, () => options.replace)
  } else {
    const module = await import(pathToFileURL(resolve(cwd, options.transform)).href)
    next = await module.default(original)
  }
  if (typeof next !== 'string' || next === original) throw new Error('the mutation changed nothing')
  return next
}

function gitRoots(cwd) {
  const written = resolve(cwd)
  return [written, resolvedPath(written)]
}

function gitDirty(file, cwd) {
  const result = spawnSync(gitBin, hardenedGitArgs(['status', '--porcelain', '--', file], gitRoots(cwd)), { cwd, encoding: 'utf8', env: hardenedGitEnv(process.env) })
  if (result.status !== 0) throw new Error(`git status failed: ${result.stderr}`)
  return result.stdout.trim() !== ''
}

/**
 * Runs the whole check. `runTests(cwd)` returns (or resolves to) the test run's exit status (0 = tests passed) or
 * { status, verdict } with a verdict from judgeRun.
 * Returns { outcome: 'caught' | 'missed' | 'invalid' } or throws (refusal, bad mutation, restore failure).
 */
export async function runMutationCheck(options, { cwd = process.cwd(), runTests, log = console.log } = {}) {
  const path = resolve(cwd, options.file)
  if (gitDirty(options.file, cwd)) throw new Error(`refused: ${options.file} has uncommitted changes`)
  const original = readFileSync(path)
  const interrupted = []
  const restore = () => {
    writeFileSync(path, original)
    if (!readFileSync(path).equals(original)) throw new Error(`RESTORE FAILED for ${options.file}; run: git checkout -- ${options.file}`)
  }
  const onSignal = (signal) => {
    interrupted.push(signal)
    for (const child of running) child.kill('SIGTERM')
    try { restore() } finally { process.exit(130) }
  }
  // Windows delivers a catchable interrupt as SIGBREAK (Ctrl+Break to this process group). SIGINT from another process is TerminateProcess there.
  const interruptSignals = hostPlatform() === 'win32' ? ['SIGINT', 'SIGBREAK', 'SIGTERM'] : ['SIGINT', 'SIGTERM']
  for (const signal of interruptSignals) process.once(signal, onSignal)
  let run
  try {
    writeFileSync(path, await mutate(original.toString('utf8'), options, cwd))
    log(`planted a violation in ${options.file}; running ${options.tests.join(' ') || options.command || `swift test --filter ${options.filter}`}`)
    run = await runTests(cwd)
  } finally {
    for (const signal of interruptSignals) process.removeListener(signal, onSignal)
    restore()
  }
  if (gitDirty(options.file, cwd)) throw new Error(`${options.file} is dirty after restore`)
  const status = typeof run === 'number' ? run : run.status
  const verdict = typeof run === 'number' ? (run === 0 ? 'passed' : 'failed') : run.verdict
  return { outcome: { failed: 'caught', passed: 'missed', invalid: 'invalid' }[verdict], status }
}

const running = new Set()

/** The command line of the default run: the fixture/guard vitest files, or a Swift package test through heavy-run. */
export function testCommand(options, { platform = hostPlatform(), wrapper = process.env.POUTINE_SWIFT_WRAPPER } = {}) {
  if (options.swift !== undefined) {
    // Linux's toolchain may need its wrapper, as in swiftTestCommands (scripts/lib/swiftSelection.mjs).
    const toolchain = platform === 'linux' && wrapper ? [wrapper] : []
    const swiftTest = [...toolchain, 'swift', 'test', '--package-path', options.swift, '--disable-automatic-resolution', '--filter', options.filter]
    // Windows cannot run the shell script: the Python queue takes the same command.
    if (platform === 'win32') return { kind: 'swift', file: 'python', args: [resolve(import.meta.dirname, '../heavy_run.py'), ...swiftTest] }
    return { kind: 'swift', file: resolve(import.meta.dirname, '../heavy-run.sh'), args: swiftTest }
  }
  const workers = `--maxWorkers=${vitestWorkers(availableParallelism(), loadavg()[0], 'full', totalmem())}`
  // Windows npx is npx.cmd. Git nice starts bash, which cannot run that cmd, so the vitest binary runs directly.
  if (hostPlatform() === 'win32') {
    return { kind: 'vitest', file: process.execPath, args: ['node_modules/vitest/vitest.mjs', 'run', ...options.tests, workers] }
  }
  return { kind: 'vitest', file: niceBin, args: ['-n', '10', 'npx', 'vitest', 'run', ...options.tests, workers] }
}

const FLAGS_WITH_VALUE = new Set(['--config', '-c', '--root', '-r'])

/** The named test files (not flags or their values) that do not exist: several are run in one vitest call, each literally. */
export function missingTestFiles(tests, cwd) {
  const missing = []
  for (let i = 0; i < tests.length; i += 1) {
    if (FLAGS_WITH_VALUE.has(tests[i])) i += 1
    else if (!tests[i].startsWith('-') && !existsSync(resolve(cwd, tests[i]))) missing.push(tests[i])
  }
  return missing
}

/** Runs the tests asynchronously (so Ctrl-C handlers can restore the file mid-run); resolves to { status, verdict }. */
export function defaultRunTests(options) {
  return (cwd) =>
    new Promise((resolvePromise, reject) => {
      const { kind, file, args } = testCommand(options)
      // A named file that does not exist makes the run invalid: vitest would only filter it away and judge the others.
      const missing = options.command || options.swift !== undefined ? [] : missingTestFiles(options.tests, cwd)
      if (missing.length > 0) {
        console.error(`mutation-check: test file not found: ${missing.join(' ')}`)
        resolvePromise({ status: 1, verdict: 'invalid' })
        return
      }
      const child = options.command
        ? spawn(options.command, { cwd, shell: true, stdio: 'inherit' })
        : spawn(file, args, { cwd, stdio: ['inherit', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } })
      running.add(child)
      let output = ''
      for (const [stream, sink] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
        stream?.on('data', (chunk) => {
          output += chunk
          sink.write(chunk)
        })
      }
      child.on('error', reject)
      child.on('close', (code) => {
        running.delete(child)
        const status = code ?? 1
        // --command is the caller's own judge: its exit status alone decides.
        resolvePromise(options.command ? status : { status, verdict: judgeRun(kind, status, output) })
      })
    })
}
