#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Runs the repo's gates with short output: one line per gate and only the failures, with each
// full log written to a file (opened only when something fails). Heavy gates go through
// scripts/heavy-run.sh, so they queue like any other heavy run.
//
//   npm run gate                      tsc, the checks, both lints and vitest, all at once (default)
//                                     then the bench project (wall-clock suites) on its own
//   npm run gate:quick -- <files>     tsc, lint of those files, the fast checks, related vitest
//   npm run gate -- --staged          scan the staged snapshot in a temp worktree, then delete it
//   npm run gate -- --only tsc,swift  pick gates (`test` stays the serial npm test chain)
//   npm run gate -- --all             tsc, test, swift, sim, probe, electron, web, mobile
//   npm run gate -- --related src/a.ts src/b.ts   tsc + only the vitest files related to those
//                                                  sources (for iterating; the full test once at the end)
//   npm run gate -- --bail            stop at the first failing gate (the default set stays serial)
//   npm run gate:fast                 only the fail-fast stage, on the working tree's change, in seconds (also node scripts/lib/failFast.mjs)
//   npm run gate -- --slow            also run the slow tests (POUTINE_GATE_SLOW=1 or POUTINE_GATE_FULL=1 too)
//
// Both commit gates skip the slow test classes (chaos, soak, kill, stress, latency/budget, e2e
// helper process, capacity/performance) named in ONE list, scripts/lib/slowTests.mjs: the vitest
// `slow` and `slow-bench` projects and the Swift `--skip` filters. `--slow`, POUTINE_GATE_SLOW=1
// or POUTINE_GATE_FULL=1 (a merge batch or a tier end) runs them all; `npm test` always does.
//
// The default commit gate runs the same commands `npm test` runs, plus `tsc -b`, at the same
// time, and fails if any fails. `npm test` stays the serial chain for CI and humans. On the hook
// snapshot (known change set) it runs the test files within two imports of a changed file
// (scripts/lib/relatedSelection.mjs) plus the tests that name a changed file or walk a directory
// holding one, skipping each test file whose imports are unchanged since it passed (whole suite,
// no reuse: a global file changed, or POUTINE_GATE_FULL=1), and both gates
// add Swift tests for the affected packages and the simulator build (scripts/lib/swiftSelection.mjs).
// A commit gate (quick or full) starts with the fail-fast stage (scripts/lib/failFast.mjs): the trailers, the
// generated-artifact checks (in memory, no writes), the per-file ratchets, the cheap npm checks, typed lint of the
// changed sources and the guard and snapshot test files, all at once in seconds, before the gate waits for a slot.
// When one fails the gate stops there and prints only the failing checks with their fixes.
// Before its steps, every gate run (a commit gate quick or full, a batch's POUTINE_GATE_FULL=1 gate, `--only ...`) takes one of
// POUTINE_GATE_SLOTS commit-gate slots (default 3; scripts/dev/gate-slots.mjs) and waits, at most 20 minutes, for one.
// The stage's trailer check refuses a Plan-Item line that is not a git trailer, in the commit being made or the
// branch's own commits (scripts/dev/plan-trailers.mjs).
// A full gate in a working tree fails when that tree has untracked or unstaged files. A quick
// gate prints the same list and continues. A snapshot worktree is clean, so a commit is not blocked.
// Gates: tsc (node node_modules/typescript/bin/tsc -b), test (npm test: checks, lint, vitest), swift (npm run swift:test),
// sim (offline simulator build), probe (iPad index probe, needs a build), electron, web, mobile
// (Playwright e2e suites, window-heavy).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { availableParallelism, loadavg, tmpdir, totalmem } from 'node:os'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { hostPlatform } from '../electron/platform/host.ts'
import { fileURLToPath } from 'node:url'
import { markdownTextLines } from '../src/domain/markdownLineEndings.ts'
import { appendLineSync } from '../electron/atomicWrite.ts'
import { groupAlive, killProcessGroup, onInterrupt, stopProcessGroup } from './lib/runWithTimeout.mjs'
import { summarizePlaywrightOutput, summarizeProbeOutput, summarizeSwiftOutput, summarizeVitestRun, tailOutput, unhandledVitestErrors } from './lib/gate-summaries.mjs'
import { benchProject, slowModeLine, slowTestsRequested, slowVitestFiles } from './lib/slowTests.mjs'
import { appendFlakeLog, flakeCandidates, keepFirstFailures, passedFilesInStreams, readKeptFailures, runStreams } from './lib/keptFailures.mjs'
import { waitForQuietCpu } from './lib/timingTests.mjs'
import { gateLogDirName, pruneGateLogs } from './lib/gateLogs.mjs'
import { gateLogRoot } from './lib/gateLogRoot.mjs'
import { snapshotSubject } from './lib/ratchetPins.mjs'
import { ratchetStep } from './lib/ratchetFileScans.mjs'
import { nodePinFix, nodePinProblems } from './lib/nodePin.mjs'
import { cssFilesOf, cssParseProblems } from './lib/cssParse.mjs'
import { isInfrastructureFailure } from './lib/infraFailure.mjs'
import { installFix, installProblems } from './lib/installProblems.mjs'
import { playwrightConfigs, playwrightListEnv, playwrightListFix, playwrightListProblems } from './lib/playwrightList.mjs'
import { failFastReport, failFastScripts, failFastTests, generatedOutcome, receivedDiffLines, testFixLines, vitestFailureLines } from './lib/failFast.mjs'
import { generatedChecks } from './check-generated-artifacts.mjs'
import { gitPackageJsonWidens } from './lib/packageJsonWidens.mjs'
import { gitLabelTests } from './lib/uiLabelTests.mjs'
import { commitGateKind } from './lib/commitGateMode.mjs'
import { acquireGateSlot } from './dev/gate-slots.mjs'
import { isNewCommitMessage, planTrailerProblem } from './dev/plan-trailers.mjs'
import { describeExit, filesWithoutResult, msSinceProgress, progressReporter, progressState, readProgressEvents, requestStallDiagnostics, sampleStalledGroup, stallDiagnosticsDir, stallLimitMs, stallLine, watchedReport } from './lib/vitestWatch.mjs'
import { fileLock, parsePackageDependencies, selectSwiftGates, swiftSelectionOn, testedSwiftPackages, pathPieceSets } from './lib/swiftSelection.mjs'
import { swiftPackagesOn } from './test-platforms.mjs'
import { computedReadGrepPattern, computedReadTestsFor, repoDirectories, treeScanTestsFor, walkCallGrepPattern } from './lib/treeScanTests.mjs'
import { refreshStatusPage, statusPageRunDir } from './lib/statusPageRefresh.mjs'
import { passStore, stepInputs, unchangedLine } from './lib/gatePasses.mjs'
import { relatedImportDepth, testsWithinDepth, transitiveImports, vitestImportGraph } from './lib/relatedSelection.mjs'
import { failureStore, failuresFirstPlan, readFailedFiles, sumCounts } from './lib/gateFailures.mjs'

const root = resolve(import.meta.dirname, '..')

/** Mac queues through the shell runner. Windows cannot run that script, so the same args go through the Python runner. */
function heavyRun(args) {
  if (hostPlatform() === 'win32') return { command: 'python', args: [join(root, 'scripts/heavy_run.py'), ...args] }
  return { command: join(root, 'scripts/heavy-run.sh'), args }
}

/**
 * Mac keeps mkdir, rm, ln and cp. Windows has no clonefile `cp -c` and no POSIX tools on PATH,
 * so those four run as Python. Every other command is unchanged.
 */
export function launchPortableTool(command, args) {
  if (hostPlatform() !== 'win32') return { command, args }
  const path = args[args.length - 1]
  if (command === 'rm') return { command: 'python', args: ['-c', 'import shutil,sys\nshutil.rmtree(sys.argv[1], ignore_errors=True)', path] }
  if (command === 'mkdir') return { command: 'python', args: ['-c', 'import os,sys\nos.makedirs(sys.argv[1], exist_ok=True)', path] }
  if (command === 'ln') return { command: 'python', args: ['-c', 'import os,sys\nos.symlink(sys.argv[1], sys.argv[2], target_is_directory=os.path.isdir(sys.argv[1]))', args[args.length - 2], path] }
  if (command === 'cp') return { command: 'python', args: ['-c', 'import shutil,sys\nshutil.copytree(sys.argv[1], sys.argv[2], symlinks=True)', args[args.length - 2], path] }
  return { command, args }
}
const groupLeader = join(root, 'scripts/lib/groupLeader.mjs')
const esbuildExitWrapper = join(root, 'scripts/lib/esbuildExitLog.mjs')

/** The process groups run() started (each leader's pid), so a test can prove none outlives it. */
export const startedGroups = new Set()

/**
 * For a test's cleanup: waits up to `waitMs` for every group run() started to end, kills the
 * ones still alive and forgets them all. Returns the groups that were still alive.
 */
export async function stopLeftoverGroups(waitMs = 3_000) {
  const deadline = Date.now() + waitMs
  let alive = [...startedGroups].filter(groupAlive)
  while (alive.length && Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    alive = alive.filter(groupAlive)
  }
  for (const pgid of alive) killProcessGroup(pgid)
  startedGroups.clear()
  return alive
}

const allGates = ['tsc', 'test', 'swift', 'sim', 'probe', 'electron', 'web', 'mobile']

function parseArgs(argv) {
  const options = { gates: ['tsc', 'test'], related: [], bail: false, staged: false, slow: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--all') options.gates = [...allGates]
    else if (arg === '--staged') options.staged = true
    else if (arg === '--bail') options.bail = true
    else if (arg === '--slow') options.slow = true
    else if (arg === '--fail-fast') options.failFastOnly = true
    else if (arg === '--quick') {
      options.gates = ['quick']
      while (argv[index + 1] && !argv[index + 1].startsWith('--')) options.related.push(argv[++index])
    } else if (arg === '--only') options.gates = String(argv[++index] ?? '').split(',').filter(Boolean)
    else if (arg === '--related') {
      options.gates = ['tsc', 'related']
      while (argv[index + 1] && !argv[index + 1].startsWith('--')) options.related.push(argv[++index])
    } else {
      console.error(`gate: unknown argument ${arg}`)
      process.exit(64)
    }
  }
  const unknown = options.gates.filter((gate) => ![...allGates, 'related', 'quick'].includes(gate))
  if (unknown.length) {
    console.error(`gate: unknown gate(s) ${unknown.join(', ')}; known: ${allGates.join(', ')}`)
    process.exit(64)
  }
  if (options.gates.length === 0) {
    console.error('gate: nothing ran')
    process.exit(64)
  }
  return options
}

/** Gate logs and the mode line, in the gate's temp log directory (never the vault). */
function writeLog(path, text) {
  writeFileSync(path, text)
}

/**
 * Minutes without new output after which a gate step is stopped as stalled, per step id (the
 * part before `:` for `lint:typechecked`, `vitest:bench`, `ios:simulator`), and the default for
 * any other step. `POUTINE_GATE_STALL_<STEP>_MIN` (e.g. POUTINE_GATE_STALL_SWIFT_MIN) overrides one.
 */
export const stepStallMinutes = { generated: 5, tsc: 10, checks: 15, sast: 20, secrets: 5, sca: 5, lint: 15, 'lint:typechecked': 20, vitest: 10, 'vitest:bench': 10, swift: 20, sim: 30, 'ios:simulator': 30, probe: 20, electron: 15, web: 15, mobile: 15, test: 15, related: 10 }
const defaultStepStallMinutes = 15

export function stepStallMs(id, env = process.env) {
  const override = Number(env[`POUTINE_GATE_STALL_${id.toUpperCase().replace(/[^A-Z0-9]/gu, '_')}_MIN`])
  const minutes = Number.isFinite(override) && override > 0 ? override : (stepStallMinutes[id] ?? defaultStepStallMinutes)
  return minutes * 60_000
}

/**
 * Runs one gate step. Its output streams to `logPath` as it arrives (a running step's log grows,
 * and a killed gate keeps what was written); the result also carries it in memory for the
 * summaries. The step runs in its own process group, so a stop (`signal`) or a stall (no new
 * output for `stallMs`) also ends what it started (heavy-run.sh's vitest, vitest's workers); the
 * group is ended if the gate itself is interrupted, and by its leader (scripts/lib/groupLeader.mjs)
 * if the gate dies without stopping it; after a stop, whatever is left in the group is killed
 * when the leader exits. A stalled result has `stalled` set. Before a stalled step is stopped,
 * `onStall` (default: a sample of every process in the step's group, into `<log>-stall/`) gathers
 * what it was waiting on and returns that folder, kept as `stalled.diagnostics`.
 */
