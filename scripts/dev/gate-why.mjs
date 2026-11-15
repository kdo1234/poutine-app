#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// scripts/dev/gate-why.mjs [worktree-path-or-name|m<batch>] [log-dir] - with m<batch> (m129), the failing lines of the batch's
// swift, e2e and mobile step logs in the run folder merge tmp dir. Otherwise why the latest gate run of a worktree failed.
// Prints, in one capped read (~5 KB), the mode line and then per gate log only the lines that name the failure.
// The log dir is where scripts/gate.mjs writes it: <home>/.cache/poutine/gate-logs/<worktree name>-<ISO time>/
// (newest wins). Use it instead of reading gate logs by hand. A vitest log names each unhandled error first (its file and test).
// A stall or a dead test thread comes first (scripts/lib/stallReport.mjs): the stuck files, each thread's open handles
// and own frames, the native samples' top frames, and the files running when a thread died.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gateLogRoot } from '../lib/gateLogRoot.mjs'
import { runDirBeside } from './runDir.mjs'
import { clipText } from '../lib/clipText.mjs'
import { unhandledErrorLines, unhandledVitestErrors } from '../lib/gate-summaries.mjs'
import { testFixLines, timedOutLine, timedOutTests } from '../lib/failFast.mjs'
import { flakeSectionOfLogDir } from '../lib/keptFailures.mjs'
import { stallReportLines } from '../lib/stallReport.mjs'

const MAX_BYTES = 5000
const STALL_BYTES = 2500
const unique = (lines) => [...new Set(lines)]

/** Per log name, the failure lines worth showing. */
const FILTERS = [
  // the commit gate's fail-fast stage writes only its report here: each failing check with its fix
  [/^fail-fast$/, (lines) => (lines.some((l) => l.startsWith('FAIL ')) ? lines.filter(Boolean).slice(0, 60) : [])],
  [/^vitest/, (lines) => unique([...unhandledErrorLines(unhandledVitestErrors(lines.join('\n'))), ...lines.filter((l) => /^ *FAIL .*>|AssertionError|^\+ {3}|^- Expected|^\+ Received|Error: |Test timed out|Tests +\d+ failed|Running tests with seed/.test(l) && !l.startsWith('·'))]).slice(0, 40)],
  [/^tsc$/, (lines) => lines.filter((l) => /error TS/.test(l)).slice(0, 20)],
  [/^swift/, swiftFailureLines],
  // the batch chain's e2e and mobile logs (Playwright): each failed test's line, then its error
  [/^(e2e|mobile)/, (lines) => unique(lines.filter((l) => /^ *(✘|\d+\) )|^ *\d+ failed|Error: |expect\(|FAILED/.test(l))).slice(0, 25)],
  [/^sim/, (lines) => unique(lines.filter((l) => /error:|BUILD FAILED|missing|failed/.test(l))).slice(0, 15)],
]
const GENERIC = (lines) => unique(lines.filter((l) => /error|fail|out of date|rose|re-implements|finding|missing|stale|not listed|above baseline|✖/i.test(l) && !/^>|up to date|^note:/.test(l))).slice(0, 20)

/**
 * The real failures of a Swift step log: Swift Testing issue and failure lines ("recorded an issue", "failed after ... issue"), XCTest "failed"
 * assertions and cases, build "error:" lines, crashes. Never Swift Testing "started" or "passed" lines,
 * whose test names may contain words like "failed" or "error". The first line names the failing tests.
 */
export function swiftFailureLines(lines) {
  const real = unique(lines.filter((l) => {
    if (/ started\.?$| passed after /.test(l) || /XCTExpectFailure|Expected failure/.test(l)) return false
    return /error:|Test Case .* failed|XCTAssert|Fatal error|crashed|signal code| recorded an issue at | failed after .* issue/.test(l)
  }))
  const names = unique(real.flatMap((l) => {
    const swiftTesting = /\bTest (?!run with)(.+?) (?:recorded an issue at|failed after .* issue)/.exec(l)
    if (swiftTesting) return [swiftTesting[1]]
    const xctest = /Test Case '(-\[[^\]]+\])' failed|error: (-\[[^\]]+\]) :/.exec(l)
    return xctest ? [xctest[1] ?? xctest[2]] : []
  }))
  const head = names.length ? [`failing tests: ${names.join(', ')}`] : []
  return head.concat(real).slice(0, 20)
}

