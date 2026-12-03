// Keeps the failures of a gate's first failing vitest run (the failures a rerun then passes are
// FLAKE candidates). <logdir>/vitest-failures.json is written once and never overwritten.
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { appendLineSync, writeFileAtomicSync } from '../../electron/atomicWrite.ts'
import { markdownTextLines } from '../../src/domain/markdownLineEndings.ts'
import { clipText } from './clipText.mjs'
import { progressState, readProgressEvents } from './vitestWatch.mjs'

export const keptFailuresName = 'vitest-failures.json'
const stackFrames = 4

/** Splits a vitest failure message into its message text and its first stack frames. */
function splitFailure(text) {
  const lines = markdownTextLines(String(text ?? ''))
  const frames = lines.filter((line) => /^\s+at /u.test(line))
  const message = clipText(lines.filter((line) => !/^\s+at /u.test(line)).join('\n').trim(), 1200)
  return { message, stack: frames.slice(0, stackFrames).map((line) => line.trim()) }
}

/** The failed tests of a vitest JSON report: { file (relative to root), name, message, stack }. */
export function failedTestsOfReport(report, root) {
  const out = []
  for (const file of report?.testResults ?? []) {
    const name = file.name ? relative(root, file.name).split(sep).join('/') : ''
    const failed = (file.assertionResults ?? []).filter((test) => test.status === 'failed')
    for (const test of failed) out.push({ file: name, name: test.fullName ?? test.title ?? '', ...splitFailure(test.failureMessages?.[0]) })
    if (file.status === 'failed' && !failed.length) out.push({ file: name, name: '(file failed to run)', ...splitFailure(file.message) })
  }
  return out
}

/** The kept failures of `logDir` ([] when none were kept). */
export function readKeptFailures(logDir) {
  try {
    return JSON.parse(readFileSync(join(logDir, keptFailuresName), 'utf8'))
  } catch {
    // best-effort: kept failures that cannot be read are empty
    return []
  }
}

/**
 * Writes the failures of the vitest JSON report at `jsonPath` to the log dir when the report has
 * any and no earlier run kept its own: a rerun never overwrites the file. Returns whether it wrote.
 */
export function keepFirstFailures(logDir, jsonPath, { root, run = '' }) {
  const target = join(logDir, keptFailuresName)
  if (existsSync(target) || !existsSync(jsonPath)) return false
  let failures
  try {
    failures = failedTestsOfReport(JSON.parse(readFileSync(jsonPath, 'utf8')), root)
  } catch {
    // best-effort: a report that cannot be read keeps nothing
    return false
  }
  if (!failures.length) return false
  writeFileAtomicSync(target, `${JSON.stringify(failures.map((failure) => ({ ...failure, run })), null, 2)}\n`, { mode: 0o644, fsync: false })
  return true
}

/** The kept failures whose test file passed in the end: they failed first and passed on a rerun. */
export function flakeCandidates(kept, passedFiles) {
  const passed = new Set(passedFiles)
  return kept.filter((failure) => passed.has(failure.file))
}

/** One flake-log line (JSON) per candidate, appended to `logFile`; returns the count. */
export function appendFlakeLog(logFile, candidates, { worktree, time = new Date() }) {
  if (!candidates.length) return 0
  const lines = candidates.map((c) => JSON.stringify({ time: time.toISOString(), worktree, file: c.file, test: c.name, message: clipText(markdownTextLines(c.message)[0], 200) }))
  for (const line of lines) appendLineSync(logFile, `${line}\n`)
  return candidates.length
}

/** The "failed first, passed on rerun" section of gate-why for a log dir ([] when the first run's failures all stayed failed or none were kept). */
export function flakeSectionOfLogDir(logDir) {
  const kept = readKeptFailures(logDir)
  if (!kept.length) return []
  const bases = [...new Set(kept.map((f) => f.run.replace(/-(failed-first|rerun)$/u, '')))]
  const passed = passedFilesInStreams(logDir, bases.flatMap(runStreams))
  return flakeCandidates(kept, passed).flatMap((f) => [`FLAKE candidate: ${f.file} > ${f.name}`, ...flakeMessageLines(f), ...f.stack.map((l) => `      ${l}`)])
}

/** The result-stream names of a vitest piece `name`, in run order (failed-first, main, crash rerun). */
export function runStreams(name) {
  return [`${name}-failed-first`, name, `${name}-rerun`]
}

/** The test files whose last run in `streams` (progress files in `logDir`, in run order) ended passed. */
export function passedFilesInStreams(logDir, streams) {
  const passed = new Set()
  for (const stream of streams) {
    for (const end of progressState(readProgressEvents(join(logDir, `${stream}-progress.jsonl`))).ended.values()) {
      if (end.state === 'passed') passed.add(end.file)
      else passed.delete(end.file)
    }
  }
  return passed
}

function flakeMessageLines(failure) {
  const first = markdownTextLines(failure.message).slice(0, 3)
  return first.map((line) => `    ${clipText(line, 200)}`)
}