export function run(command, args, logPath, env = {}, cwd = root, inherit = false, signal = undefined, { stallMs = 0, pollMs = 1_000, onStall = undefined, now = Date.now } = {}) {
  return new Promise((done) => {
    const out = []
    const err = []
    let settled = false
    const group = Boolean(signal || stallMs)
    const log = inherit ? null : createWriteStream(logPath)
    const output = inherit ? 'inherit' : 'pipe'
    // A step that can be stopped runs in its own process group under groupLeader.mjs, whose stdin
    // pipe closes if this process dies first: the leader then kills the group.
    const launched = launchPortableTool(command, args)
    const child = group
      ? spawn(process.execPath, [groupLeader, launched.command, ...launched.args], { cwd, env: { ...process.env, ...env }, stdio: ['pipe', output, output], detached: true })
      : spawn(launched.command, launched.args, { cwd, env: { ...process.env, ...env }, stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'] })
    if (group) {
      startedGroups.add(child.pid)
      child.stdin.on('error', () => {})
      child.stdin.unref?.()
    }
    let stopRequested = false
    let cancelHardStop = () => {}
    let removeInterrupt = () => {}
    let stalled = null
    let lastOutputAt = Date.now()
    const stop = () => {
      stopRequested = true
      cancelHardStop = stopProcessGroup(child.pid)
    }
    if (signal) {
      if (signal.aborted) stop()
      else signal.addEventListener('abort', stop, { once: true })
    }
    if (group) {
      removeInterrupt = onInterrupt((interrupt) => {
        killProcessGroup(child.pid)
        process.exit(interrupt === 'SIGINT' ? 130 : 143)
      })
    }
    const stallTimer = stallMs ? setInterval(() => {
      if (now() - lastOutputAt <= stallMs) return
      clearInterval(stallTimer)
      const diagnose = onStall ?? (log ? async () => {
        const dir = logPath.replace(/\.log$/u, '') + '-stall'
        await sampleStalledGroup(child.pid, dir)
        return dir
      } : async () => null)
      stalled = { minutes: Math.round(stallMs / 6_000) / 10, diagnostics: null }
      // best-effort: stall diagnostics that fail still stop the run
      void diagnose().catch(() => null).then((diagnostics) => {
        stalled.diagnostics = diagnostics
        if (!settled) stop()
      })
    }, Math.min(pollMs, stallMs)) : null
    const keep = (list) => (chunk) => {
      list.push(chunk)
      lastOutputAt = Date.now()
      log?.write(chunk)
    }
    if (!inherit) {
      child.stdout.on('data', keep(out))
      child.stderr.on('data', keep(err))
    }
    const finish = (code, exitSignal = null, extra = '') => {
      if (settled) return
      settled = true
      if (stallTimer) clearInterval(stallTimer)
      cancelHardStop()
      // A stopped step's leader is gone; anything still in its group would run on unowned.
      if (stopRequested) killProcessGroup(child.pid)
      if (group) child.stdin.destroy()
      if (signal) signal.removeEventListener('abort', stop)
      removeInterrupt()
      const stdout = Buffer.concat(out).toString('utf8')
      // The stop itself makes children fail noisily (vitest's "service was stopped: write EPIPE" when esbuild is ended first).
      const stopNote = stopRequested && !stalled && !extra ? '\n[gate] stopped by the gate (an earlier step failed or the gate was aborted): errors above this line may be the stop, not the cause\n' : ''
      const stderr = `${Buffer.concat(err).toString('utf8')}${extra}${stopNote}`
      const result = { code, signal: exitSignal, stalled, text: `${stdout}${stderr}`, stdout, stderr }
      if (log === null) done(result)
      else log.end(`${extra}${stopNote}`, () => done(result))
    }
    child.on('error', (error) => finish(1, null, String(error)))
    child.on('close', (code, exitSignal) => finish(code ?? 1, exitSignal))
  })
}

/**
 * The `cp` arguments that clone node_modules into a snapshot: `-c` (an APFS clone) on macOS, `--reflink=auto` on
 * Linux (GNU cp has no `-c`; it clones on btrfs or XFS and copies elsewhere). Windows maps `cp` in launchPortableTool.
 * Never `-f`: a clone never overwrites.
 */
export function nodeModulesCloneArgs(source, dest, platform = hostPlatform()) {
  return platform === 'darwin' ? ['-cR', source, dest] : ['-R', '--reflink=auto', source, dest]
}

/** Content-keyed gate caches. `POUTINE_GATE_CACHE`, when set, is an absolute directory. */
/** Per-file times from the last whole-suite vitest pass, beside the other gate caches. */
export function gateCacheDir(repo = root, override = process.env.POUTINE_GATE_CACHE) {
  if (override) {
    if (!isAbsolute(override)) throw new Error('POUTINE_GATE_CACHE must be an absolute path')
    return override
  }
  return join(repo, 'node_modules', '.cache', 'poutine-gate')
}

/**
 * The environment of the gate a `--staged` run starts in its snapshot: the snapshot's gate cache is
 * a symlink to `repo`'s (linkMainGateCache, for the relative tsbuildinfo and ESLint cache paths),
 * and the atomic writer refuses a symlink in the path, so the child gets the real cache directory;
 * through the link those runs recorded no pass and no failure.
 */
export function stagedChildEnv(repo = root) {
  return { POUTINE_GATE_CACHE: gateCacheDir(repo) }
}

async function linkMainGateCache(repo, dir) {
  const cache = gateCacheDir(repo)
  const copy = join(dir, 'node_modules', '.cache', 'poutine-gate')
  const log = (name) => join(tmpdir(), `poutine-gate-cache-${name}-${process.pid}.log`)
  const made = await run('mkdir', ['-p', '--', cache], log('mkdir'), {}, repo)
  if (made.code !== 0) throw new Error(`gate cache directory failed\n${made.text}`)
  if (existsSync(copy)) {
    const removed = await run('rm', ['-rf', '--', copy], log('rm'), {}, repo)
    if (removed.code !== 0) throw new Error(`gate cache clone cleanup failed\n${removed.text}`)
  }
  const parent = await run('mkdir', ['-p', '--', join(dir, 'node_modules', '.cache')], log('parent'), {}, repo)
  if (parent.code !== 0) throw new Error(`gate cache parent failed\n${parent.text}`)
  const linked = await run('ln', ['-s', cache, copy], log('link'), {}, repo)
  if (linked.code !== 0) throw new Error(`gate cache link failed\n${linked.text}`)
}

const stagedIdentity = {
  GIT_AUTHOR_NAME: 'poutine-gate',
  GIT_AUTHOR_EMAIL: 'poutine-gate@local',
  GIT_COMMITTER_NAME: 'poutine-gate',
  GIT_COMMITTER_EMAIL: 'poutine-gate@local',
}

function escapesDirectory(parent, child) {
  const fold = (value) => (hostPlatform() === 'win32' ? value.toLowerCase() : value)
  const rel = relative(fold(parent), fold(child))
  return rel === '' || rel.startsWith('..') || isAbsolute(rel)
}

function assertUnderTmp(dir) {
  const real = resolve(dir)
  const temp = resolve(tmpdir())
  if (escapesDirectory(temp, real)) throw new Error(`refusing to remove ${real}`)
}

/**
 * Checks out the index (never the working tree, never a stash) and removes the worktree afterwards.
 * `body` runs with that directory as its cwd's stand-in; the returned value is the body's result.
 */
export async function withStagedSnapshot(body, repo = root) {
  const logs = mkdtempSync(join(tmpdir(), 'poutine-gate-staged-'))
  const dir = join(logs, 'snapshot')
  let added = false
  try {
    assertUnderTmp(dir)
    const tree = await run('git', ['write-tree'], join(logs, 'write-tree.log'), {}, repo)
    if (tree.code !== 0) throw new Error(`git write-tree failed\n${tree.text}`)
    // The hook's snapshot shape (parent HEAD, snapshotSubject), so the child gate knows the change set
    // and runs the related tests, as a commit would, instead of the whole suite for an unknown one.
    const head = await run('git', ['rev-parse', '--verify', '-q', 'HEAD'], join(logs, 'rev-parse.log'), {}, repo)
    const parent = head.code === 0 ? ['-p', head.stdout.trim()] : []
    const commit = await run('git', ['commit-tree', tree.stdout.trim(), ...parent, '-m', `${snapshotSubject} (gate --staged)`], join(logs, 'commit-tree.log'), stagedIdentity, repo)
    if (commit.code !== 0) throw new Error(`git commit-tree failed\n${commit.text}`)
    const add = await run('git', ['worktree', 'add', '--detach', dir, commit.stdout.trim()], join(logs, 'worktree-add.log'), {}, repo)
    if (add.code !== 0) throw new Error(`git worktree add failed\n${add.text}`)
    added = true
    const modules = join(repo, 'node_modules')
    if (existsSync(modules)) {
      const copy = await run('cp', nodeModulesCloneArgs(modules, join(dir, 'node_modules')), join(logs, 'clone-modules.log'), {}, repo)
      if (copy.code !== 0) throw new Error(`node_modules clone failed\n${copy.text}`)
      await linkMainGateCache(repo, dir)
    }
    return await body(dir)
  } finally {
    if (added) {
      await run('git', ['worktree', 'remove', '--force', dir], join(logs, 'worktree-remove.log'), {}, repo)
      if (existsSync(dir)) await run('rm', ['-rf', '--', dir], join(logs, 'rm-snapshot.log'), {}, repo)
      await run('git', ['worktree', 'prune'], join(logs, 'worktree-prune.log'), {}, repo)
    }
    assertUnderTmp(logs)
    await run('rm', ['-rf', '--', logs], join(tmpdir(), `poutine-gate-staged-cleanup-${process.pid}.log`), {}, repo)
  }
}

function vitestJsonPath(logDir, name = 'vitest') {
  return join(logDir, `${name}.json`)
}

/**
 * The vitest projects of the slow tests (scripts/lib/slowTests.mjs): `slow-bench` (wall-clock
 * suites) and `slow`. Without `--slow` both commit gates leave both out (`notSlow`); with it the
 * pool runs `slow` and the last piece runs `slow-bench`, one file at a time, so its targets are
 * measured on an idle machine.
 */
export { benchProject }
const notSlow = '--project=!slow*'
const notBench = `--project=!${benchProject}`
const onlyBench = `--project=${benchProject}`

function summarizeVitestResult(vitestJson) {
  return (result) => {
    if (!existsSync(vitestJson)) return { counts: `vitest ${describeExit(result)} without a result`, failures: [tailOutput(result.text)] }
    return summarizeVitestRun(JSON.parse(readFileSync(vitestJson, 'utf8')), result.text)
  }
}

/** A step stopped for writing nothing for its stall limit: the reason and its last log lines. */
export function stalledSummary(result) {
  const samples = result.stalled.diagnostics ? ` (samples: ${result.stalled.diagnostics})` : ''
  return { counts: `stalled after ${result.stalled.minutes} min without output${samples}`, failures: [tailOutput(result.text, 20)] }
}

/** One gate step with its stall limit (`piece.stallMs`, else stepStallMs). */
async function runPieceOnce(piece, logDir, signal) {
  const result = await run(piece.command, piece.args, join(logDir, `${piece.id}.log`), piece.env ?? {}, root, false, signal, { stallMs: piece.stallMs ?? stepStallMs(piece.id) })
  if (signal?.aborted) return { skipped: true }
  return { result, summary: result.stalled ? stalledSummary(result) : piece.summarize(result) }
}

/**
 * Adds the per-file result stream to a vitest piece: the progress reporter, its file, the JSON
 * report path and the rerun of the files a crash or stall left without a result (`rerunArgs`
 * builds that run's vitest arguments for the files).
 */
const progressReporterPath = resolve(root, progressReporter)

export function withVitestWatch(logDir, piece, json, rerunArgs) {
  const name = piece.id.replace(/[^\w-]/gu, '-')
  const progress = join(logDir, `${name}-progress.jsonl`)
  return {
    ...piece,
    // --logHeapUsage: each `end` event carries the test thread's heap, so a thread that dies of a
    // full heap shows which files grew it (scripts/lib/stallReport.mjs).
    args: [...piece.args, `--reporter=${progressReporterPath}`, '--logHeapUsage'],
    watch: {
      progress,
      json,
      runArgs: rerunArgs,
      rerun: (files) => {
        const rerunJson = vitestJsonPath(logDir, `${name}-rerun`)
        return { command: process.execPath, args: [...rerunArgs(files), ...vitestJsonReporters(rerunJson), `--reporter=${progressReporterPath}`, '--logHeapUsage'], env: piece.env, progress: join(logDir, `${name}-rerun-progress.jsonl`), json: rerunJson }
      },
    },
  }
}

/**
 * Runs a vitest piece with the per-file result stream (scripts/lib/vitestWatch.mjs). A run in
 * which no file finishes for `fileStallMs` (POUTINE_GATE_STALL_MS, default 5 min), or that writes
 * nothing for its step stall limit, is stopped by its own process group. After a clean run the
 * report is the JSON's as before; after a crash or stall the files without a result are rerun
 * once and the report names every failed file and each file that stalled or crashed again.
 * `clock(progressPath)` is the time both stall checks read (a test moves it; real time by default).
 */
export async function runWatchedPiece(piece, signal, { logDir, fileStallMs = stallLimitMs(), pollMs = 5_000, outputStallMs = piece.stallMs ?? stepStallMs(piece.id), clock = () => Date.now() } = {}) {
  const once = async (spec, label) => {
    const stop = new AbortController()
    const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
    let fileStall = null
    const timer = setInterval(() => {
      const events = readProgressEvents(spec.progress)
      if (!events.length) return
      const now = clock(spec.progress)
      if (msSinceProgress(events, events[0].at, now) <= fileStallMs) return
      clearInterval(timer)
      fileStall = `${stallLine(events, fileStallMs, now)} (stacks and samples: ${stallDiagnosticsDir(spec.progress)})`
      void requestStallDiagnostics(spec.progress).finally(() => stop.abort())
    }, Math.min(pollMs, fileStallMs))
    // esbuild spawns ESBUILD_BINARY_PATH as a program. The wrapper is a node script, which Windows
    // cannot start, so a Windows gate uses the real esbuild binary (PORT-1).
    const esbuildDiag = hostPlatform() === 'win32' ? {} : { ESBUILD_BINARY_PATH: esbuildExitWrapper, POUTINE_ESBUILD_EXIT_LOG: join(logDir, 'esbuild-exits.txt') }
    const result = await run(spec.command, spec.args, join(logDir, `${label}.log`), { ...(spec.env ?? {}), POUTINE_GATE_PROGRESS: spec.progress, ...esbuildDiag }, root, false, combined, {
      stallMs: outputStallMs,
      now: () => clock(spec.progress),
      onStall: async () => {
        await requestStallDiagnostics(spec.progress)
        return stallDiagnosticsDir(spec.progress)
      },
    })
    clearInterval(timer)
    keepFirstFailures(logDir, spec.json ?? piece.watch.json, { root, run: label })
    const events = readProgressEvents(spec.progress)
    const outputStall = result.stalled ? `stalled after ${result.stalled.minutes} min without output; ${stallLine(events, outputStallMs, clock(spec.progress))} (stacks and samples: ${result.stalled.diagnostics})` : null
    return { result, stall: fileStall ?? outputStall, state: progressState(events) }
  }
  const first = await once({ command: piece.command, args: piece.args, env: piece.env, progress: piece.watch.progress }, piece.id)
  if (signal?.aborted) return { skipped: true }
  if (!first.stall && existsSync(piece.watch.json)) return { result: first.result, summary: piece.summarize(first.result), failedFiles: failedOrBlamed(first) }
  const reason = first.stall ?? `${describeExit(first.result)} without a result`
  const files = filesWithoutResult(first.state)
  let rerun = null
  let rerunReason = null
  if (files.length) {
    const spec = piece.watch.rerun(files)
    const second = await once(spec, `${piece.id}-rerun`)
    if (signal?.aborted) return { skipped: true }
    rerun = second.state
    rerunReason = second.stall ?? (existsSync(spec.json) ? null : `${describeExit(second.result)} without a result`)
  }
  const report = watchedReport({ first: first.state, reason, rerun, rerunFiles: files, rerunReason })
  const failedFiles = [...first.state.failedFiles, ...(rerun ? [...rerun.failedFiles, ...filesWithoutResult(rerun)] : files)]
  return { result: { ...first.result, code: report.ok ? 0 : 1 }, summary: { counts: report.counts, failures: report.failures }, failedFiles }
}

/**
 * The files a finished vitest run failed, with each file an unhandled error is blamed on (vitest
 * names that one relative to its root; the progress stream, relative to the checkout).
 */
function failedOrBlamed(run) {
  const ran = [...run.state.ended.keys()]
  const blamed = unhandledVitestErrors(run.result.text).map((error) => error.file).filter(Boolean)
  const slash = (file) => file.split(sep).join('/')
  const ranSlash = ran.map(slash)
  return unique([...run.state.failedFiles.map(slash), ...blamed.map((file) => {
    const wanted = slash(file)
    return ranSlash.find((name) => name === wanted || name.endsWith(`/${wanted}`)) ?? wanted
  })])
}

/** A vitest piece's command up to its vitest binary (node, or heavy-run.sh and node). */
function vitestCommandPrefix(args) {
  return args.slice(0, args.findIndex((arg) => arg.endsWith('vitest/vitest.mjs')))
}

/**
 * The test files a vitest piece selects, relative to the checkout vitest runs in (as the
 * progress stream names them): its own arguments without the reporters, resolved by vitest without running.
 */
export async function selectedTestFiles(piece) {
  const at = piece.args.findIndex((arg) => arg.endsWith('vitest/vitest.mjs'))
  const cli = piece.args.slice(at + 1).filter((arg) => !arg.startsWith('--reporter') && !arg.startsWith('--outputFile'))
  const { createVitest, parseCLI } = await import('vitest/node')
  const { filter, options } = parseCLI(['vitest', ...cli])
  const ctx = await createVitest('test', { ...options, watch: false })
  try {
    return unique((await ctx.getRelevantTestSpecifications(filter)).map((spec) => relative(root, spec.moduleId).split(sep).join('/')))
  } finally {
    await ctx.close()
  }
}

/**
 * The piece run over `files` only (`vitest run`, the piece's own projects and workers): with
 * `name`, its own id, log, JSON and progress stream; without, the piece's.
 */
export function pieceForFiles(piece, files, { logDir, name = null }) {
  const json = name ? vitestJsonPath(logDir, name) : piece.watch.json
  const progress = name ? join(logDir, `${name}-progress.jsonl`) : piece.watch.progress
  return {
    ...piece,
    id: name ?? piece.id,
    stallMs: piece.stallMs ?? stepStallMs(piece.id),
    args: [...vitestCommandPrefix(piece.args), ...piece.watch.runArgs(files), ...vitestJsonReporters(json), `--reporter=${progressReporterPath}`],
    summarize: summarizeVitestResult(json),
    watch: { ...piece.watch, progress, json },
  }
}

/**
 * A vitest piece marked `failuresFirst`, with the worktree's failure records: when the last run
 * left test files failing that this run still selects, they run first on their own; if one still
 * fails the step fails then, otherwise the rest of the selection runs without them. The files
 * this run leaves failing are recorded for the next one ([] after a pass).
 */
export async function runVitestPiece(piece, signal, { logDir, failures = null, select = selectedTestFiles }) {
  const outcome = await runVitestPieceOnce(piece, signal, { logDir, failures, select })
  if (!outcome.skipped) logFlakes(logDir, piece, outcome)
  return outcome
}

/** Appends a line to the run-wide flake log (<gate log root>/flakes.log) for each test the first run failed and a rerun passed. */
function logFlakes(logDir, piece, outcome) {
  try {
    const kept = readKeptFailures(logDir)
    if (kept.length) appendFlakeLog(join(dirname(logDir), 'flakes.log'), flakeCandidates(kept, passedTestFiles(logDir, piece, outcome)), { worktree: root })
  } catch {
    // best-effort: the flake log is a record only
  }
}

async function runVitestPieceOnce(piece, signal, { logDir, failures, select }) {
  if (!piece.failuresFirst || !failures) return runWatchedPiece(piece, signal, { logDir })
  const previous = failures.read(piece.id)
  let plan = null
  if (previous.length) {
    try {
      plan = failuresFirstPlan(previous, await select(piece))
    } catch {
      plan = null
    }
  }
  let outcome
  if (!plan) {
    outcome = await runWatchedPiece(piece, signal, { logDir })
  } else {
    console.log(`gate: ${piece.id}: the ${plan.first.length} test file(s) that failed last time run first: ${plan.first.join(', ')}`)
    const first = await runWatchedPiece(pieceForFiles(piece, plan.first, { logDir, name: `${piece.id}-failed-first` }), signal, { logDir })
    if (first.skipped || first.result.code !== 0 || !plan.rest.length) {
      outcome = first.skipped || first.result.code === 0 ? first : { ...first, summary: { ...first.summary, counts: `${first.summary.counts} in the files that failed last time; the other ${plan.rest.length} not run` } }
    } else {
      const rest = await runWatchedPiece(pieceForFiles(piece, plan.rest, { logDir }), signal, { logDir })
      outcome = rest.skipped ? rest : { ...rest, summary: { ...rest.summary, counts: `${sumCounts(first.summary.counts, rest.summary.counts)} (${plan.first.length} failed last time, run first)` } }
    }
  }
  if (!outcome.skipped) failures.record(piece.id, outcome.result.code === 0 ? [] : outcome.failedFiles ?? [])
  return outcome
}

/** Entry names in `dir`, or [] when it cannot be read. */
function entryNames(dir) {
  try {
    return readdirSync(dir)
  } catch {
    // best-effort: a directory that cannot be listed is empty
    return []
  }
}

/** Fewest and most vitest workers a gate starts (vitestWorkers); the floor drops to 2 on an overloaded machine. */
export const vitestWorkerFloor = 4
export const vitestWorkerOverloadFloor = 2
export const vitestWorkerCap = 14

/**
 * Vitest workers from the CPU that is free now: `cores` minus the 1-minute load average `load`,
 * less a reserve for the gate's other pieces (tsc, lint, Swift) that start beside vitest ('full'
 * reserves 4 cores, 'quick' 3), at least vitestWorkerFloor and at most vitestWorkerCap. Busy
 * heavy-run slots do not count: a slot held by a Swift run that mostly waits on timers leaves
 * its CPU idle, and dividing by slots left most of an 18-core Mac unused (3 workers at load 8).
 * When the load is above the core count every run, in a slot or not (the quick gate's and a
 * small related run start without one), gets vitestWorkerOverloadFloor: five slots at 4 workers
 * plus the slotless runs put load 48 on 18 cores.
 * A machine with less than concurrentGateBytes gets vitestWorkerOverloadFloor whatever its CPU:
 * the workers are threads of one process, which reached 4.75 GiB on a 7.7 GiB machine and froze
 * the suite in swap with 39 of its 2,027 files left.
 */
export function vitestWorkers(cores, load, mode, memoryBytes = Infinity) {
  if (memoryBytes < concurrentGateBytes) return vitestWorkerOverloadFloor
  const reserve = mode === 'quick' ? 3 : 4
  const floor = load > cores ? vitestWorkerOverloadFloor : vitestWorkerFloor
  return Math.min(vitestWorkerCap, Math.max(floor, Math.floor(cores - load - reserve)))
}

function vitestWorkerArgs(mode = 'full') {
  return [`--maxWorkers=${vitestWorkers(availableParallelism(), loadavg()[0], mode, totalmem())}`]
}

function vitestReporterArgs(vitestJson, mode = 'full') {
  return [...vitestWorkerArgs(mode), ...vitestJsonReporters(vitestJson)]
}

function vitestJsonReporters(vitestJson) {
  return ['--reporter=dot', '--reporter=json', `--outputFile.json=${vitestJson}`]
}

/**
 * The environment of the vitest pieces: Node's on-disk compile cache in the gate cache (shared
 * by the hook snapshots like the other gate caches), so the modules Node loads itself (vitest,
 * the externalized dependencies) are not compiled again on every run. Measured (S13, same files
 * and load): node project import 6.6 s -> 6.0 s and 19.1 s -> 17.8 s wall, a UI sample import
 * 10.6-11.7 s -> 9.6 s.
 */
export function vitestPieceEnv(cacheDir = gateCacheDir()) {
  const child = 'node-compile-cache'
  // A posix cache path (the tests pass `/cache/gate`) stays posix. A Windows path stays a Windows path Node can open.
  const native = cacheDir.includes('\\') || /^[A-Za-z]:[\\/]/u.test(cacheDir)
  return { NODE_COMPILE_CACHE: native ? join(cacheDir, child) : posix.join(cacheDir, child) }
}

/** The bench piece: after every other piece (`trail`), the bench project's files one at a time. */
function benchPiece(logDir, command, vitestArgs) {
  const vitestJson = vitestJsonPath(logDir, 'vitest-bench')
  return withVitestWatch(logDir, {
    id: 'vitest:bench',
    trail: true,
    quietCpu: true,
    env: vitestPieceEnv(),
    command,
    args: [...vitestArgs, onlyBench, '--no-file-parallelism', ...vitestJsonReporters(vitestJson)],
    inputs: stepInputs.all,
    summarize: summarizeVitestResult(vitestJson),
  }, vitestJson, (files) => ['node_modules/vitest/vitest.mjs', 'run', ...files, onlyBench, '--no-file-parallelism'])
}

/**
 * A change to one of these can affect every test, so vitest runs the whole suite: the
 * dependencies, the vitest config, the tsconfigs vite resolves for src/ and scripts/, and the
 * setup files every test loads.
 */
const wholeSuitePatterns = [
  /^package-lock\.json$/u,
  /^vitest\.config\.[cm]?[jt]s$/u,
  /^tsconfig(?:\.app|\.node)?\.json$/u,
  /^src\/test\/(?:setup|domSetup|logIsolation)\.ts$/u,
]

/**
 * Files of these kinds stay whole-suite triggers until `scopedFiles` maps them: a new config
 * file, vitest config, tsconfig, ESLint config or test setup file runs everything until someone
 * records the tests that read it.
 */
const unmappedGlobalPatterns = [
  /^config\//u,
  /^vitest\.[^/]*config\.[cm]?[jt]s$/u,
  /^tsconfig[^/]*\.json$/u,
  /^eslint[^/]*\.js$/u,
  /^src\/test\/[^/]*(?:setup|logIsolation)[^/]*\.ts$/u,
]

/** The quick gate lints only the changed files, so an ESLint config change runs the full commit gate (which lints every file); its vitest run is still scoped. */
const lintGlobalPatterns = [/^eslint[^/]*\.js$/u]

const principleTests = ['src/tests/principleRatchets.test.ts', 'scripts/check-principles.test.mjs']
const noCompatTests = ['src/tests/noCompat.test.ts']
const eslintConfigTests = ['src/tests/guardsAreLive.test.ts', 'src/tests/principleRatchets.test.ts']
/**
 * Files that no test imports (or that are read through a script), mapped to the test files that
 * read them; an empty list means no vitest test reads the file (its own step or script covers it).
 * Their checks (principles:check, concern-owners:check, no-compat:check) are in every quick run.
 * The quick run already runs a changed gate.mjs; gate.test.mjs tests it. A test in gate.test.mjs
 * fails when a tracked config/ file has no entry here.
 */
const scopedFiles = [
  ['config/principle-ratchets.json', [...principleTests, 'src/tests/kindBranchGuard.test.ts', 'src/tests/sourceReadingTestsPolicy.test.ts']],
  ['config/principle-ids.json', principleTests],
  ['config/ratchet-policy.json', ['src/tests/principleRatchets.test.ts']],
  ['config/concern-owner-allowlist.json', ['src/tests/concernOwners.test.ts']],
  ['config/concern-owner-policy.json', ['src/tests/concernOwners.test.ts']],
  ['config/no-compat-allowlist.json', noCompatTests],
  ['config/duplication-baseline.json', ['src/tests/principleRatchets.test.ts']],
  ['config/sibling-test-covered-elsewhere.json', ['scripts/lib/siblingTests.test.mjs', 'src/tests/principleRatchets.test.ts']],
  ['config/semgrep-policy.json', ['scripts/semgrep-check.test.mjs']],
  ['config/test-platforms.json', ['scripts/test-platforms.test.mjs']],
  ['config/journey-budgets.json', ['tests/journeys/journeyBudgets.test.ts']],
  ['config/swift-test-platforms.json', ['scripts/test-platforms.test.mjs']],
  ['.gitleaks.toml', ['scripts/gitleaks-check.test.mjs']],
  [/^config\/semgrep-rules\//u, ['scripts/semgrep-check.test.mjs']],
  ['config/allowed-fixture-terms.json', ['scripts/audit-fixture-names.test.mjs']],
  ['config/public-export.json', ['scripts/check-public-export.test.mjs', 'scripts/dev/new-public-repo.test.mjs']],
  ['config/ios-index-performance-targets.json', ['scripts/ios-index-probe.test.mjs']],
  ['eslint.config.js', eslintConfigTests],
  ['eslint.ignores.js', eslintConfigTests],
  ['eslint.typechecked.config.js', ['src/tests/principleRatchets.test.ts', 'src/tests/guardsAreLive.test.ts']],
  ['eslint.typechecked.strict.config.js', []],
  ['tsconfig.playwright.json', []],
  ['tsconfig.electron-e2e.json', []],
  ['tsconfig.typechecked.configs.json', []],
  ['tsconfig.scripts.json', ['src/tests/guardsAreLive.test.ts']],
  ['vitest.live.config.ts', []],
  ['vitest.mutation.config.ts', []],
  ['vitest.perf.config.ts', ['tests/support/worktreePort.test.ts']],
  ['scripts/heavy-run.sh', ['scripts/heavy-run.test.mjs', 'scripts/gate.test.mjs']],
  ['scripts/gate.mjs', ['scripts/gate.test.mjs']],
]

/** The test files that read a scoped file, or null when `file` is not in `scopedFiles`. */
export function scopedTestsFor(file) {
  const entry = scopedFiles.find(([key]) => (typeof key === 'string' ? key === file : key.test(file)))
  return entry ? entry[1] : null
}

const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/u

/** The first changed file that can affect every test (vitest then runs the whole suite), or undefined. */
export function wholeSuiteFile(files, packageJsonWidens = () => gitPackageJsonWidens(root, snapshotSubject)) {
  return files.find((file) => !testFile.test(file) && (file === 'package.json'
    ? packageJsonWidens()
    : wholeSuitePatterns.some((pattern) => pattern.test(file))
      || (scopedTestsFor(file) === null && unmappedGlobalPatterns.some((pattern) => pattern.test(file)))))
}

/** The source name without its extension: `note.ts` and `policy.mjs` both keep the stem tests match. */
function sourceStem(name) {
  return name.replace(/\.[cm]?[jt]sx?$/u, '')
}

/**
 * True when `testName` is the test for `sourceName`: same stem, or a longer stem that starts
 * with that name and a dot or hyphen (`note.extra.test.ts`). `notebook.test.ts` is not a test
 * for `note.ts`.
 */
function testNamedForSource(sourceName, testName) {
  const base = sourceStem(sourceName)
  const stem = testName.replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/u, '')
  return stem === base || stem.startsWith(`${base}.`) || stem.startsWith(`${base}-`)
}

/**
 * Test files a quick run adds to `vitest related`: the mapped tests of scoped files, and, when
 * no test imports a changed non-test source file (`relatedCount` 0), the test files named for
 * that source. A flat directory such as `scripts/` holds many unrelated tests; naming is what
 * selects, and a test that names the path or walks the directory is added separately. The
 * repo-wide guards ran in the fail-fast stage.
 */
export function quickExtraTests(files, relatedCount, listDir = (dir) => entryNames(join(root, dir))) {
  const extra = new Set()
  for (const file of files) for (const test of scopedTestsFor(file) ?? []) extra.add(test)
  const sources = files.filter((file) => lintable.test(file) && !testFile.test(file) && scopedTestsFor(file) === null)
  if (relatedCount === 0 && sources.length) {
    const namesByDir = new Map()
    for (const file of sources) {
      const dir = dirname(file).split(sep).join('/')
      if (!namesByDir.has(dir)) namesByDir.set(dir, listDir(dir))
      for (const name of namesByDir.get(dir)) {
        if (testFile.test(name) && testNamedForSource(basename(file), name)) extra.add(posix.join(dir, name))
      }
    }
  }
  return [...extra]
}

/** The mode line for <logDir>/mode.txt. */
export function quickModeLine(decision, relatedCount) {
  return decision.mode === 'full' ? `full: ${decision.reason}` : `quick, ${relatedCount} related test files`
}

/** `full` when a changed file can affect every test or the lint of every file; a wide related set stays quick. */
export function quickDecision(files) {
  const globalFile = wholeSuiteFile(files)
  if (globalFile) return { mode: 'full', reason: `${globalFile} can affect every test` }
  const lintFile = files.find((file) => lintGlobalPatterns.some((pattern) => pattern.test(file)))
  if (lintFile) return { mode: 'full', reason: `${lintFile} can affect the lint of every file` }
  return { mode: 'quick', reason: '' }
}

const lintable = /\.(?:[cm]?[jt]sx?)$/u
const lintTypedRoots = /^(?:src|electron)\//u
const eslintBin = 'node_modules/eslint/bin/eslint.js'
const tscBin = 'node_modules/typescript/bin/tsc'

function gateSelfPath() {
  return fileURLToPath(import.meta.url)
}

/** Plain eslint caches by content. The typechecked config stays uncached and single-threaded. */
export function eslintArgs(typed, files) {
  const scope = files ? ['--no-warn-ignored', ...files] : ['.']
  if (typed) return [eslintBin, '--config', 'eslint.typechecked.strict.config.js', '--max-warnings', '0', '--concurrency=off', ...scope]
  return [eslintBin, '--max-warnings', '0', '--cache', '--cache-strategy', 'content', '--cache-location', 'node_modules/.cache/poutine-gate/eslint/', '--concurrency=3', ...scope]
}

/**
 * `tsc -b` decides a project is up to date from its inputs' file times, and npm keeps the publish
 * times of the files it unpacks, so a dependency upgrade's new typings in node_modules (Electron
 * 44's clipboard API, item 14a) passed a plain `tsc -b`. A change to a dependency manifest forces
 * the full check.
 */
const dependencyManifest = /^package(?:-lock)?\.json$/u

/** `changed`: the change's files (null: not known, a plain build). */
export function tscPiece(changed = null) {
  const force = (changed ?? []).some((file) => dependencyManifest.test(file))
  return { id: 'tsc', command: process.execPath, args: [tscBin, '-b', ...(force ? ['--force'] : [])], inputs: stepInputs.js, summarize: exitSummary }
}

function checksPiece(id, scripts, inputs) {
  return {
    id,
    command: process.execPath,
    args: [gateSelfPath(), '--serial-checks', ...scripts],
    inputs,
    summarize: exitSummary,
  }
}

/** The lockfiles OSV-Scanner reads; a change to one rescans it. */
const scaLockfile = /(?:^|\/)(?:package-lock\.json|uv\.lock|Package\.resolved)$/u
const osvArgs = ['scan', 'source', '--config', 'osv-scanner.toml']

/**
 * The security scans (docs/security-scanning.md): Semgrep SAST, gitleaks secrets and OSV-Scanner
 * SCA. A known change set scans its files with Semgrep and gitleaks, and its changed lockfiles
 * with OSV-Scanner. An unknown one (null) or POUTINE_GATE_FULL=1 scans the whole tree, the whole
 * git history and every lockfile.
 */
export function securityPieces(changed, env = process.env, exists = (file) => existsSync(join(root, file))) {
  const piece = (id, command, args) => ({ id, command, args, inputs: stepInputs.all, summarize: exitSummary })
  if (!changed || env.POUTINE_GATE_FULL === '1') {
    return [
      piece('sast', process.execPath, ['scripts/semgrep-check.mjs']),
      piece('secrets', process.execPath, ['scripts/gitleaks-check.mjs']),
      piece('sca', process.execPath, ['scripts/osv-check.mjs', ...osvArgs, '--recursive', '.']),
    ]
  }
  const present = changed.filter(exists)
  if (!present.length) return []
  const locks = present.filter((file) => scaLockfile.test(file))
  return [
    piece('sast', process.execPath, ['scripts/semgrep-check.mjs', '--files', ...present]),
    piece('secrets', process.execPath, ['scripts/gitleaks-check.mjs', '--files', ...present]),
    ...(locks.length ? [piece('sca', process.execPath, ['scripts/osv-check.mjs', ...osvArgs, ...locks.flatMap((file) => ['-L', file])])] : []),
  ]
}

/**
 * Quick gate for a step's intermediate commits. `relatedCount` is the number of tests importing
 * `files`; `pathTests` are the tests that name a changed file or walk its directory; `swift` is the
 * swiftSelection result (null: no Swift pieces).
 */
export function quickGatePieces(logDir, files, relatedCount = null, { pathTests = [], swift = null, mainRoot = null, slow = false, selection = null, platform } = {}) {
  const vitestJson = vitestJsonPath(logDir)
  const present = files.filter((file) => existsSync(join(root, file)))
  const lintFiles = present.filter((file) => lintable.test(file))
  // The cheap checks and the typed lint of these files ran in the fail-fast stage.
  const pieces = [tscPiece(files), ...securityPieces(files)]
  if (lintFiles.length) pieces.push({ id: 'lint', command: process.execPath, args: eslintArgs(false, lintFiles), inputs: stepInputs.js, summarize: exitSummary })
  const relatedSources = present.length ? present : files
  const related = ['node_modules/vitest/vitest.mjs', 'related', '--run', '--passWithNoTests', ...relatedSources, ...unique([...quickExtraTests(files, relatedCount), ...pathTests])]
  pieces.push(...swiftPieces(swift, { mainRoot, slow, platform }))
  const projects = slow ? notBench : notSlow
  const scoped = slow ? selection : withoutSlowVitestFiles(selection)
  const { vitestArgs, ...passScope } = vitestRunScope(scoped ? { scope: 'related', selection: scoped } : null, related.slice(1))
  const notRun = passWithoutSlowRun(scoped)
  const vitestPiece = withVitestWatch(logDir, {
    id: 'vitest',
    slow: true,
    failuresFirst: true,
    env: vitestPieceEnv(),
    command: process.execPath,
    args: ['node_modules/vitest/vitest.mjs', ...vitestArgs, projects, ...vitestReporterArgs(vitestJson, 'quick')],
    ...passScope,
    ...(notRun ? { passWithoutRun: notRun } : {}),
    summarize: summarizeVitestResult(vitestJson),
  }, vitestJson, (files) => ['node_modules/vitest/vitest.mjs', 'run', ...files, projects, ...vitestWorkerArgs('quick')])
  pieces.push(vitestPiece)
  if (slow) pieces.push(benchPiece(logDir, process.execPath, related))
  return pieces
}

/**
 * The commit gate's vitest selection (scripts/lib/relatedSelection.mjs) from the repo's test
 * import graph: the test files within `depth` imports of a changed file, and `extrasFor(count)`,
 * the test files chosen for another reason (they name a changed path, read a mapped config file,
 * are a repo-wide guard, or failed last time; `count` is the number chosen by import). Each file
 * comes with the inputs its pass is keyed on: its transitive imports, or null (the whole tree)
 * for a file chosen for another reason. `transitive` is what `vitest related` would select.
 */
export function boundedSelection(graph, changed, extrasFor, depth = relatedImportDepth) {
  const near = testsWithinDepth(graph, changed, depth)
  const suite = new Set(graph.tests)
  const extras = new Set(unique(extrasFor(near.size)).filter((test) => suite.has(test)))
  const files = [...near.keys()].filter((test) => !extras.has(test)).map((test) => [test, transitiveImports(graph, test)])
  for (const test of extras) files.push([test, null])
  files.sort(([a], [b]) => a.localeCompare(b))
  return { tests: files.map(([test]) => test), files, related: near.size, transitive: testsWithinDepth(graph, changed, Infinity).size, suite: graph.tests.length, depth }
}

const failFastTestFiles = new Set(failFastTests.map((entry) => entry.file))

/**
 * `selection` without the slow vitest files (scripts/lib/slowTests.mjs). The same object when
 * none of its tests are slow. `droppedSlow` names what was removed. A quick run passes those
 * files to `vitest run` with `--project=!slow*`; when every file is slow, vitest exits 1
 * (`No test files found`) without running them.
 */
export function withoutSlowVitestFiles(selection) {
  if (!selection) return selection
  const slow = new Set(slowVitestFiles.map((entry) => entry.file))
  const droppedSlow = selection.tests.filter((file) => slow.has(file))
  if (!droppedSlow.length) return selection
  const keep = (file) => !slow.has(file)
  const filterMap = (map) => (map ? new Map([...map].filter(([file]) => keep(file))) : map)
  return {
    ...selection,
    tests: selection.tests.filter(keep),
    files: selection.files?.filter(([file]) => keep(file)),
    run: (selection.run ?? selection.tests).filter(keep),
    reused: filterMap(selection.reused),
    keys: filterMap(selection.keys),
    droppedSlow,
  }
}

/** Set on a vitest piece whose selection was only slow files, so the step passes without starting vitest. */
function passWithoutSlowRun(selection) {
  if (!selection?.droppedSlow?.length || selection.tests.length || (selection.run ?? []).length) return null
  const count = selection.droppedSlow.length
  if (count === 1) return '1 slow test file not run'
  return `${count} slow test files not run`
}

/** `selection` without the test files the fail-fast stage already ran. */
export function withoutFailFastTests(selection) {
  const keep = (test) => !failFastTestFiles.has(test)
  return { ...selection, tests: selection.tests.filter(keep), files: selection.files.filter(([test]) => keep(test)) }
}

/** `wholeSuiteSelection` over the checkout's import graph, built with a vitest context (a graph that cannot be built fails the gate). */
async function wholeSuiteSelectionFor(passes, projects, failed) {
  const { createVitest } = await import('vitest/node')
  const ctx = await createVitest('test', { watch: false, run: true, passWithNoTests: true })
  try {
    return wholeSuiteSelection(await vitestImportGraph(ctx, root), passes, projects, failed)
  } finally {
    await ctx.close()
  }
}

/** `boundedSelection` over the checkout's import graph, built with a vitest context, less the fail-fast tests. */
async function relatedSelection(changed, extrasFor) {
  const { createVitest } = await import('vitest/node')
  const ctx = await createVitest('test', { watch: false, run: true, passWithNoTests: true })
  try {
    return withoutFailFastTests(boundedSelection(await vitestImportGraph(ctx, root), changed, extrasFor))
  } finally {
    await ctx.close()
  }
}

/**
 * `selection` with this run's pass reuse: each file's pass key (`keys`), the files whose key
 * matches a recorded pass (`reused`, file to record) and the files to run (`run`). A file the last
 * gate left failing (`failed`) always runs. A store that is off (POUTINE_GATE_FULL=1, a dirty
 * tree) reuses nothing.
 */
export function withTestFileReuse(selection, passes, projects, failed = [], id = 'vitest') {
  const keys = passes?.testFileKeys(id, selection.files, projects) ?? new Map()
  const reused = passes?.findTestFiles(id, keys) ?? new Map()
  for (const file of failed) reused.delete(file)
  return { ...selection, keys, reused, run: selection.tests.filter((test) => !reused.has(test)) }
}

/**
 * The whole suite as a selection (`whole`): every test file but the slow ones, each keyed on its
 * transitive imports, so a whole-suite run reuses the files whose pass is unchanged. Reuse is off
 * (every file runs and records its pass) when `passes.fullRunDue()`: the scheduled full run.
 * @param {*} graph the repo's import graph (vitestImportGraph)
 */
export function wholeSuiteSelection(graph, passes, projects, failed = []) {
  const slow = new Set(slowVitestFiles.map((entry) => entry.file))
  const files = graph.tests.filter((test) => !slow.has(test)).map((test) => [test, transitiveImports(graph, test)]).sort(([a], [b]) => a.localeCompare(b))
  const selection = { tests: files.map(([test]) => test), files, related: files.length, transitive: files.length, suite: graph.tests.length, depth: null, whole: true }
  return withTestFileReuse(selection, passes?.fullRunDue() ? { ...passes, findTestFiles: () => new Map() } : passes, projects, failed)
}

/** The vitest count line for mode.txt and gate-mode.log: selected, reused and run test files. */
export function vitestCountLine(selection) {
  if (!selection) return 'vitest whole suite, reused 0'
  if (selection.whole) return `vitest whole suite ${selection.tests.length}, reused ${selection.reused?.size ?? 0}, ran ${selection.run?.length ?? selection.tests.length}`
  return `vitest related ${selection.tests.length} (${selection.related} within ${selection.depth} imports, ${selection.transitive} transitive), reused ${selection.reused?.size ?? 0}, ran ${selection.run?.length ?? selection.tests.length}`
}

/** Appends `line` to the hook's log, `<git-common-dir>/gate-mode.log`; a log that cannot be written is left out. */
async function appendGateModeLog(line) {
  const common = await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], gitLog('common-dir'))
  if (common.code !== 0) return
  try {
    appendLineSync(join(common.stdout.trim(), 'gate-mode.log'), `${new Date().toISOString()} gate[${process.pid}] top=${root} ${line}\n`)
  } catch {
    // best-effort: the hook's log is a record only
  }
}