/** Lint failures: grep -B1 of an "  12:3  error" line, i.e. the file-name line above it and the error line. */
function lintLines(lines) {
  const out = []
  lines.forEach((l, i) => {
    if (!/^ +\d+:\d+ +error/.test(l)) return
    if (i > 0 && !out.includes(lines[i - 1]) && !/^ +\d+:\d+ +error/.test(lines[i - 1])) out.push(lines[i - 1])
    out.push(l)
  })
  return out.slice(0, 30)
}

/** The newest log dir for a worktree name under the private gate log root, or null. */
export function latestLogDir(name, base = gateLogRoot()) {
  if (!existsSync(base)) return null
  const dirs = readdirSync(base).filter((d) => d.startsWith(`${name}-`)).map((d) => join(base, d))
  dirs.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return dirs[0] ?? null
}

/** The abnormal lines of the esbuild exit log the gate's vitest runs write (scripts/lib/esbuildExitLog.mjs); a clean code=0 exit is not shown. */
export function esbuildExitLines(dir) {
  const file = join(dir, 'esbuild-exits.txt')
  if (!existsSync(file)) return []
  return splitLines(readFileSync(file, 'utf8')).filter((l) => / signal=(?!none)| code=(?!0 )/.test(l)).map((l) => l.slice(0, 260)).slice(0, 10)
}

/** A report's absolute test path as a repo path: the gate runs in a gate-wt snapshot or the worktree itself. */
const repoRel = (path) => {
  const rel = path.replace(/^.*\/gate-wt\/[^/]+\//u, '').replace(`${process.cwd()}/`, '')
  return rel.startsWith('/') ? rel.replace(/^.*?\/(?=(?:src|electron|scripts|tests|shared)\/)/u, '') : rel
}

function readReport(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // best-effort: a gate report that cannot be read is absent
    return null
  }
}

/**
 * The tests that ran past their timeout in the log dir's vitest JSON reports, and the fail-fast log's lines
 * with a timed-out guard test's fix in place of its file's generic fix (TEST-WAITS: a guard test that timed
 * out under load read as "a strict principle ratchet rose").
 */
export function timedOutReport(dir, failFastLines = []) {
  const reports = readdirSync(dir).filter((name) => /vitest.*\.json$/u.test(name)).map((name) => [name, readReport(join(dir, name))])
  const timeouts = reports.flatMap(([, report]) => timedOutTests(report, repoRel))
  const failFast = reports.find(([name]) => name === 'fail-fast-vitest.json')?.[1] ?? null
  const timedOutFiles = new Set(timedOutTests(failFast, repoRel).map((test) => test.file))
  const lines = failFastLines.flatMap((line) => {
    const file = /^ {2}fix: ([^:]+\.test\.[cm]?[jt]sx?): /u.exec(line)?.[1]
    return file && timedOutFiles.has(file) ? testFixLines([file], failFast, repoRel).map((fix) => `  fix: ${fix}`) : [line]
  })
  return { timeouts: timeouts.map(timedOutLine), failFastLines: lines }
}

