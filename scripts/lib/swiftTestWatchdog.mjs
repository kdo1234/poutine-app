// The per-test watchdog of scripts/run-swift-tests.mjs. When a `swift test` step writes nothing for
// its stall limit (one test hung: m43, PoutineMobileCore at 0% CPU for 20 minutes), it names the
// tests still running, samples the stacks of the processes running them, and stops that package
// only, so the next package still runs and the report names the hang. The gate's own step stall
// (scripts/gate.mjs stepStallMinutes, swift: 20) stays the outer bound.
import { spawn, spawnSync } from 'node:child_process'
import { swiftInspectBin } from './systemBins.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileAtomicSync } from '../../electron/atomicWrite.ts'
import { commandsByPid, commandsForPids, listDescendantsWithGroups } from './processListing.mjs'
import { groupAlive, killProcessGroup } from './runWithTimeout.mjs'
import { sampleProcess } from './vitestWatch.mjs'

/** Minutes a `swift test` step may write nothing; `POUTINE_SWIFT_TEST_STALL_MIN` overrides. */
export const swiftTestStallMinutes = 10

export function swiftTestStallMs(env = process.env) {
  const override = Number(env.POUTINE_SWIFT_TEST_STALL_MIN)
  return (Number.isFinite(override) && override > 0 ? override : swiftTestStallMinutes) * 60_000
}

const groupLeader = fileURLToPath(new URL('./groupLeader.mjs', import.meta.url))
const ansi = /\u001b\[[0-9;]*m/gu
const xctestStart = /Test Case '-\[([\w.]+) (\w+)\]' started\./u
const xctestEnd = /Test Case '-\[([\w.]+) (\w+)\]' (?:passed|failed|skipped)/u
const swiftTestingStart = /\bTest (\w+\([^)]*\)) started\./u
const swiftTestingEnd = /\bTest (\w+\([^)]*\))(?: with \d+ test cases?)? (?:passed|failed|skipped)/u

/** The tests swift test's output started and did not finish, XCTest (`Class.test`) and swift-testing (`name(args:)`). */
export function runningSwiftTests(text) {
  const running = new Set()
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.replace(ansi, '')
    let match
    if ((match = xctestStart.exec(line))) running.add(`${match[1].split('.').at(-1)}.${match[2]}`)
    else if ((match = xctestEnd.exec(line))) running.delete(`${match[1].split('.').at(-1)}.${match[2]}`)
    else if ((match = swiftTestingStart.exec(line))) running.add(match[1])
    else if ((match = swiftTestingEnd.exec(line))) running.delete(match[1])
  }
  return [...running]
}