/**
 * The test files of a vitest piece that passed in this run, from its result streams (the main run,
 * the failed-first run, and the crash rerun, in run order): a file whose last run ended passed
 * and that the outcome does not blame. A failed outcome that blames no file records nothing.
 */
export function passedTestFiles(logDir, piece, outcome) {
  const failed = new Set(outcome.failedFiles ?? [])
  if (!outcome.skipped && outcome.result?.code !== 0 && failed.size === 0) return []
  const name = piece.id.replace(/[^\w-]/gu, '-')
  const passed = passedFilesInStreams(logDir, runStreams(name))
  return [...passed].filter((file) => !failed.has(file))
}

function steps(logDir, related) {
  const vitestJson = vitestJsonPath(logDir)
  const reporters = vitestReporterArgs(vitestJson)
  const vitestResult = summarizeVitestResult(vitestJson)
  const playwright = (args) => ({ ...heavyRun(['--window-heavy', 'npx', 'playwright', 'test', ...args, '--reporter=line']), summarize: (result) => summarizePlaywrightOutput(result.text) })
  return {
    tsc: { command: process.execPath, args: [tscBin, '-b'], summarize: (result) => ({ failures: result.code ? [tailOutput(result.text, 40)] : [] }) },
    test: { ...heavyRun(['npm', 'test', '--', ...reporters]), summarize: vitestResult },
    related: { command: process.execPath, args: ['node_modules/vitest/vitest.mjs', 'related', '--run', ...related, ...reporters], summarize: vitestResult },
    swift: { ...heavyRun(['npm', 'run', 'swift:test']), summarize: (result) => summarizeSwiftOutput(result.text) },
    sim: { ...heavyRun(['npm', 'run', 'mobile:simulator:build:check', '--', '--offline']), summarize: (result) => summarizeSwiftOutput(result.text) },
    probe: { ...heavyRun(['npm', 'run', 'ios:index:probe', '--', '--no-build']), summarize: (result) => summarizeProbeOutput(result.text) },
    electron: playwright(['--config', 'playwright.electron.config.ts', '--workers=1']),
    web: playwright(['--project=e2e', '--workers=3']),
    mobile: playwright(['--config', 'playwright.mobile.config.ts', '--workers=3']),
  }
}

