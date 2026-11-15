import { splitLines } from './splitLines.mjs'
// What the commit gate knows about a vitest run before (or without) its JSON report: the per-file
// result stream that scripts/lib/vitestProgressReporter.mjs appends as each file finishes, the
// no-progress watchdog's verdict, and the report after a crash or stall (scripts/gate.mjs
// runWatchedPiece reruns the files with no result once). Pure, but for requestStallDiagnostics:
// the gate passes events and clocks.
import { execFile } from 'node:child_process'
import { sampleBin } from './systemBins.mjs'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../../electron/atomicWrite.ts'
import { listDirectChildCommands, processGroupPids } from './processListing.mjs'
import { hostPlatform } from '../../electron/platform/host.ts'
import { sleep } from './scriptBasics.mjs'

export const progressReporter = './scripts/lib/vitestProgressReporter.mjs'
/** No file finished for this long: the gate stops the run (POUTINE_GATE_STALL_MS overrides it). */
export const defaultStallMs = 5 * 60_000

export function stallLimitMs(env = process.env) {
  const value = Number(env.POUTINE_GATE_STALL_MS)
  return Number.isFinite(value) && value > 0 ? value : defaultStallMs
}

/** The progress file's events; a missing file or a torn last line reads as no events. */
export function readProgressEvents(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    // best-effort: a progress log that cannot be read has no events
    return []
  }
  const events = []
  for (const line of splitLines(text)) {
    if (!line.trim()) continue
    try {
      events.push(JSON.parse(line))
    } catch {
      // best-effort: a line cut off by a crash
    }
  }
  return events
}

/**
 * Per-file state of a run: `ended` (file -> its end event), `unfinished` (started, no result),
 * `importing` (a worker took it and it has not finished importing: queued, not collected),
 * `unstarted` (planned, never started), `failedFiles`, `workerErrors` (a test thread's error
 * event: why vitest's "Worker exited unexpectedly" happened), and the test counts so far.
 */
export function progressState(events) {
  const planned = new Set()
  const queued = new Map()
  const collected = new Set()
  const started = new Map()
  const ended = new Map()
  const workerErrors = []
  for (const event of events) {
    if (event.event === 'plan') for (const file of event.files ?? []) planned.add(file)
    else if (event.event === 'queued') queued.set(event.file, event.at)
    else if (event.event === 'collected') collected.add(event.file)
    else if (event.event === 'start') started.set(event.file, event.at)
    else if (event.event === 'end') ended.set(event.file, event)
    else if (event.event === 'worker-error') workerErrors.push(event)
  }
  const counts = { passed: 0, failed: 0, skipped: 0 }
  for (const end of ended.values()) {
    counts.passed += end.passed ?? 0
    counts.failed += end.failed ?? 0
    counts.skipped += end.skipped ?? 0
  }
  return {
    ended,
    unfinished: [...started.keys()].filter((file) => !ended.has(file)),
    importing: [...queued.keys()].filter((file) => !collected.has(file) && !started.has(file) && !ended.has(file)),
    queuedAt: queued,
    unstarted: [...planned].filter((file) => !started.has(file) && !ended.has(file)),
    failedFiles: [...ended.values()].filter((end) => end.state === 'failed' || (end.failed ?? 0) > 0).map((end) => end.file),
    startedAt: started,
    workerErrors,
    counts,
  }
}

/** Milliseconds since the run last made progress (a file finished), or since it started. */
export function msSinceProgress(events, runStartedAt, now) {
  const ends = events.filter((event) => event.event === 'end').map((event) => event.at)
  return now - Math.max(runStartedAt, ...ends)
}

/**
 * The watchdog's report: how long nothing finished, each file still running, and each file still
 * importing (a worker took it, its imports or collection never finished), with their times.
 */
export function stallLine(events, stallMs, now) {
  const state = progressState(events)
  const since = (at) => `${Math.round((now - at) / 1000)} s`
  const running = state.unfinished.map((file) => `${file} (${since(state.startedAt.get(file))})`)
  const importing = state.importing.map((file) => `${file} (${since(state.queuedAt.get(file))})`)
  const line = `stalled: no file finished for ${Math.round(stallMs / 60_000 * 10) / 10} min; still running: ${running.join(', ') || 'none started'}`
  return importing.length ? `${line}; still importing: ${importing.join(', ')}` : line
}


/** `sample <pid> <seconds>` into `file` (macOS); resolves when it ends, whatever it returned. */
export function sampleProcess(pid, file, seconds = 3) {
  if (hostPlatform() !== 'darwin') return Promise.resolve()
  return new Promise((resolveSample) => {
    execFile(sampleBin, [String(pid), String(seconds), '-file', file], { timeout: (seconds + 20) * 1000 }, () => resolveSample())
  })
}

