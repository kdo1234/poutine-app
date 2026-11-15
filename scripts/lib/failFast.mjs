/**
 * The commit gate's fail-fast stage (scripts/gate.mjs runFailFast): the checks of a few seconds that commits
 * failed on again and again after minutes of tsc, vitest and Swift (GATE-FIRST). The gate runs
 * them all at once before it waits for a commit-gate slot, and when one fails it stops there, before tsc,
 * vitest, Swift or the simulator build, and prints only the failing checks, each with its fix. None of them
 * runs again later in the gate. This file is the one declared list: a cheap guard or snapshot test goes in
 * `failFastTests`, a cheap npm check in `failFastScripts`. The generated-artifact checks are the list in
 * scripts/check-generated-artifacts.mjs. Network checks (Semgrep, gitleaks, OSV-Scanner) stay in the later steps.
 */
import { generatedFix, generatedFixCommand, manualFixes } from './regenerateStale.mjs'
import { markdownTextLines } from '../../src/domain/markdownLineEndings.ts'
import { fileURLToPath } from 'node:url'

export { generatedFix }

/** The guard and snapshot test files any change can move, with what to do when one fails. */
export const failFastTests = [
  { file: 'src/domain/kindRegistryParity.test.ts', fix: 'a kind registry snapshot moved: a deliberate change updates it with `-u` in its own commit' },
  { file: 'src/services/readModel/kindRegistryParity.test.ts', fix: 'a read-model kind snapshot or the schema-version pin moved: a deliberate change updates it with `-u` in its own commit' },
  { file: 'src/tests/principleRatchets.test.ts', fix: 'a strict principle ratchet rose: fix the code that raised it, never a pin (the merge agent re-measures; docs/technical-guide.md#architecture-principles)' },
  { file: 'src/tests/concernOwners.test.ts', fix: 'code of a concern sits outside its owner: move it into the owner the failure names (config/concern-owner-allowlist.json)' },
  { file: 'src/services/readModel/noBroadScanGuards.test.ts', fix: 'a broad vault scan or a new caller of a guarded scan: use the SQLite read-model query APIs (READ-1)' },
  { file: 'src/tests/listRowOwnerGuard.test.ts', fix: 'a list row built or drawn outside its owner: use listRowItem and ObjectPreviewRow (UI-2)' },
  { file: 'src/tests/noCompat.test.ts', fix: 'compatibility code rose above its baseline: delete it (AGENTS.md Product Rules)' },
  { file: 'src/tests/kindBranchGuard.test.ts', fix: 'code branches on one object kind: move the branch into the kind descriptor (KIND-2, docs/creating-kinds.md)' },
  { file: 'src/tests/sourceReadingTestsPolicy.test.ts', fix: 'a test reads source text: test behaviour instead, or allowlist a policy test as the failure says (TEST-1)' },
  { file: 'src/domain/mergeProof.test.ts', fix: 'a merge engine module or a merge result changed: if you meant it, run `node scripts/merge-proof.mjs --update` and `MERGE_PROOF_UPDATE=1 npx vitest run src/domain/mergeProof.test.ts`, then commit both JSON files in shared/contracts/merge with a `Snapshot-Change: <why merge results change>` trailer; if you did not mean it, you moved engine text or changed a kind fact the merge reads' },
]

/** The cheap npm checks, with what to do when one fails. */
export const failFastScripts = [
  { id: 'concern-owners', script: 'concern-owners:check', fix: 'move the code into the owner the output names (config/concern-owner-allowlist.json)' },
  { id: 'principles', script: 'principles:check', fix: 'name the principle or ratchet in docs/technical-guide.md#architecture-principles as the output says' },
  { id: 'no-compat', script: 'no-compat:check', fix: 'delete the compatibility code the output names (AGENTS.md Product Rules)' },
  { id: 'canonical-paths', script: 'paths:check', fix: 'build the object path with the canonical path helpers the output names' },
  { id: 'fixture-names', script: 'fixture-names:check', fix: 'rename the fixture value as the output says' },
  { id: 'public-export', script: 'public-export:check', fix: 'remove the owner initial or home path the output names; an Apple team id moves to ios/App/Signing.local.xcconfig (docs/technical-guide.md "Set your Apple team")' },
  { id: 'doc-links', script: 'docs:links:check', fix: 'fix the doc link, the docs/README.md entry or the removed-feature mention the output names' },
]

/**
 * The fail-fast generated step's outcome from every generated check's result (`{ script, ok, tail }`), so one run
 * lists every stale artifact, not only the first. The fix is `npm run generated:fix` (RULE-2), plus the hand fix
 * of a check no generator can fix.
 */
export function generatedOutcome(results) {
  const stale = results.filter((result) => !result.ok)
  if (stale.length === 0) return { ok: true, failures: [] }
  const failures = stale.flatMap((result) => [`npm run ${result.script}: out of date`, result.tail])
  const manual = stale.flatMap((result) => (manualFixes[result.script] ? [`${result.script}: ${manualFixes[result.script]}`] : []))
  const automatic = stale.filter((result) => !manualFixes[result.script])
  const fix = [...(automatic.length ? [`run \`${generatedFixCommand}\` (regenerates ${automatic.map((result) => result.script.replace(/:check$/u, '')).join(', ')}) and stage the files`] : []), ...manual]
  return { ok: false, failures, fix }
}

const testFixes = new Map(failFastTests.map((entry) => [entry.file, entry.fix]))

/** vitest's message for a test or hook that ran past its timeout. */
const timedOut = /\b(?:Test|Hook) timed out in (\d+)ms/u