function duration(ms) {
  const seconds = Math.round(ms / 1000)
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`
}

/**
 * The checks the fail-fast stage (scripts/lib/failFast.mjs) leaves to the full gate. The code checks
 * do not read hand-written docs, so a docs-only change reuses their pass; the shared corpus check
 * reads shared/contracts and tests, not docs, so it stays with them. The prose check reads docs.
 */
const codeCheckScripts = ['dependency-policy:check', 'shared-corpus:check', 'popover-geometry:check', 'native-logging:check-final', 'knip']
const docCheckScripts = ['prose:check']

function exitSummary(result) {
  return { counts: result.code === 0 ? 'exit 0' : undefined, failures: result.code ? [tailOutput(result.text, 40)] : [] }
}


/**
 * The staged change set when the gate runs on the hook's snapshot, or null in an ordinary checkout
 * (then nothing is known about the change and every bench file runs). A move lists both paths:
 * a test that names the old path (an allowlist) must run.
 */
export async function snapshotChangedFiles(repo = root) {
  const log = join(tmpdir(), `poutine-gate-snapshot-${process.pid}.log`)
  const subject = await run('git', ['log', '-1', '--format=%s'], log, {}, repo)
  if (subject.code !== 0 || !subject.stdout.startsWith(snapshotSubject)) return null
  const diff = await run('git', ['diff', '--name-only', '--no-renames', 'HEAD^', 'HEAD'], log, {}, repo)
  if (diff.code !== 0) return null
  return markdownTextLines(diff.stdout).map((line) => line.trim()).filter(Boolean)
}

function unique(list) {
  return [...new Set(list)]
}

/**
 * The full gate's vitest selection: the whole suite when the change set is unknown (a gate run
 * outside the hook snapshot), `POUTINE_GATE_FULL=1` is set, the related tests could not be
 * counted (`relatedCount` null) or a global file changed; otherwise the related tests of the
 * change, however many (the merge batch gate runs the whole suite).
 */
export function fullVitestScope(changed, relatedCount, env = process.env, packageJsonWidens = undefined) {
  if (env.POUTINE_GATE_FULL === '1') return { scope: 'all', reason: 'POUTINE_GATE_FULL=1' }
  if (!changed) return { scope: 'all', reason: 'change set unknown (not on the hook snapshot)' }
  const globalFile = wholeSuiteFile(changed, packageJsonWidens)
  if (globalFile) return { scope: 'all', reason: `${globalFile} can affect every test` }
  if (relatedCount === null) return { scope: 'all', reason: 'could not count the related tests' }
  return { scope: 'related', reason: `${relatedCount} related test files` }
}

/** The guard tests every related full-gate run includes (the fail-fast stage ran the repo-wide ones). */
const fullGuardTests = ['scripts/check-principles.test.mjs']

/**
 * `vitest related` arguments over a known change set: the changed files, the tests that name a
 * changed file or walk its directory, the guard tests, and the quick gate's fallbacks.
 */
function relatedVitestFiles(plan) {
  const present = plan.changed.filter((file) => existsSync(join(root, file)))
  return [...(present.length ? present : plan.changed), ...relatedExtraTests(plan)]
}

/** The test files a related full-gate run adds to those the change's imports select. */
function relatedExtraTests(plan) {
  return unique([...fullGuardTests, ...quickExtraTests(plan.changed, plan.relatedCount ?? 0), ...plan.pathTests])
}

function relatedVitestArgs(plan) {
  return ['related', '--run', '--passWithNoTests', ...relatedVitestFiles(plan)]
}

/**
 * The bench step's vitest arguments: every bench file for a whole-suite run (no plan, or scope
 * `all`), otherwise only the bench files related to the change (none: it passes at once).
 */
export function fullBenchArgs(plan) {
  const vitest = [process.execPath, 'node_modules/vitest/vitest.mjs']
  if (!plan || plan.scope !== 'related') return [...vitest, 'run']
  return [...vitest, ...relatedVitestArgs(plan)]
}

/** A full-gate plan for a known change set (tests use it; execute() builds it with `commitPlan`). */
export function relatedPlan(changed, { relatedCount = 0, pathTests = [], swift = null, slowTests = slowTestsRequested({ env: {} }) } = {}) {
  return { changed, scope: 'related', reason: `${relatedCount} related test files`, relatedCount, pathTests, swift, slowTests }
}

/**
 * The vitest arguments of a run and what its pass is keyed on (scripts/lib/gatePasses.mjs). A
 * related run with a known selection is `vitest run` over the selected test files whose pass is
 * not reused (`testFiles`: per-file reuse, never an empty file list, which would run every test).
 * A whole-suite run, or a related run without a selection, is `fallback` keyed on every tracked file.
 */
function vitestRunScope(plan, fallback) {
  const selection = plan?.selection ?? null
  if (!selection) return { vitestArgs: fallback, inputs: stepInputs.all }
  return { vitestArgs: ['run', ...(selection.run ?? selection.tests)], testFiles: selection }
}

/**
 * Default commit gate, after the fail-fast stage: tsc, the other checks, the security scans, both
 * lints, vitest, and the Swift pieces the change needs. `plan` (from `commitPlan`) null: the whole suite, no Swift.
 */
export function commitGatePieces(logDir, plan = null) {
  const vitestJson = vitestJsonPath(logDir)
  const slow = plan?.slowTests?.slow === true
  const scopedPlan = plan?.selection && !slow ? { ...plan, selection: withoutSlowVitestFiles(plan.selection) } : plan
  const { vitestArgs, ...passScope } = vitestRunScope(scopedPlan, scopedPlan?.scope === 'related' ? relatedVitestArgs(scopedPlan) : ['run'])
  const notRun = passWithoutSlowRun(scopedPlan?.selection)
  return [
    tscPiece(plan?.changed ?? null),
    checksPiece('checks', codeCheckScripts, stepInputs.code),
    checksPiece('checks:docs', docCheckScripts, stepInputs.all),
    ...securityPieces(plan?.changed ?? null),
    { id: 'lint', command: process.execPath, args: eslintArgs(false), inputs: stepInputs.js, summarize: exitSummary },
    { id: 'lint:typechecked', command: process.execPath, args: eslintArgs(true), inputs: stepInputs.js, summarize: exitSummary },
    ...swiftPieces(plan?.swift ?? null, { mainRoot: plan?.mainRoot ?? null, slow, platform: plan?.platform }),
    withVitestWatch(logDir, {
      id: 'vitest',
      slow: true,
      failuresFirst: true,
      env: vitestPieceEnv(),
      ...queuedVitestCommand(scopedPlan, [process.execPath, 'node_modules/vitest/vitest.mjs', ...vitestArgs, slow ? notBench : notSlow, ...vitestReporterArgs(vitestJson)]),
      ...passScope,
      ...(notRun ? { passWithoutRun: notRun } : {}),
      summarize: summarizeVitestResult(vitestJson),
    }, vitestJson, (files) => ['node_modules/vitest/vitest.mjs', 'run', ...files, slow ? notBench : notSlow, ...vitestWorkerArgs('full')]),
    ...(slow ? [(() => { const bench = heavyRun(fullBenchArgs(plan)); return benchPiece(logDir, bench.command, bench.args) })()] : []),
  ]
}

/** A related run of at most this many test files starts at once, like the quick gate's vitest. */
export const unqueuedRelatedFileCap = 60

/**
 * The commit gate's vitest command: the whole suite or a large related run waits for a
 * heavy-run slot; a small related run (at most unqueuedRelatedFileCap files) starts at once, as
 * the quick gate's does, since it is sized by the free CPU anyway (vitestWorkers). A 34 s run
 * of 6 files waited 4 min for a slot behind two Swift runs.
 */
export function queuedVitestCommand(plan, args) {
  const selected = plan?.selection?.run ?? plan?.selection?.tests
  const files = selected ? selected.length : (plan?.relatedCount ?? 0) + (plan?.pathTests?.length ?? 0)
  if (plan?.scope === 'related' && files <= unqueuedRelatedFileCap) return { command: args[0], args: args.slice(1) }
  return heavyRun(args)
}

/**
 * The `swift` and `ios:simulator` pieces a swiftSelection result asks for (null: none). Both keep
 * their builds in the gate cache (`cacheDir`, which survives the hook's snapshot cleaning), one
 * `lockf` per package or DerivedData folder; `mainRoot` (the main checkout) fills the snapshot's
 * missing Pyodide cache and a cold DerivedData's SourcePackages.
 */
export function swiftPieces(wanted, { cacheDir = gateCacheDir(), mainRoot = null, slow = false, parallel = slow && process.env.POUTINE_SWIFT_PARALLEL === '1', platform = hostPlatform(), log = console.log } = {}) {
  if (!wanted) return []
  const { selection, deferred } = swiftSelectionOn(wanted, platform, swiftPackagesOn(platform))
  if (deferred.length) log(`gate: not run on ${platform}, owed to platform-verify before landing: ${deferred.join(', ')}`)
  const pieces = []
  if (selection.lint || selection.packages.length) {
    pieces.push({
      id: 'swift',
      slow: true,
      ...heavyRun([process.execPath, 'scripts/run-swift-tests.mjs', '--packages', selection.packages.join(','), '--scratch-root', join(cacheDir, 'swift-build'), ...(selection.lint ? [] : ['--no-lint']), ...(slow ? [] : ['--skip-slow']), ...(parallel ? ['--parallel'] : [])]),
      inputs: stepInputs.swift,
      summarize: (result) => summarizeSwiftOutput(result.text),
    })
  }
  if (selection.simulatorBuild) {
    // A trail piece: it starts after the pool (swift included) has finished, so an Xcode build
    // never shares the CPU with the Swift chaos tests, and it is skipped when any piece failed.
    pieces.push({
      id: 'ios:simulator',
      trail: true,
      ...heavyRun([
        ...fileLock(platform, join(cacheDir, 'simulator-build-check.lock')),
        process.execPath, 'scripts/mobile-simulator-build-check.mjs', '--offline',
        '--derived-data', join(cacheDir, 'simulator-build-check'),
        ...(mainRoot ? ['--vendor-cache-root', mainRoot] : []),
        ...(selection.uiTestBuild ? ['--ui-tests'] : []),
      ]),
      inputs: stepInputs.simulator,
      summarize: (result) => summarizeSwiftOutput(result.text),
    })
  }
  return pieces
}

const gitLog = (name) => join(tmpdir(), `poutine-gate-${name}-${process.pid}.log`)

/** Runs one git command in the repo for scripts/lib/uiLabelTests.mjs. */
const labelGit = (args) => run('git', args, gitLog('labels'), {}, root)

/** Lines of a git command's stdout; [] when it fails or finds nothing (git grep exits 1). */
async function gitLines(args, repo, name) {
  const result = await run('git', args, gitLog(name), {}, repo)
  if (result.code !== 0) return []
  return markdownTextLines(result.stdout).map((line) => line.trim()).filter(Boolean)
}

/** Every Package.swift's `.package(path:)` dependencies, keyed by repo-relative package dir. */
export async function swiftPackageGraph(repo = root) {
  const files = (await gitLines(['ls-files', '--', '*Package.swift'], repo, 'swift-packages'))
    .filter((file) => basename(file) === 'Package.swift' && !file.startsWith('.claude/'))
  const graph = {}
  for (const file of files) graph[dirname(file)] = parsePackageDependencies(dirname(file), readFileSync(join(repo, file), 'utf8'))
  return graph
}

/**
 * Tested Swift packages whose Swift files name `path`: whole, or split into consecutive pieces
 * that one file names (tests join `shared/contracts` and `merge/cases.json`, or
 * `shared/contracts`, `person` and `directory-url-policy.json`; scripts/lib/swiftSelection.mjs).
 * A cut into three or more pieces counts only in a test file, where the run-time joins are.
 */
export async function swiftPathMentions(path, repo = root) {
  const pathspecs = testedSwiftPackages.map((dir) => `:(glob)${dir}/**/*.swift`)
  const testPathspecs = testedSwiftPackages.map((dir) => `:(glob)${dir}/Tests/**/*.swift`)
  const hits = new Set()
  for (const { pieces, wholeWords } of pathPieceSets(path)) {
    const flags = wholeWords ? ['-w'] : []
    const args = ['grep', '-l', '-F', ...flags, '--all-match', ...pieces.flatMap((piece) => ['-e', piece]), '--', ...(wholeWords ? testPathspecs : pathspecs)]
    for (const file of await gitLines(args, repo, 'swift-mentions')) {
      const dir = testedSwiftPackages.find((candidate) => file.startsWith(`${candidate}/`))
      if (dir) hits.add(dir)
    }
  }
  return testedSwiftPackages.filter((dir) => hits.has(dir))
}

/** The main worktree for a git common dir (`<main>/.git`), or null for a bare repository. */
export function mainCheckoutFromCommonDir(commonDir) {
  return basename(commonDir) === '.git' ? dirname(commonDir) : null
}

/** The main checkout of `repo`'s repository (where the offline caches live), or null. */
export async function mainCheckout(repo = root) {
  const [commonDir] = await gitLines(['rev-parse', '--path-format=absolute', '--git-common-dir'], repo, 'common-dir')
  return commonDir ? mainCheckoutFromCommonDir(commonDir) : null
}

/** The Swift gates a known change set needs (scripts/lib/swiftSelection.mjs). */
export async function swiftSelectionFor(changed, repo = root) {
  const dependencies = await swiftPackageGraph(repo)
  const mentions = new Map()
  for (const file of changed.filter((path) => path.startsWith('shared/'))) mentions.set(file, await swiftPathMentions(file, repo))
  return selectSwiftGates(changed, { dependencies, mentions: (path) => mentions.get(path) ?? [] })
}

/** The swift line for mode.txt and the gate output. */
export function swiftModeLine(selection) {
  return selection ? selection.reason : 'swift: change set unknown (not on the hook snapshot); no Swift pieces (run `npm run gate -- --only swift,sim`)'
}

/** True when `text` names `needle` as a whole path (not inside a longer name or path). */
function namesWholePath(text, needle, allowSlashBefore) {
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    const before = text[at - 1] ?? ''
    const after = text[at + needle.length] ?? ''
    if (/[\w-]/u.test(after) || (after === '.' && /\w/u.test(text[at + needle.length + 1] ?? ''))) continue
    if (before === '' || !/[\w.\-/]/u.test(before)) return true
    if (before === '/' && (allowSlashBefore || (text[at - 2] === '.' && !/[\w.]/u.test(text[at - 3] ?? '')))) return true
  }
  return false
}

/** True when a test file's text names `file` by its repo path or by its path relative to the test. */
export function testNamesPath(text, testPath, file) {
  if (namesWholePath(text, file, true)) return true
  return namesWholePath(text, posix.relative(posix.dirname(testPath), file), false)
}

/**
 * Vitest test files a change reaches without an import: the tests whose text names a changed file
 * (CSS, JSON, contract vectors, or a source file a guard reads or lists, like `electron/main.ts`
 * or an allowlisted path that moved), the tests that walk a directory holding one, and the tests
 * that read a computed path under one (scripts/lib/treeScanTests.mjs). `vitest related` follows
 * imports only.
 */
export async function pathMatchedTests(changed, repo = root) {
  if (changed.length === 0) return []
  const testSpecs = ['--', ':(glob)**/*.test.*', ':(glob)**/*.spec.*', ':(exclude).claude/**']
  const names = unique(changed.map((file) => basename(file)))
  const candidates = (await gitLines(['grep', '-l', '-F', ...names.flatMap((name) => ['-e', name]), ...testSpecs], repo, 'path-tests')).filter((test) => testFile.test(test))
  const named = candidates.filter((test) => {
    const text = readFileSync(join(repo, test), 'utf8')
    return changed.some((file) => testNamesPath(text, test, file))
  })
  const directories = repoDirectories(await gitLines(['ls-files'], repo, 'tree-scan-dirs'))
  const texts = (tests) => tests.map((test) => ({ path: test, text: readFileSync(join(repo, test), 'utf8') }))
  const walkers = (await gitLines(['grep', '-l', '-E', walkCallGrepPattern, ...testSpecs], repo, 'tree-scan-tests')).filter((test) => testFile.test(test))
  const readers = (await gitLines(['grep', '-l', '-E', computedReadGrepPattern, ...testSpecs], repo, 'computed-read-tests')).filter((test) => testFile.test(test))
  const scanning = treeScanTestsFor(changed, texts(walkers), directories)
  const computed = computedReadTestsFor(changed, texts(readers), directories)
  return unique([...named, ...scanning, ...computed]).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/**
 * The full gate's plan for `changed` (null: unknown, so the whole suite and no Swift pieces).
 * `slowFlag` is `--slow`; `slowTests` says whether the slow tests run (scripts/lib/slowTests.mjs).
 */
export async function commitPlan(changed, env = process.env, slowFlag = false, { passes = null, failed = [] } = {}) {
  const slowTests = slowTestsRequested({ flag: slowFlag, env })
  if (!changed) return { changed: null, ...fullVitestScope(null, null, env), relatedCount: null, pathTests: [], swift: null, slowTests }
  const labels = await gitLabelTests(labelGit, snapshotSubject)
  const pathTests = unique([...(await pathMatchedTests(changed)), ...labels.tests]).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  let relatedCount = null
  let selection = null
  if (env.POUTINE_GATE_FULL !== '1' && !wholeSuiteFile(changed) && !labels.widened) {
    try {
      selection = await relatedSelection(changed.filter((file) => existsSync(join(root, file))), (related) => [...relatedExtraTests({ changed, relatedCount: related, pathTests }), ...failed])
      relatedCount = selection.related
      selection = withTestFileReuse(selection, passes, slowTests.slow ? notBench : notSlow, failed)
      if (!slowTests.slow) selection = withoutSlowVitestFiles(selection)
    } catch {
      relatedCount = null
      selection = null
    }
  }
  const scope = labels.widened && env.POUTINE_GATE_FULL !== '1' ? { scope: 'all', reason: labels.note } : fullVitestScope(changed, relatedCount === null ? null : relatedCount + pathTests.length, env)
  const wholeSuite = scope.scope === 'all' && passes?.active ? await wholeSuiteSelectionFor(passes, slowTests.slow ? notBench : notSlow, failed) : null
  return { changed, ...scope, relatedCount, pathTests, labelNote: labels.note, selection: scope.scope === 'related' ? selection : wholeSuite, swift: await swiftSelectionFor(changed), mainRoot: await mainCheckout(), slowTests }
}

/** The vitest line for mode.txt from a full-gate plan. */
export function fullModeLine(plan) {
  if (plan.scope !== 'related') return `full: whole vitest suite: ${plan.reason}`
  return `full: vitest related, ${plan.relatedCount} related test files, ${plan.pathTests.length} named by path${plan.labelNote ? `, ${plan.labelNote}` : ''}`
}

function reportStep(id, result, summary, elapsed) {
  const ok = result.code === 0
  const width = 18
  console.log(`${ok ? 'PASS' : isInfrastructureFailure(result) ? 'INFRA' : 'FAIL'} ${id.padEnd(width)} ${summary.counts ?? `exit ${result.code}`} (${duration(elapsed)})`)
  if (!ok) {
    const failures = summary.failures?.length ? summary.failures : [tailOutput(result.text)]
    console.log(failures.join('\n'))
  }
  return ok
}

/**
 * The pieces at once, then the trail pieces one by one. The gate
 * stops at the first failure: a failed fast piece
 * (any piece not marked `slow`) stops the slow pieces (vitest) at once, and any failure skips
 * the trail pieces. A step that exits 75 (scripts/lib/infraFailure.mjs: the scanner timed out or did not start)
 * fails the gate but stops nothing: vitest and the trail still run, since no check found a problem. A passing gate takes as long as before; a failing fast check costs only its own time.
 * With `passes` (scripts/lib/gatePasses.mjs), a piece whose inputs match a recorded pass prints
 * "unchanged since" and does not run, and a piece that passes is recorded. With `failures`
 * (scripts/lib/gateFailures.mjs), a `failuresFirst` vitest piece runs last time's failing files first.
 */
export async function runCommitGate(logDir, pieces = commitGatePieces(logDir), options = {}) {
  return runCommitGatePieces(logDir, pieces, options)
}

/**
 * What a vitest piece with per-file reuse leaves in the pass store: a failed run clears every
 * recorded pass (nothing recorded before it is trusted), then the files that passed are recorded;
 * a whole-suite run that reused nothing and passed stamps the full run (the schedule's clock).
 */
export function recordTestFileOutcome(passes, piece, passed, outcome) {
  if (!passes) return
  const ok = outcome.result?.code === 0 && !outcome.skipped
  if (!ok && !outcome.skipped) passes.clearTestFiles(piece.id)
  passes.recordTestFiles(piece.id, piece.testFiles.keys, passed)
  if (ok && piece.testFiles.whole && piece.testFiles.reused.size === 0) passes.noteFullRun()
}

/** Machines with less memory than this run the commit gate's steps one at a time. */
export const concurrentGateBytes = 16 * 1024 ** 3

/**
 * Whether the commit gate runs one step at a time. Side by side on a 7.7 GiB Linux machine, typed
 * lint took 3.3 GiB and tsc 2.6 GiB beside vitest, the security scan and Swift, and no step wrote
 * anything for four hours of swapping.
 */
export function gateRunsOneAtATime(memoryBytes = totalmem(), log = console.log) {
  const small = memoryBytes < concurrentGateBytes
  if (small) log(`gate: ${(memoryBytes / 1024 ** 3).toFixed(1)} GiB of memory: the steps run one at a time`)
  return small
}

/** The quick steps ahead of the slow ones, so a failing quick step costs no slow run. */
const fastFirst = (pieces) => [...pieces.filter((piece) => !piece.slow), ...pieces.filter((piece) => piece.slow)]

async function inTurn(pieces, start) {
  const outcomes = []
  for (const piece of pieces) outcomes.push(await start(piece))
  return outcomes
}

async function runCommitGatePieces(logDir, pieces, { passes = null, failures = null, oneAtATime = false }) {
  const trail = pieces.filter((piece) => piece.trail)
  const rest = pieces.filter((piece) => !piece.trail)
  const stopSlow = new AbortController()
  const runPiece = async (piece, signal) => {
    // Empty `run` would be `vitest run` of every file. Only-slow passes before that; a reused selection passes next.
    if (piece.passWithoutRun) return { piece, passWithoutRun: piece.passWithoutRun }
    if (piece.testFiles && !piece.testFiles.run.length) return { piece, reusedFiles: piece.testFiles }
    const key = passes?.keyFor(piece) ?? null
    const reused = key ? await passes.lookup(piece, key) : null
    if (reused) return { piece, reused }
    // The wall-clock bench files start when the CPU is quiet (scripts/lib/timingTests.mjs).
    if (piece.quietCpu) await waitForQuietCpu({ label: piece.id })
    const started = Date.now()
    console.log(`started ${piece.id}`)
    if (piece.testFiles?.reused.size) console.log(`gate: ${piece.id}: ${piece.testFiles.reused.size} of ${piece.testFiles.tests.length} selected test files passed unchanged before; ${piece.testFiles.run.length} run`)
    const outcome = piece.watch
      ? await runVitestPiece(piece, signal, { logDir, failures })
      : await runPieceOnce(piece, logDir, signal)
    // Each selected test file that passed is recorded, even when another file or step failed (per-file reuse).
    if (piece.testFiles) recordTestFileOutcome(passes, piece, passedTestFiles(logDir, piece, outcome), outcome)
    if (outcome.skipped || signal?.aborted) return { piece, skipped: true }
    return { piece, ...outcome, key, elapsed: Date.now() - started }
  }
  let failed = 0
  const note = (outcome) => {
    if (outcome.skipped) {
      console.log(`SKIP ${outcome.piece.id.padEnd(18)} stopped: an earlier step failed`)
      return 0
    }
    if (outcome.reused) {
      console.log(unchangedLine(outcome.piece.id, outcome.reused))
      return 0
    }
    if (outcome.passWithoutRun) {
      console.log(`PASS ${outcome.piece.id.padEnd(18)} ${outcome.passWithoutRun}`)
      return 0
    }
    if (outcome.reusedFiles) {
      console.log(`PASS ${outcome.piece.id.padEnd(18)} all ${outcome.reusedFiles.tests.length} selected test files unchanged since their passes`)
      return 0
    }
    if (reportStep(outcome.piece.id, outcome.result, outcome.summary, outcome.elapsed)) {
      passes?.record(outcome.piece, outcome.key)
      return 0
    }
    console.log(`  full log: ${join(logDir, `${outcome.piece.id}.log`)}`)
    return 1
  }
  const skip = (list) => { for (const piece of list) note({ piece, skipped: true }) }
  const startPiece = async (piece) => {
    const signal = piece.slow ? stopSlow.signal : undefined
    if (signal?.aborted) return { piece, skipped: true }
    const outcome = await runPiece(piece, signal)
    if (!piece.slow && !outcome.skipped && !outcome.reused && !outcome.reusedFiles && !outcome.passWithoutRun && outcome.result.code !== 0 && !isInfrastructureFailure(outcome.result)) stopSlow.abort()
    return outcome
  }
  const outcomes = oneAtATime ? await inTurn(fastFirst(rest), startPiece) : await Promise.all(rest.map(startPiece))
  for (const outcome of outcomes) failed += note(outcome)
  // Only an infrastructure failure (the scanner starved) leaves the trail (bench) worth running: no check found a problem.
  const onlyInfrastructure = outcomes.every((outcome) => outcome.skipped || outcome.reused || outcome.reusedFiles || outcome.passWithoutRun || outcome.result.code === 0 || isInfrastructureFailure(outcome.result))
  if (failed && !onlyInfrastructure) {
    skip(trail)
    return failed
  }
  for (const piece of trail) failed += note(await runPiece(piece))
  return failed
}

/** The exit code of a `--staged` (commit hook) gate; a passing one starts the detached status page rebuild first. */
export function afterStagedGate(code, refresh = refreshStatusPage) {
  if (code === 0) refresh()
  return code
}

/** True when the gate's root is inside <run dir>/gate-wt/, the worktree the commit hook runs `npm run gate` in. */
export function isGateWorktreeRoot(gateRoot, runDir) {
  if (!runDir) return false
  const rel = relative(join(runDir, 'gate-wt'), gateRoot)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** The exit code of a plain gate run; a pass inside the commit hook's gate worktree starts the status page rebuild, a developer's own run does not. */
export function afterGate(code, gateRoot = root, refresh = refreshStatusPage, runDir = statusPageRunDir()) {
  return isGateWorktreeRoot(gateRoot, runDir) ? afterStagedGate(code, refresh) : code
}

/**
 * True when this file is the script node runs. import.meta.main also holds when it was started
 * through a symlinked path: the --staged child starts as <tmpdir>/.../scripts/gate.mjs, macOS's
 * temp folder is behind the /var symlink, and Node runs a script by its real path, so comparing
 * the argv path with the module URL saw an import, and a --staged run ran no step and exited 0.
 * An earlier count of 30 scripts missed one: some switched to this check and the rest stayed pinned
 * under direct-run-argv. gate.mjs and runWithTimeout.mjs use this check.
 */
function isDirectRun() {
  return import.meta.main === true
}

async function runSerialChecks(scripts) {
  for (const script of scripts) {
    const logPath = join(tmpdir(), `poutine-gate-check-${script.replace(/[^\w.-]/gu, '_')}.log`)
    const result = await run('npm', ['run', script], logPath)
    if (result.code !== 0) {
      process.stdout.write(result.text)
      process.exit(result.code ?? 1)
    }
  }
  process.exit(0)
}

/** `git status --porcelain` lines that are untracked (`??`) or unstaged (second column). */
export function hygieneReport(porcelain) {
  const lines = markdownTextLines(porcelain).map((line) => line.replace(/\r$/u, '')).filter(Boolean)
  const untracked = lines.filter((line) => line.startsWith('?? '))
  const unstaged = lines.filter((line) => !line.startsWith('?? ') && line.length > 2 && line[1] !== ' ')
  return { untracked, unstaged }
}

/** Full mode fails on a dirty working tree. Quick mode reports it and still passes. */
/** the message file of the commit being made: POUTINE_COMMIT_MSG, else, when the gate runs in the commit hook's
 * snapshot (<run>/gate-wt/<name>-<md5 of the checkout path, 8 hex>), the COMMIT_EDITMSG of the checkout whose path
 * gives that name. The hook unsets git's commit environment and passes no message, so this is how the gate finds it. */
export async function commitMessageFile(repo = root, env = process.env) {
  if (env.POUTINE_COMMIT_MSG) return env.POUTINE_COMMIT_MSG
  const top = await snapshotTopCheckout(repo)
  if (top === undefined) return workingTreeCommitMessage(repo)
  if (!top) return null
  const log = join(tmpdir(), `poutine-gate-trailers-${process.pid}.log`)
  const gitDir = await run('git', ['rev-parse', '--absolute-git-dir'], log, {}, top)
  const file = join(gitDir.stdout.trim(), 'COMMIT_EDITMSG')
  return gitDir.code === 0 && existsSync(file) ? file : null
}

/** The checkout whose commit hook made the snapshot `repo` (null: not found); undefined when `repo` is no hook snapshot. */
export async function snapshotTopCheckout(repo = root) {
  const snapshot = basename(repo).match(/^(.+)-([0-9a-f]{8})$/)
  if (!snapshot || basename(dirname(repo)) !== 'gate-wt') return undefined
  const log = join(tmpdir(), `poutine-gate-trailers-${process.pid}.log`)
  const list = await run('git', ['worktree', 'list', '--porcelain'], log, {}, repo)
  return splitLines(list.stdout
    )
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .find((path) => basename(path) === snapshot[1] && createHash('md5').update(path).digest('hex').slice(0, 8) === snapshot[2]) ?? null
}

/**
 * What the commit hook's gate run is for (scripts/lib/commitGateMode.mjs): `{ kind, reason, files }`, or null
 * outside the hook snapshot and for a batch or scheduled gate (POUTINE_GATE_FULL=1), which run as asked.
 */
export async function hookCommitMode(repo = root, env = process.env) {
  if (env.POUTINE_GATE_FULL === '1') return null
  const top = await snapshotTopCheckout(repo)
  const files = top ? await snapshotChangedFiles(repo) : null
  const message = files ? await commitMessageFile(repo, env) : null
  if (!top || !files || !message || !existsSync(message)) return null
  const log = join(tmpdir(), `poutine-gate-mode-${process.pid}.log`)
  const git = (args, cwd = top) => run('git', args, log, {}, cwd)
  const branch = await git(['symbolic-ref', '-q', '--short', 'HEAD'])
  const trailers = await git(['interpret-trailers', '--parse', message])
  if (trailers.code !== 0) return { kind: 'full', reason: 'the commit could not be read', files }
  const staged = files.filter((file) => existsSync(join(repo, file)))
  return { ...commitGateKind({ branch: branch.code === 0 ? branch.stdout.trim() : null, trailers: markdownTextLines(trailers.stdout), files: staged }), files: staged }
}

/**
 * The message of the commit being made when the gate runs in the working tree (the hook's fallback when the snapshot
 * export fails): the checkout's COMMIT_EDITMSG, but only when it is newer than HEAD's commit. An older one is the
 * message of a commit already made, left behind, and a hand-run gate must not check that.
 */
export async function workingTreeCommitMessage(repo) {
  const log = join(tmpdir(), `poutine-gate-trailers-${process.pid}.log`)
  const gitDir = await run('git', ['rev-parse', '--absolute-git-dir'], log, {}, repo)
  const head = await run('git', ['log', '-1', '--format=%ct%x1f%B'], log, {}, repo)
  if (gitDir.code !== 0 || head.code !== 0) return null
  const file = join(gitDir.stdout.trim(), 'COMMIT_EDITMSG')
  if (!existsSync(file)) return null
  const [headSecond, headMessage = ''] = head.stdout.split('\x1f')
  const writtenSecond = Math.floor(statSync(file).mtimeMs / 1000)
  return isNewCommitMessage({ writtenSecond, headSecond: Number(headSecond), fileText: readFileSync(file, 'utf8'), headMessage }) ? file : null
}

/** Plan-Item lines that are not git trailers, in the commit being made and in the branch's commits not on the base (a picked copy of a base commit is skipped), and a commit that changes a merge proof snapshot (shared/contracts/merge) without a `Snapshot-Change:` trailer */
export async function planTrailerProblems(repo = root, env = process.env, base = 'fix/review-findings') {
  const log = join(tmpdir(), `poutine-gate-trailers-${process.pid}.log`)
  const problems = []
  // Loaded here: it brings in the TypeScript compiler, which most gate runs never need.
  const { snapshotFiles, snapshotTrailerProblem } = await import('./lib/mergeProof.mjs')
  const file = await commitMessageFile(repo, env)
  if (file) {
    const parsed = await run('git', ['interpret-trailers', '--parse', file], log, {}, repo)
    if (parsed.code === 0) problems.push(planTrailerProblem('this commit', readFileSync(file, 'utf8'), parsed.stdout))
    // The hook's own snapshot commit is already made; any other commit is still staged.
    const changed = (await snapshotChangedFiles(repo)) ?? markdownTextLines((await run('git', ['diff', '--cached', '--name-only', '--no-renames'], log, {}, repo)).stdout).map((line) => line.trim()).filter(Boolean)
    const snapshotProblem = changed ? snapshotTrailerProblem(changed, '', parsed.stdout) : null
    if (snapshotProblem) problems.push(`this commit: ${snapshotProblem}`)
  }
  const branch = await run('git', ['log', '--cherry-pick', '--right-only', '--no-merges', '--format=%h%x1f%B%x1f%(trailers:only,unfold)%x1e', `${base}...HEAD`], log, {}, repo)
  if (branch.code === 0) {
    for (const entry of branch.stdout.split('\x1e')) {
      const [hash, message, trailers] = entry.replace(/^\n/, '').split('\x1f')
      if (hash && message !== undefined) problems.push(planTrailerProblem(`commit ${hash}`, message, trailers ?? ''))
    }
  }
  // Made commits are checked for the merge proof files only: older commits of the branch (C3, C8a, E16) touch other snapshots without the trailer and cannot be rewritten. The commit being made is checked for every snapshot path above.
  const snapshots = await run('git', ['log', '--cherry-pick', '--right-only', '--no-merges', '--no-renames', '--name-only', '--format=%x1e%h%x1f%s%x1f%(trailers:only,unfold)%x1f', `${base}...HEAD`, '--', ...snapshotFiles], log, {}, repo)
  const tip = await run('git', ['rev-parse', '--short', 'HEAD'], log, {}, repo)
  if (snapshots.code === 0) {
    for (const entry of snapshots.stdout.split('\x1e')) {
      const [hash = '', subject = '', trailers = '', names = ''] = entry.split('\x1f')
      if (!hash.trim()) continue
      // The hook's own snapshot commit (the tip, with the snapshot subject) carries the message in the file checked above.
      if (hash.trim() === tip.stdout.trim() && subject.startsWith(snapshotSubject)) continue
      const problem = snapshotTrailerProblem(splitLines(names).map((name) => name.trim()).filter(Boolean), '', trailers)
      if (problem) problems.push(`commit ${hash.trim()}: ${problem}`)
    }
  }
  return problems.filter(Boolean)
}

export async function workingTreeHygiene(repo, mode) {
  const result = await run('git', ['status', '--porcelain', '--untracked-files=all'], join(tmpdir(), `poutine-gate-hygiene-${process.pid}.log`), {}, repo)
  if (result.code !== 0) {
    const text = `gate: git status failed\n${result.text}`
    return { ok: mode === 'quick', text }
  }
  const report = hygieneReport(result.stdout)
  if (report.untracked.length === 0 && report.unstaged.length === 0) return { ok: true, text: '' }
  const listed = [...report.untracked, ...report.unstaged].join('\n')
  if (mode === 'quick') return { ok: true, text: `gate: warning: working tree is not clean (quick gate continues):\n${listed}` }
  return {
    ok: false,
    text: `gate: working tree is not clean:\n${listed}\nCommit the files, delete only scratch files you created, or add a deliberate .gitignore entry.`,
  }
}

function usageProblem(options) {
  if (options.gates.includes('related') && options.related.length === 0) return 'gate: --related needs at least one source file'
  if (options.gates[0] === 'quick' && options.related.length === 0) return 'gate: --quick needs the staged files'
  return ''
}

/** The gate cache directory, where the Swift pieces keep their builds and `lockf` lock files. */
async function ensureGateCacheDir() {
  const made = await run('mkdir', ['-p', '--', gateCacheDir()], gitLog('cache-dir'))
  if (made.code !== 0) throw new Error(`gate cache directory failed\n${made.text}`)
}

/** This worktree's recorded step passes (node_modules/.cache/poutine-gate/passes/); it says when reuse is off. */
function gatePassStore(logDir) {
  const store = passStore({ root, logDir, dir: join(gateCacheDir(), 'passes') })
  if (store.reason) console.log(`gate: every step runs (no pass reuse): ${store.reason}`)
  return store
}

/** The full commit gate over the hook snapshot's change set; `prefix` is a mode line to keep first. */
async function runFullCommitGate(logDir, prefix = '', slowFlag = false) {
  await ensureGateCacheDir()
  const passes = gatePassStore(logDir)
  const plan = await commitPlan(await snapshotChangedFiles(), process.env, slowFlag, { passes, failed: lastFailedTests() })
  await writeModeLines(logDir, [fullModeLine(plan), swiftModeLine(plan.swift), slowModeLine(plan.slowTests)], plan.selection, prefix)
  return (await runCommitGate(logDir, commitGatePieces(logDir, plan), { passes, failures: failureStore(gateFailuresDir()), oneAtATime: gateRunsOneAtATime() })) ? 1 : 0
}

const gateFailuresDir = () => join(gateCacheDir(), 'failures')

/** The vitest test files the last commit gate in this worktree left failing that still exist. */
function lastFailedTests() {
  return readFailedFiles(gateFailuresDir(), 'vitest').filter((file) => existsSync(join(root, file)))
}

/** Writes the gate's mode lines and its vitest count line to <logDir>/mode.txt, the console and (the count line) gate-mode.log. */
async function writeModeLines(logDir, lines, selection, prefix = '') {
  const all = [...lines, vitestCountLine(selection)]
  writeLog(join(logDir, 'mode.txt'), `${prefix}${all.join('\n')}\n`)
  console.log(`gate: ${all.join('\ngate: ')}`)
  await appendGateModeLog(all.at(-1))
}

/** the `--only tsc,test` pair that runs both at once */
function isConcurrentRun(options) {
  return !options.bail && options.gates.length === 2 && options.gates[0] === 'tsc' && options.gates[1] === 'test'
}

/** the runs that start with the fail-fast stage: the quick commit gate and the concurrent tsc+test (full commit) gate */
function runsFailFast(options) {
  return options.gates[0] === 'quick' || isConcurrentRun(options)
}

/**
 * The change the fail-fast stage checks: on the hook snapshot its files (and `related`, the hook's staged
 * list) against the snapshot's parent, else the working tree's changed and untracked files against HEAD.
 */
export async function failFastChange(related = [], repo = root) {
  const snapshot = await snapshotChangedFiles(repo)
  if (snapshot) return { files: unique([...related, ...snapshot]), base: 'HEAD^' }
  const changed = await gitLines(['diff', '--name-only', '--no-renames', 'HEAD'], repo, 'fail-fast-diff')
  const untracked = await gitLines(['ls-files', '--others', '--exclude-standard'], repo, 'fail-fast-untracked')
  return { files: unique([...related, ...changed, ...untracked]), base: 'HEAD' }
}

/** One fail-fast check that runs a command; its output goes to <logDir>/fail-fast-<id>.txt (gate-why reads fail-fast.log). */
function commandCheck(logDir, id, command, args, fix, env = {}) {
  return {
    id,
    fix,
    exec: async () => {
      const result = await run(command, args, join(logDir, `fail-fast-${id}.txt`), env)
      return { ok: result.code === 0, failures: result.code === 0 ? [] : [tailOutput(result.text, 25)] }
    },
  }
}

/** The generated-artifact checks one after another (they share build caches); every stale one is listed, and the fix is `npm run generated:fix`. */
function generatedCheck(logDir, scripts) {
  return {
    id: 'generated',
    fix: 'npm run generated:fix',
    exec: async () => {
      const results = []
      for (const [command, args] of generatedChecks) {
        const script = args.at(-1)
        const result = await run(command, args, join(logDir, `fail-fast-generated-${script.replace(/[^\w.-]/gu, '_')}.txt`))
        results.push({ script, ok: result.code === 0, tail: result.code === 0 ? '' : tailOutput(result.text, 25) })
      }
      return generatedOutcome(results)
    },
  }
}

/**
 * The guard and snapshot test files of scripts/lib/failFast.mjs in one vitest run that stops at the first
 * failing test (`--bail=1`: a stale snapshot fails in seconds, not after the slowest guard); a failing file names its fix.
 */
function guardTestsCheck(logDir) {
  const json = join(logDir, 'fail-fast-vitest.json')
  const files = failFastTests.map((entry) => entry.file)
  return {
    id: 'guard-tests',
    slow: true,
    fix: [],
    exec: async (signal) => {
      const result = await run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...files, notSlow, '--bail=1', ...vitestJsonReporters(json)], join(logDir, 'fail-fast-vitest.txt'), vitestPieceEnv(), root, false, signal)
      if (signal?.aborted) return { ok: true, stopped: true, failures: [] }
      if (result.code === 0) return { ok: true, failures: [] }
      if (!existsSync(json)) return { ok: false, failures: [`vitest ${describeExit(result)} without a result`, tailOutput(result.text)], fix: testFixLines(files) }
      const report = JSON.parse(readFileSync(json, 'utf8'))
      const failed = report.testResults.filter((file) => file.status === 'failed').map((file) => relative(root, file.name))
      return { ok: false, failures: [...vitestFailureLines(report, (path) => relative(root, path)), ...receivedDiffLines(result.text)], fix: testFixLines(failed, report, (path) => relative(root, path)) }
    },
  }
}

/**
 * The fail-fast checks (scripts/lib/failFast.mjs) for `change` (failFastChange). `trailers`, `node` and `install`: tests only.
 * The first, `node`, refuses a gate on any node but the pinned one (scripts/lib/nodePin.mjs) and names the fix.
 */
export function failFastChecks(logDir, change, { trailers = () => planTrailerProblems(), node = () => nodePinProblems(), install = () => installProblems(root), scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts } = {}) {
  const present = change.files.filter((file) => existsSync(join(root, file)))
  const typedFiles = present.filter((file) => lintable.test(file) && lintTypedRoots.test(file))
  return [
    {
      id: 'node',
      first: true,
      fix: nodePinFix('npm run gate'),
      exec: async () => {
        const problems = node()
        return { ok: problems.length === 0, failures: problems }
      },
    },
    {
      id: 'install',
      first: true,
      fix: installFix,
      exec: async () => {
        const problems = install()
        return { ok: problems.length === 0, failures: problems }
      },
    },
    {
      id: 'trailers',
      first: true,
      fix: 'fix the message file and commit again with `git commit -F <file>`',
      exec: async () => {
        const problems = await trailers()
        return { ok: problems.length === 0, failures: problems }
      },
    },
    {
      id: 'ratchets',
      first: true,
      fix: 'fix the code on the named lines: a strict ratchet never rises (docs/testing-strategy.md "Ratchet classes")',
      exec: async () => {
        const step = await ratchetStep({ files: present, base: change.base, git: (args) => run('git', args, gitLog('fail-fast-ratchets')), read: (rel) => readFileSync(join(root, rel), 'utf8') })
        return { ok: step.ok, failures: step.text ? markdownTextLines(step.text) : [], warnings: step.warnings }
      },
    },
    ...(cssFilesOf(present).length ? [{
      id: 'css-parse',
      fix: 'fix the CSS the line names (a stray brace or comma); postcss, the parser vite uses, could not read it',
      exec: async () => {
        const problems = cssParseProblems(present, (file) => readFileSync(join(root, file), 'utf8'))
        return { ok: problems.length === 0, failures: problems }
      },
    }] : []),
    generatedCheck(logDir, scripts),
    ...failFastScripts.map(({ id, script, fix }) => commandCheck(logDir, id, 'npm', ['run', '-s', script], `${fix}; recheck with \`npm run ${script}\``)),
    ...(typedFiles.length ? [commandCheck(logDir, 'lint:typechecked', process.execPath, eslintArgs(true, typedFiles), `fix the lint errors; recheck with \`npx eslint --config eslint.typechecked.strict.config.js ${typedFiles.join(' ')}\``)] : []),
    {
      id: 'playwright-list',
      fix: playwrightListFix,
      exec: async () => {
        const problems = await playwrightListProblems(playwrightConfigs(root), async (config) => {
          const result = await run('npx', ['playwright', 'test', '--config', config, '--list'], join(logDir, `fail-fast-playwright-list-${config}.txt`), playwrightListEnv(config, logDir))
          return { code: result.code, text: result.text }
        }, (text) => tailOutput(text, 12))
        return { ok: problems.length === 0, failures: problems }
      },
    },
    guardTestsCheck(logDir),
  ]
}