/** The test each `--parallel` worker runs: `xctest -XCTest <Module.Class/test> <bundle>`. */
export function xctestWorkerTests(commands) {
  const workers = []
  for (const [pid, command] of commands) {
    const match = /\bxctest\b.*?\s-XCTest\s+(\S+)/u.exec(command) ?? /\b[\w.-]*test-runner(?:\.exe)?\b["']?\s+(\S+)/iu.exec(command)
    if (match) workers.push({ pid, test: match[1] })
  }
  return workers
}

/** The processes that run tests: xctest and swift-testing's helper. */
function isTestRunner(command) {
  return /\b(?:xctest|swiftpm-testing-helper|test-runner)(?:\.exe)?\b/u.test(command) || /\.xctest\b/u.test(command)
}

/**
 * Watches a step's output: `observe` each chunk; once nothing came for `stallMs`, `onStall` runs
 * once with how long it was silent. `stop` when the step ends.
 */
export function watchSwiftStep({ stallMs, pollMs = 5_000, now = Date.now, onStall, every = setInterval, cancel = clearInterval }) {
  let lastOutputAt = now()
  let fired = false
  const timer = every(() => {
    const silentMs = now() - lastOutputAt
    if (fired || silentMs < stallMs) return
    fired = true
    onStall({ silentMs })
  }, pollMs)
  return {
    observe() { lastOutputAt = now() },
    stop() { cancel(timer) },
  }
}

/** Most characters of a concurrency dump the watchdog prints; the whole dump goes to a file. */
export const concurrencyDumpCap = 3000

/** `swift-inspect dump-concurrency <pid>` of a stalled process; null when the tool is missing or fails. */
export function inspectConcurrency(pid) {
  const result = spawnSync(swiftInspectBin, ['dump-concurrency', String(pid)], { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 })
  if (result.error || result.status !== 0 || !result.stdout) return null
  return result.stdout
}

/** The lines of a dump naming a waiting task or its frames, cut to `cap` characters. */
export function waitingTaskFrames(dump, cap = concurrencyDumpCap) {
  const lines = dump.split(/\r?\n/u).filter((line) => /\b(?:wait|suspend|block|sleep|resume|continuation|task)/iu.test(line))
  const text = (lines.length ? lines : dump.split(/\r?\n/u)).join('\n')
  return text.length > cap ? `${text.slice(0, cap)}\n... cut at ${cap} characters` : text
}

/**
 * Names the tests a stalled step still runs, samples every test-runner process under its process group
 * `pgid` (all of them when none is a runner) into a folder, then kills each process group below it and that exact group. Returns
 * the running tests and the sample files.
 */
export async function stopStalledSwiftStep({
  pgid, label, text, silentMs,
  dir = mkdtempSync(join(tmpdir(), `poutine-swift-stall-${label.replace(/[^\w.-]+/gu, '_')}-`)),
  listTree = listDescendantsWithGroups, listCommands = (pids) => commandsByPid(commandsForPids(pids)),
  sample = sampleProcess, inspect = inspectConcurrency, kill = killProcessGroup, log = console.error,
}) {
  const { pids, groups } = listTree(pgid)
  const commands = listCommands(pids)
  const workers = xctestWorkerTests(commands)
  const running = [...new Set([...runningSwiftTests(text), ...workers.map((worker) => worker.test)])]
  const minutes = Math.round(silentMs / 60_000)
  log(`run-swift-tests: ${label} wrote nothing for ${minutes} min; still running: ${running.length ? running.join(', ') : 'no test named in its output'} (this list may include tests that already finished: swift-testing block-buffers its output, so result lines can be unflushed; the waiting tasks below are the real waiters)`)
  const runners = pids.filter((pid) => isTestRunner(commands.get(pid) ?? ''))
  const sampled = runners.length ? runners : pids
  const samples = sampled.map((pid) => join(dir, `sample-${pid}.txt`))
  await Promise.all(sampled.map((pid, index) => sample(pid, samples[index])))
  const dumps = []
  for (const pid of runners) {
    const dump = inspect(pid)
    if (dump === null) continue
    const file = join(dir, `concurrency-${pid}.txt`)
    writeFileAtomicSync(file, dump, { mode: 0o644, fsync: false })
    dumps.push(file)
    log(`run-swift-tests: waiting tasks of process ${pid} (swift-inspect dump-concurrency, full dump in ${file}):\n${waitingTaskFrames(dump)}`)
  }
  if (!dumps.length) log('run-swift-tests: no swift-inspect dump-concurrency output (tool missing or it failed); the stack samples are the only evidence')
  log(`run-swift-tests: stack samples of ${samples.length} process(es) in ${dir}; stopping ${label} (process groups ${[...groups, pgid].join(', ')})`)
  // swift test starts its xctest workers in groups of their own, so each exact group goes, then the step's.
  for (const group of [...groups.filter((group) => group !== pgid), pgid]) kill(group)
  return { running, samples, dumps }
}

/**
 * Runs one step with its output streaming to this process and also kept (the quiet retry reads the
 * failed test names from it). When it writes nothing for the stall limit, stopStalledSwiftStep
 * names and stops it, and the result is status 1 with `stopped` listing the hung tests.
 * The step runs in its own process group under scripts/lib/groupLeader.mjs (as runWithTimeout does): the
 * stall stop kills exactly that group, and the group dies with this process if it is killed.
 */
export function runWatchedStep(command, args, env, label = 'swift test', { stallMs = swiftTestStallMs(), pollMs = Math.min(5_000, stallMs), stop = {} } = {}) {
  return new Promise((resolveStep) => {
    let text = ''
    let stopped = null
    let stopping = Promise.resolve()
    const child = spawn(process.execPath, [groupLeader, command, ...args], { cwd: process.cwd(), env, stdio: ['pipe', 'pipe', 'pipe'], detached: true, shell: false })
    child.stdin.on('error', () => {})
    const watch = watchSwiftStep({
      stallMs,
      pollMs,
      onStall: ({ silentMs }) => {
        stopping = stopStalledSwiftStep({ pgid: child.pid, label, text, silentMs, ...stop }).then(({ running }) => {
          stopped = running.length ? running.join(', ') : 'no test named'
        })
      },
    })
    const onData = (sink) => (chunk) => { watch.observe(); sink.write(chunk); text += chunk }
    child.stdout.on('data', onData(process.stdout))
    child.stderr.on('data', onData(process.stderr))
    child.on('error', (error) => { watch.stop(); console.error(error.message); resolveStep({ status: 1, error, text }) })
    child.on('close', (status) => {
      watch.stop()
      stopping.then(() => {
        killProcessGroup(child.pid)
        child.stdin.destroy()
        resolveStep({ status: stopped === null ? status : 1, error: null, text, stopped, pgid: child.pid })
      }).catch((error) => {
        killProcessGroup(child.pid)
        child.stdin.destroy()
        resolveStep({ status: 1, error, text, stopped, pgid: child.pid })
      })
    })
  })
}