/** A run's stall folder beside its progress file: `<log>/vitest-progress.jsonl` -> `<log>/vitest-stall`. */
export function stallDiagnosticsDir(progressPath) {
  return progressPath.replace(/(?:-progress)?\.jsonl$/u, '-stall')
}

/**
 * Before the gate stops a stalled vitest run: creates its stall folder, which asks the run's
 * progress reporter (in vitest's main process) for a Node diagnostic report with every thread's
 * JS stack, and takes a native `sample` of vitest's main process and of each vitest child (forks
 * workers) there. Waits up to `waitMs` for the report; returns the folder's files. A main thread
 * that cannot answer still gets its sample.
 */
export async function requestStallDiagnostics(progressPath, { waitMs = 15_000, pollMs = 250 } = {}) {
  const dir = stallDiagnosticsDir(progressPath)
  writeFileAtomicSync(join(dir, 'requested.txt'), `${new Date().toISOString()}\n`, { mode: 0o644, fsync: false })
  const pid = readProgressEvents(progressPath).find((event) => event.event === 'plan')?.pid
  const children = pid ? splitLines(listDirectChildCommands(pid)).filter((line) => line.includes('vitest')).map((line) => Number(line.trim().split(/\s+/u)[0])) : []
  const samples = Promise.all([pid, ...children].filter(Boolean).map((each) => sampleProcess(each, join(dir, `sample-${each}.txt`))))
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline && !readProgressEvents(progressPath).some((event) => event.event === 'diagnosed')) await sleep(pollMs)
  await samples
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

/**
 * Before the gate stops a step that wrote nothing for its stall limit: a native `sample` of every
 * process in the step's group (`pgid`) into `dir`. Returns the folder's files.
 */
export async function sampleStalledGroup(pgid, dir) {
  writeFileAtomicSync(join(dir, 'requested.txt'), `${new Date().toISOString()}\n`, { mode: 0o644, fsync: false })
  await Promise.all(processGroupPids(pgid).map((each) => sampleProcess(each, join(dir, `sample-${each}.txt`))))
  return readdirSync(dir).sort()
}

/** `exited with code 1`, or `was killed by` and the signal's name. */
export function describeExit({ code, signal }) {
  return signal ? `was killed by ${signal}` : `exited with code ${code}`
}

/** The files a crash or stall left with no result: started and never finished, then never started. */
export function filesWithoutResult(state) {
  return [...state.unfinished, ...state.unstarted]
}

/** One line per dead test thread: vitest itself only says "Worker exited unexpectedly". */
function workerErrorLines(errors = []) {
  return errors.map((death) => `  a test thread died: ${death.code ? `${death.code} ` : ''}${death.message}`)
}

const countLine = (counts) => `${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`

/**
 * The gate's report for a run that crashed or stalled: `first` and `rerun` are progressState
 * results (rerun null when nothing was rerun), `reason` the first run's stall line or exit,
 * `rerunReason` the rerun's (null when it ended cleanly). Never OK: a run that stalled or
 * crashed fails the gate even when the rerun gave every remaining file a passing result; the
 * failures say whether the rerun recovered.
 */
export function watchedReport({ first, reason, rerun = null, rerunFiles = [], rerunReason = null }) {
  const counts = { ...first.counts }
  const failed = new Set(first.failedFiles)
  if (rerun) {
    for (const key of Object.keys(counts)) counts[key] += rerun.counts[key]
    for (const file of rerun.failedFiles) failed.add(file)
  }
  const causes = rerun ? filesWithoutResult(rerun) : filesWithoutResult(first)
  const failures = [`  vitest ${reason}`, ...workerErrorLines(first.workerErrors), ...workerErrorLines(rerun?.workerErrors)]
  if (rerunFiles.length) {
    failures.push(`  reran the ${rerunFiles.length} file(s) without a result once: ${rerunReason ? `the rerun ${rerunReason}` : 'the rerun finished'}`)
  }
  for (const file of failed) failures.push(`  ✘ ${file}`)
  for (const file of causes) failures.push(`  ✘ ${file} (no result${rerun ? ' after the rerun' : ''}: it stalled or crashed the run)`)
  const recovered = Boolean(rerun) && rerunReason === null && causes.length === 0 && failed.size === 0
  if (recovered) failures.push('  the rerun passed, but a run that stalled or crashed fails the gate: find why the file hung or killed the run (a flaky hang is a bug, not a retry)')
  return { ok: false, counts: countLine(counts), failures }
}