/**
 * Runs the fail-fast checks and prints one PASS line, or only the failing checks with their fixes (also
 * written to <logDir>/fail-fast.log for gate-why). The in-process checks marked `first` (milliseconds) run
 * before the others: when one fails nothing else starts. The others then run at once; the first failure of
 * a check not marked `slow` stops the `slow` one (the guard tests, the stage's longest check), and every
 * failure of the others is reported together. Resolves to the number of failed checks.
 */
export async function runFailFast(logDir, checks, log = console.log) {
  const started = Date.now()
  const stopSlow = new AbortController()
  const runAll = (list) => Promise.all(list.map(async (check) => {
    const begun = Date.now()
    const outcome = await check.exec(check.slow ? stopSlow.signal : undefined).catch((error) => ({ ok: false, failures: [error instanceof Error ? error.message : String(error)] }))
    if (!check.slow && !outcome.ok) stopSlow.abort()
    return { id: check.id, fix: check.fix, ...outcome, elapsedMs: Date.now() - begun }
  }))
  const outcomes = await runAll(checks.filter((check) => check.first))
  const rest = checks.filter((check) => !check.first)
  const notRun = outcomes.every((outcome) => outcome.ok) ? [] : rest.map((check) => check.id)
  if (notRun.length === 0) outcomes.push(...await runAll(rest))
  const report = failFastReport(outcomes, Date.now() - started, [...notRun, ...outcomes.filter((outcome) => outcome.stopped).map((outcome) => outcome.id)])
  writeLog(join(logDir, 'fail-fast.log'), `${report.lines.join('\n')}\n`)
  for (const line of report.lines) log(line)
  return outcomes.filter((outcome) => !outcome.ok).length
}

