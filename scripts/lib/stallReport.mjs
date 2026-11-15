import { splitLines } from './splitLines.mjs'
// What a stalled or crashed vitest run left in its gate log dir, as a few lines for
// scripts/dev/gate-why.mjs: per progress stream (`<step>-progress.jsonl`, written by
// scripts/lib/vitestProgressReporter.mjs), each test thread that died with the files running at
// that moment, and for a stall (its `<step>-stall/` folder, scripts/lib/vitestWatch.mjs
// requestStallDiagnostics) the stuck files, every thread's open handles and its own JS frames
// from the Node report, and the top of each native `sample`. A step that only wrote nothing
// (sampleStalledGroup's `<step>-stall/`, no progress stream) gets its samples' lines.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { msSinceProgress, progressState, readProgressEvents, stallLine } from './vitestWatch.mjs'

const framesShown = 4
const heapsShown = 3

/** `timer×2, process×1 (pid 123)`: the active, referenced libuv handles that keep a thread alive. */
export function activeHandles(libuv = []) {
  const counts = new Map()
  const pids = []
  for (const handle of libuv) {
    if (handle.type === 'loop' || !handle.is_active || !handle.is_referenced) continue
    counts.set(handle.type, (counts.get(handle.type) ?? 0) + 1)
    if (handle.type === 'process' && handle.pid) pids.push(handle.pid)
  }
  const text = [...counts].map(([type, count]) => `${type}×${count}`).join(', ')
  return pids.length ? `${text} (child pid ${pids.join(', ')})` : text
}

/** One line per thread of a Node diagnostic report (`process.report`), with its own frames under it. */
export function nodeReportLines(report) {
  const lines = []
  const thread = (label, part) => {
    const frames = (part.javascriptStack?.stack ?? []).map((frame) => String(frame).trim()).filter(Boolean)
    const own = frames.filter((frame) => !/node_modules|node:internal|\(node:/u.test(frame))
    lines.push(`  ${label}: ${part.javascriptStack?.message ?? 'no JS stack'}; open handles: ${activeHandles(part.libuv) || 'none'}`)
    for (const frame of (own.length ? own : frames).slice(0, framesShown)) lines.push(`      ${frame}`)
  }
  thread(`main thread (pid ${report.header?.processId ?? '?'})`, report)
  for (const [index, worker] of (report.workers ?? []).entries()) thread(`test thread ${worker.header?.threadId ?? index + 1}`, worker)
  return lines
}

/** The first lines of a macOS `sample` file's "Sort by top of stack" section: where its time went. */
export function sampleTopLines(text, count = 3) {
  const lines = splitLines(text)
  const at = lines.findIndex((line) => line.startsWith('Sort by top of stack'))
  if (at < 0) return []
  return lines.slice(at + 1).map((line) => line.trim()).filter(Boolean).slice(0, count)
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // best-effort: a stall report that cannot be read is absent
    return null
  }
}

/** The stall folder's Node reports and samples, as lines. */
function stallFolderLines(dir) {
  const lines = []
  for (const name of readdirSync(dir).sort()) {
    if (/^node-report-.*\.json$/u.test(name)) {
      const report = readJson(join(dir, name))
      lines.push(...(report ? nodeReportLines(report) : [`  ${name}: unreadable`]))
    } else if (/^sample-\d+\.txt$/u.test(name)) {
      const top = sampleTopLines(readFileSync(join(dir, name), 'utf8'))
      lines.push(`  ${name.slice(0, -4)} top of stack: ${top.join(' | ') || 'none (the sample ended early)'}`)
    }
  }
  return lines
}

/** The files with the largest test-thread heap after them (`end` events' `heap`, MB). */
function largestHeaps(events) {
  const ends = events.filter((event) => event.event === 'end' && typeof event.heap === 'number').sort((a, b) => b.heap - a.heap)
  return ends.slice(0, heapsShown).map((end) => `${end.file} ${end.heap} MB`)
}

/** Every stall and dead test thread in `logDir`, as lines (none when the runs were clean). */
export function stallReportLines(logDir) {
  const out = []
  const names = readdirSync(logDir).sort()
  const streams = names.filter((name) => name.endsWith('-progress.jsonl'))
  for (const name of streams) {
    const step = name.slice(0, -'-progress.jsonl'.length)
    const events = readProgressEvents(join(logDir, name))
    const state = progressState(events)
    const stallDir = join(logDir, `${step}-stall`)
    const stalled = existsSync(stallDir)
    for (const death of state.workerErrors) {
      const running = progressState(events.filter((event) => event.at <= death.at)).unfinished
      out.push(`${step}: a test thread died: ${death.code ? `${death.code} ` : ''}${death.message}; running then: ${running.join(', ') || 'no file'}`)
    }
    if (stalled) {
      const requested = Date.parse(readFileSync(join(stallDir, 'requested.txt'), 'utf8').trim())
      const startedAt = events[0]?.at ?? requested
      out.push(`${step}: ${stallLine(events, msSinceProgress(events, startedAt, requested), requested)} (folder ${step}-stall/)`)
      out.push(...stallFolderLines(stallDir))
    }
    const heaps = largestHeaps(events)
    if ((stalled || state.workerErrors.length) && heaps.length) out.push(`${step}: largest test-thread heaps after a file: ${heaps.join(', ')}`)
  }
  const progressSteps = new Set(streams.map((name) => name.slice(0, -'-progress.jsonl'.length)))
  for (const name of names.filter((each) => each.endsWith('-stall') && !progressSteps.has(each.slice(0, -'-stall'.length)))) {
    out.push(`${name.slice(0, -'-stall'.length)}: stalled without output (folder ${name}/)`)
    out.push(...stallFolderLines(join(logDir, name)))
  }
  return out
}

/** Whether a gate log dir holds a stall or a dead test thread: its pruning keeps it longer. */
export function holdsStallEvidence(logDir) {
  let names
  try {
    names = readdirSync(logDir)
  } catch {
    // best-effort: a log dir that cannot be listed holds no stall evidence
    return false
  }
  if (names.some((name) => name.endsWith('-stall'))) return true
  return names.filter((name) => name.endsWith('-progress.jsonl')).some((name) => {
    try {
      return readFileSync(join(logDir, name), 'utf8').includes('"event":"worker-error"')
    } catch {
      // best-effort: a log that cannot be read holds no worker error
      return false
    }
  })
}