/** The report text for one log dir. */
export function gateWhy(dir) {
  const parts = [`log dir: ${dir}/`]
  const modeFile = join(dir, 'mode.txt')
  if (existsSync(modeFile)) for (const l of splitLines(readFileSync(modeFile, 'utf8')).filter(Boolean)) parts.push(`mode: ${l}`.slice(0, 220))
  const stalls = stallReportLines(dir)
  if (stalls.length) parts.push('=== stalls and dead test threads', Buffer.from(stalls.map((l) => l.slice(0, 260)).join('\n')).subarray(0, STALL_BYTES).toString())
  const exits = esbuildExitLines(dir)
  if (exits.length) parts.push('=== esbuild service exits (code and signal)', ...exits)
  const flakes = flakeSectionOfLogDir(dir)
  if (flakes.length) parts.push('=== failed first, passed on rerun (kept from the first run: vitest-failures.json)', ...flakes.map((l) => clipText(l, 260)))
  const failFastLog = join(dir, 'fail-fast.log')
  const timed = timedOutReport(dir, existsSync(failFastLog) ? splitLines(readFileSync(failFastLog, 'utf8')) : [])
  if (timed.timeouts.length) parts.push('=== timed out (a slow test, not a failed check)', ...timed.timeouts.map((l) => l.slice(0, 400)))
  const body = []
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.log')).sort()) {
    const b = f.slice(0, -4)
    const lines = b === 'fail-fast' ? timed.failFastLines : splitLines(readFileSync(join(dir, f), 'utf8'))
    const out = /^lint/.test(b) ? lintLines(lines) : (FILTERS.find(([re]) => re.test(b))?.[1] ?? GENERIC)(lines)
    const stopped = lines.filter((l) => l.startsWith('[gate] stopped'))
    if (stopped.length) out.unshift(...stopped)
    if (out.length) body.push(`=== ${b}`, ...out)
  }
  const text = Buffer.from(body.map((l) => l.slice(0, 260)).join('\n')).subarray(0, MAX_BYTES).toString()
  parts.push(text || 'no failure lines found: the run may still be going, or the hook failed before the gate (read the hook\'s own message)')
  parts.push('', `(full logs: ${dir}/; read a narrower range only if this is not enough)`)
  return parts.join('\n')
}

/**
 * The failing lines of a merge batch's separate step logs, <merge tmp>/<batch>-{swift,e2e,mobile}*.log (m129-swift.log,
 * m129-swift2.log, m129-e2e-a.log, m129-mobile.log), which no worktree log dir holds. `batch` is `m129` or `batch/m129`.
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')

/** Merge-batch logs live under the run folder when this checkout has one, otherwise under the temp dir. */
export function defaultMergeTmp() {
  const runDir = runDirBeside(repoRoot)
  return runDir ? join(runDir, 'tasks', 'merge', 'tmp') : join(tmpdir(), 'merge-tmp')
}

export function batchLogsWhy(batch, mergeTmp = defaultMergeTmp()) {
  const name = batch.replace(/^batch\//, '')
  const parts = [`batch logs: ${mergeTmp}/${name}-{swift,e2e,mobile}*.log`]
  const files = existsSync(mergeTmp) ? readdirSync(mergeTmp).filter((f) => f.startsWith(`${name}-`) && /^(swift|e2e|mobile)/.test(f.slice(name.length + 1)) && f.endsWith('.log')).sort() : []
  const body = []
  for (const f of files) {
    const step = f.slice(name.length + 1, -4)
    const out = (FILTERS.find(([re]) => re.test(step))?.[1] ?? GENERIC)(splitLines(readFileSync(join(mergeTmp, f), 'utf8')))
    if (out.length) body.push(`=== ${f.slice(0, -4)}`, ...out)
  }
  const text = Buffer.from(body.map((l) => l.slice(0, 260)).join('\n')).subarray(0, MAX_BYTES).toString()
  parts.push(files.length ? text || `no failure lines in ${files.length} log(s)` : `no swift, e2e or mobile log for ${name}`)
  return parts.join('\n')
}

function main() {
  if (/^(batch\/)?m\d+$/.test(process.argv[2] ?? '')) { console.log(batchLogsWhy(process.argv[2])); return }
  const worktree = process.argv[2] ?? process.cwd()
  const name = basename(resolve(worktree))
  const dir = process.argv[3] ?? latestLogDir(name)
  if (!dir) { console.log(`gate-why: no gate log dir for ${name}`); process.exit(1) }
  console.log(gateWhy(dir.replace(/\/$/, '')))
}
if (import.meta.main) main()