async function execute(options) {
  const problem = usageProblem(options)
  if (problem) {
    console.error(problem)
    return 64
  }
  // every child's node, npm and npx is the gate's own node (the pinned one: the fail-fast `node` check)
  process.env.PATH = `${dirname(process.execPath)}:${process.env.PATH ?? ''}`
  // the hook's full gate refined by the commit itself (scripts/lib/commitGateMode.mjs): quick or full
  const hookMode = isConcurrentRun(options) && !options.slow && !options.failFastOnly ? await hookCommitMode() : null
  if (hookMode) console.log(`gate: commit hook: ${hookMode.kind} (${hookMode.reason})`)
  if (hookMode?.kind === 'quick') Object.assign(options, { gates: ['quick'], related: hookMode.files })
  const hygiene = await workingTreeHygiene(root, options.gates[0] === 'quick' || options.failFastOnly ? 'quick' : 'full')
  if (hygiene.text) console.error(hygiene.text)
  if (!hygiene.ok) return 1
  const logRoot = gateLogRoot()
  pruneGateLogs(logRoot, basename(root))
  const logDir = join(logRoot, gateLogDirName(basename(root)))
  mkdirSync(logDir, { recursive: true })
  console.log(`gate: logs in ${logDir}`)
  // a commit gate's cheap checks run first, before it waits for a slot; a failure stops the gate here
  if (runsFailFast(options)) {
    await ensureGateCacheDir()
    if (await runFailFast(logDir, failFastChecks(logDir, await failFastChange(options.related)))) return 1
  }
  if (options.failFastOnly) return 0
  // every gate run (a commit gate, `--only ...`, a single step) waits for one of the commit-gate slots
  const slot = await acquireGateSlot()
  process.once('exit', slot.release)
  const concurrent = isConcurrentRun(options)
  if (options.gates[0] === 'quick') {
    let decision = quickDecision(options.related)
    let selection = null
    let pathTests = []
    const slowTests = slowTestsRequested({ flag: options.slow })
    await ensureGateCacheDir()
    const passes = decision.mode === 'full' ? null : gatePassStore(logDir)
    const labels = decision.mode === 'full' ? { tests: [], widened: false, note: '' } : await gitLabelTests(labelGit, snapshotSubject)
    if (labels.widened) decision = { mode: 'full', reason: labels.note }
    if (decision.mode !== 'full') {
      // The hook passes the staged files without deletions; the snapshot adds a moved file's old path.
      pathTests = unique([...(await pathMatchedTests(unique([...options.related, ...((await snapshotChangedFiles()) ?? [])]))), ...labels.tests]).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
      try {
        const present = options.related.filter((file) => existsSync(join(root, file)))
        const failed = lastFailedTests()
        const found = await relatedSelection(present, (related) => [...quickExtraTests(options.related, related), ...pathTests, ...failed])
        selection = withTestFileReuse(found, passes, slowTests.slow ? notBench : notSlow, failed)
        if (!slowTests.slow) selection = withoutSlowVitestFiles(selection)
      } catch (error) {
        decision = { mode: 'full', reason: `could not count related tests (${error instanceof Error ? error.message : 'error'})` }
      }
    }
    if (decision.mode === 'full') {
      console.log(`gate: --quick: ${decision.reason}; running the full commit gate`)
      return runFullCommitGate(logDir, `${quickModeLine(decision, null)}\n`, options.slow)
    }
    const count = selection.related
    const swift = await swiftSelectionFor(options.related)
    // The hook's gate-mode.log records the requested mode; this records what ran.
    await writeModeLines(logDir, [`${quickModeLine(decision, count)}, ${pathTests.length} named by path${labels.note ? `, ${labels.note}` : ''}`, swiftModeLine(swift), slowModeLine(slowTests)], selection)
    return (await runCommitGate(logDir, quickGatePieces(logDir, options.related, count, { pathTests, swift, mainRoot: await mainCheckout(), slow: slowTests.slow, selection }), { passes, failures: failureStore(gateFailuresDir()), oneAtATime: gateRunsOneAtATime() })) ? 1 : 0
  }
  if (concurrent) return runFullCommitGate(logDir, '', options.slow)
  const table = steps(logDir, options.related)
  let failed = 0
  for (const gate of options.gates) {
    const step = table[gate]
    const started = Date.now()
    console.log(`started ${gate}`)
    const env = gate === 'electron' ? { POUTINE_WINDOW_DISPLAY: process.env.POUTINE_WINDOW_DISPLAY ?? 'secondary' } : {}
    const result = await run(step.command, step.args, join(logDir, `${gate}.log`), env, root, false, undefined, { stallMs: stepStallMs(gate) })
    const summary = result.stalled ? stalledSummary(result) : step.summarize(result)
    const ok = result.code === 0
    if (!ok) failed += 1
    console.log(`${ok ? 'PASS' : 'FAIL'} ${gate.padEnd(8)} ${summary.counts ?? `exit ${result.code}`} (${duration(Date.now() - started)})`)
    if (!ok) {
      const failures = summary.failures?.length ? summary.failures : [tailOutput(result.text)]
      console.log(failures.join('\n'))
      console.log(`  full log: ${join(logDir, `${gate}.log`)}`)
      if (options.bail) break
    }
  }
  return failed ? 1 : 0
}

if (isDirectRun()) {
  const argv = process.argv.slice(2)
  if (argv[0] === '--serial-checks') {
    if (argv.length < 2) {
      console.error('gate: --serial-checks needs at least one npm script')
      process.exit(64)
    }
    await runSerialChecks(argv.slice(1))
  }
  const options = parseArgs(argv)
  if (options.staged) {
    const problem = usageProblem(options)
    if (problem) {
      console.error(problem)
      process.exit(64)
    }
    const code = await withStagedSnapshot(async (dir) => {
      const childArgs = argv.filter((arg) => arg !== '--staged')
      const result = await run(process.execPath, [join(dir, 'scripts/gate.mjs'), ...childArgs], join(tmpdir(), `poutine-gate-staged-child-${process.pid}.log`), stagedChildEnv(), dir, true)
      return result.code ?? 1
    })
    process.exit(afterStagedGate(code))
  }
  process.exit(afterGate(await execute(options)))
}
