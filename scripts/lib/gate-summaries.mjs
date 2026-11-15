import { splitLines } from './splitLines.mjs'
import { tailStart } from './textTails.mjs'

/** `line.replace(/\s*\(.*\)$/u, '')`: a line ending in `)` loses everything from the first `(` after its last line break, with the whitespace before it. */
export function dropTrailingParenthetical(line) {
  if (!line.endsWith(')')) return line
  const open = tailStart(line, /\(/u)
  return open < 0 || open >= line.length - 1 ? line : line.slice(0, open).trimEnd()
}
// Short summaries of gate output for `npm run gate` (scripts/gate.mjs): a one-line result per
// gate and only the failures, so an agent reads a few lines instead of a whole log.

const maxFailures = 20
const maxMessageLines = 6
const propertyFailure = /Property failed after \d+ tests/u
const propertyAssertion = /^(?:Caused by: )?(?:Got )?(?:error: )?AssertionError\b/u

function messageLines(message) {
  return splitLines(String(message ?? '')
    .replace(/\u001b\[[0-9;]*m/gu, '')
    )
    .map((line) => line.trimEnd())
    .filter((line) => line.trim())
}

function isPropertyAssertionLine(line) {
  const text = line.trim()
  return propertyAssertion.test(text) || (/^step \d+\b/u.test(text) && /\bexpected\b/u.test(text))
}

/** The expect line of a property failure (`step N ...`), which sits past the counterexample. */
function propertyAssertionPastCounterexample(lines) {
  if (!lines.some((line) => propertyFailure.test(line))) return null
  const assertion = lines.slice(maxMessageLines).find((line) => isPropertyAssertionLine(line))
  return assertion ? assertion.trim() : null
}

function trimMessage(message) {
  const lines = messageLines(message)
  const kept = lines.slice(0, maxMessageLines)
  const assertion = propertyAssertionPastCounterexample(lines)
  if (assertion) kept.push(assertion)
  return kept.map((line) => `      ${line}`).join('\n')
}

/**
 * Vitest's JSON report stores the thrown error's stack, not its cause. The dot reporter prints
 * the expect failure as `Caused by: AssertionError:` after the same counterexample path.
 */
function assertionFromRunText(failure, text) {
  if (!propertyFailure.test(failure) || /AssertionError\b/u.test(failure)) return null
  const path = /path: "([^"]*)"/u.exec(failure)?.[1]
  if (!path) return null
  const lines = messageLines(text)
  const from = lines.findIndex((line) => line.includes(`path: "${path}"`))
  if (from === -1) return null
  const assertion = lines.slice(from).find((line) => isPropertyAssertionLine(line))
  return assertion ? assertion.trim() : null
}

function withPropertyAssertions(failures, text) {
  let changed = false
  const next = failures.map((failure) => {
    const assertion = assertionFromRunText(failure, text)
    if (!assertion) return failure
    changed = true
    return `${failure}\n      ${assertion}`
  })
  return changed ? next : failures
}

/** Vitest's JSON report (`--reporter=json`): counts, then each failing test or file with its first error lines. A property failure also keeps its assertion line. */
export function summarizeVitestJson(report) {
  const failures = []
  for (const file of report.testResults ?? []) {
    const failedTests = (file.assertionResults ?? []).filter((test) => test.status === 'failed')
    for (const test of failedTests) failures.push(`  ✘ ${file.name}\n    ${test.fullName}\n${trimMessage(test.failureMessages?.[0])}`)
    if (file.status === 'failed' && failedTests.length === 0) failures.push(`  ✘ ${file.name} (file failed to run)\n${trimMessage(file.message)}`)
  }
  const counts = `${report.numPassedTests ?? 0} passed, ${report.numFailedTests ?? 0} failed, ${report.numPendingTests ?? 0} skipped`
  return { counts, failures: limitFailures(failures) }
}

const unhandledHead = /^⎯+ Unhandled (Rejection|Error) ⎯+$/u
const ruleLine = /^⎯+(?: .* ⎯+)?$/u
const testNameLimit = 60

/**
 * Vitest's unhandled error blocks in its console output, which its JSON report leaves out (a run
 * with every test passed and one unhandled rejection still exits 1): each block's kind
 * (`rejection` or `error`), first message line, the test file vitest blames and the latest test
 * it names (null when it names none).
 */
export function unhandledVitestErrors(text) {
  const lines = splitLines(String(text ?? '').replace(/\u001b\[[0-9;]*m/gu, ''))
  const errors = []
  for (let index = 0, step = 1; index < lines.length; index += step, step = 1) {
    const head = unhandledHead.exec(lines[index].trim())
    if (!head) continue
    let end = index + 1
    while (end < lines.length && !ruleLine.test(lines[end].trim())) end += 1
    const block = lines.slice(index + 1, end)
    const body = block.join('\n')
    errors.push({
      kind: head[1].toLowerCase(),
      message: block.find((line) => line.trim())?.trim() ?? '',
      file: /This error originated in "([^"]+)" test file/u.exec(body)?.[1] ?? null,
      test: /The latest test that might've caused the error is "([^"]+)"/u.exec(body)?.[1] ?? null,
    })
    step += end - index - 1
  }
  return errors
}