/**
 * The tests of a vitest JSON report that failed by running past their timeout, with how long each ran
 * (TEST-WAITS: a guard test that timed out under load read as a risen ratchet). `rel` maps a path.
 * @returns {{ file: string, name: string, durationMs: number, timeoutMs: number }[]}
 */
export function timedOutTests(report, rel = (path) => path) {
  return (report?.testResults ?? []).flatMap((file) => (file.assertionResults ?? []).flatMap((test) => {
    const match = test.status === 'failed' ? timedOut.exec(String(test.failureMessages?.[0] ?? '')) : null
    if (!match) return []
    const timeoutMs = Number(match[1])
    return [{ file: rel(file.name), name: test.fullName, durationMs: Math.round(test.duration ?? timeoutMs), timeoutMs }]
  }))
}

/** One timed-out test's line: its name and duration, and that the fix is the wait, never the timeout. */
export function timedOutLine({ file, name, durationMs, timeoutMs }) {
  const seconds = (ms) => `${Math.round(ms / 100) / 10} s`
  return `${file} > ${name} timed out after ${seconds(durationMs)} (timeout ${seconds(timeoutMs)}): slow, not a failed check; make it wait on the event or do less, never raise the timeout or retry (docs/testing-strategy.md)`
}

/**
 * The fix lines for the failing fail-fast test files (repo-relative paths). With the run's vitest JSON
 * report, a test that timed out gets its timed-out line, and its file's own fix shows only when a
 * test of it failed some other way.
 */
export function testFixLines(failedFiles, report = null, rel = (path) => path) {
  const timeouts = timedOutTests(report, rel)
  return failedFiles.flatMap((file) => {
    const own = timeouts.filter((test) => test.file === file)
    const fileResult = (report?.testResults ?? []).find((result) => rel(result.name) === file)
    const otherFailures = (fileResult?.assertionResults ?? []).some((test) => test.status === 'failed' && !own.some((timeout) => timeout.name === test.fullName))
    const generic = `${file}: ${testFixes.get(file) ?? 'see the failure above'}; rerun with \`npx vitest run ${file}\``
    return [...own.map(timedOutLine), ...(own.length === 0 || otherFailures ? [generic] : [])]
  })
}

/**
 * The failure lines of a vitest JSON report: each failed test with its file, then the first lines of its
 * message without the stack, so a moved pin or a risen ratchet shows its name and numbers. `rel` maps a path.
 */
export function vitestFailureLines(report, rel = (path) => path, perTest = 12) {
  const lines = []
  for (const file of report.testResults ?? []) {
    const failed = (file.assertionResults ?? []).filter((test) => test.status === 'failed')
    if (failed.length === 0 && file.status !== 'passed') lines.push(`✘ ${rel(file.name)}: ${(file.message ?? 'failed to run').slice(0, 300)}`)
    for (const test of failed) {
      lines.push(`✘ ${rel(file.name)} > ${test.fullName}`)
      const message = markdownTextLines(String(test.failureMessages?.[0] ?? '')).filter((line) => line.trim() && !/^\s+at /u.test(line))
      lines.push(...message.slice(0, perTest).map((line) => `  ${line.slice(0, 300)}`))
    }
  }
  return lines
}

/** The received values of the failed assertions' diffs in vitest's console output (the JSON report leaves the diff out). */
export function receivedDiffLines(text, max = 10) {
  return markdownTextLines(String(text)).filter((line) => /^\+ {3}\S/u.test(line)).slice(0, max).map((line) => line.slice(0, 300))
}

/**
 * What the stage prints: one PASS line, or each failing check's id, failure lines and fix, and the line that
 * says nothing else ran (`notRun`: the fail-fast checks a failure kept from starting or stopped). `outcomes`: `{ id, ok, failures: string[], fix: string | string[], elapsedMs, warnings? }`.
 */
export function failFastReport(outcomes, elapsedMs, notRun = []) {
  const seconds = (ms) => `${Math.round(ms / 1000)}s`
  const warnings = outcomes.flatMap((outcome) => (outcome.warnings ?? []).map((line) => `gate: fail-fast: warning: ${line}`))
  const failed = outcomes.filter((outcome) => !outcome.ok)
  if (failed.length === 0) return { ok: true, lines: [...warnings, `PASS fail-fast         ${outcomes.length} checks: ${outcomes.map((outcome) => outcome.id).join(', ')} (${seconds(elapsedMs)})`] }
  const lines = [...warnings]
  for (const outcome of failed) {
    lines.push(`FAIL fail-fast: ${outcome.id} (${seconds(outcome.elapsedMs)})`, ...outcome.failures.map((line) => `  ${line}`))
    for (const fix of [outcome.fix].flat()) lines.push(`  fix: ${fix}`)
  }
  const skipped = notRun.length ? `; not run or stopped: ${notRun.join(', ')}` : ''
  lines.push(`gate: the fail-fast stage failed (${failed.map((outcome) => outcome.id).join(', ')}) in ${seconds(elapsedMs)}; tsc, lint, vitest, Swift and the simulator build did not start${skipped}`)
  return { ok: false, lines }
}

// `node scripts/lib/failFast.mjs`: the fail-fast stage alone (the cheap checks, in seconds), the command a task
// agent runs before each commit (GATE-CUTS). It is `npm run gate:fast`.
if (import.meta.main === true) {
  const { spawnSync } = await import('node:child_process')
  const gate = fileURLToPath(new URL('../gate.mjs', import.meta.url))
  process.exit(spawnSync(process.execPath, [gate, '--fail-fast'], { stdio: 'inherit' }).status ?? 1)
}