/** One line per distinct unhandled error: `1 unhandled rejection in <file> (<test>): <message>`. */
export function unhandledErrorLines(errors) {
  const groups = new Map()
  for (const error of errors) {
    const test = error.test && error.test.length > testNameLimit ? `${error.test.slice(0, testNameLimit)}…` : error.test
    const where = `${error.file ? ` in ${error.file}` : ''}${test ? ` (${test})` : ''}`
    const key = `${error.kind}\u0000${where}\u0000${error.message}`
    const group = groups.get(key) ?? { count: 0, kind: error.kind, where, message: error.message }
    group.count += 1
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => `${group.count} unhandled ${group.kind}${group.count === 1 ? '' : 's'}${group.where}: ${group.message}`)
}

/** A vitest step's summary: the JSON report's, with each unhandled error from the output named first and counted. */
export function summarizeVitestRun(report, text) {
  const summary = summarizeVitestJson(report)
  const failures = withPropertyAssertions(summary.failures, text)
  const errors = unhandledVitestErrors(text)
  if (!errors.length) return failures === summary.failures ? summary : { ...summary, failures }
  return {
    counts: `${summary.counts}, ${errors.length} unhandled error${errors.length === 1 ? '' : 's'}`,
    failures: limitFailures([...unhandledErrorLines(errors).map((line) => `  ✘ ${line}`), ...failures]),
  }
}

/** Playwright's line/list output: the summary counts and each numbered failure's title and first error lines. */
export function summarizePlaywrightOutput(text) {
  const lines = splitLines(String(text ?? '').replace(/\u001b\[[0-9;]*m/gu, ''))
  const counts = lines
    .map((line) => line.trim())
    .filter((line) => /^\d+ (passed|failed|flaky|skipped|did not run|interrupted)\b/u.test(line))
    .map(dropTrailingParenthetical)
  const failures = []
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s+\d+\) /u.test(lines[index])) continue
    const error = lines.slice(index + 1, index + 12).find((line) => /Error:|expect\(|Timeout/u.test(line))
    failures.push(`  ✘ ${lines[index].trim()}${error ? `\n      ${error.trim()}` : ''}`)
  }
  return { counts: counts.join(', ') || 'no summary line', failures: limitFailures(failures) }
}

/** Swift test / xcodebuild output: compiler and test failure lines only. */
export function summarizeSwiftOutput(text) {
  const lines = splitLines(String(text ?? '').replace(/\u001b\[[0-9;]*m/gu, ''))
  const failures = lines
    .filter((line) => /(^|\s)error:|failed after|recorded an issue|with [1-9]\d* (issue|failure)|reported failures|^\s+- \w+Tests|BUILD FAILED|Executed .* with [1-9]\d* failure/u.test(line))
    .filter((line) => !/^\s*\d+\s*\|/u.test(line))
    .map((line) => `  ${line.trim()}`)
  // scripts/run-swift-tests.mjs ends with one PASS/FAIL line per step (it runs them all).
  const steps = lines.filter((line) => /^(PASS|FAIL) \S+ \(\d+ s\)$/u.test(line))
  const failedSteps = steps.filter((line) => line.startsWith('FAIL')).map((line) => `  ${line}`)
  const counts = steps.length ? `${steps.length - failedSteps.length} of ${steps.length} Swift steps passed` : undefined
  return { ...(counts ? { counts } : {}), failures: limitFailures([...new Set([...failedSteps, ...failures])]) }
}

/** The iPad index probe: its result line and each FAIL check. */
export function summarizeProbeOutput(text) {
  const lines = splitLines(String(text ?? ''))
  const result = lines.find((line) => /index probe on .*: (PASS|FAIL)/u.test(line))?.trim() ?? 'no result line'
  return { counts: result, failures: limitFailures(lines.filter((line) => /^\s*FAIL\s/u.test(line)).map((line) => `  ${line.trim()}`)) }
}

/** The last lines of any other command's output, for a step with no structured summary. */
export function tailOutput(text, count = 25) {
  return splitLines(String(text ?? '').replace(/\u001b\[[0-9;]*m/gu, '').trimEnd()).slice(-count).map((line) => `  ${line}`).join('\n')
}

function limitFailures(failures) {
  if (failures.length <= maxFailures) return failures
  return [...failures.slice(0, maxFailures), `  … and ${failures.length - maxFailures} more (see the log)`]
}
