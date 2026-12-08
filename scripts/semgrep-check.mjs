#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// SAST gate (`npm run security:sast:check`, CI step `sast`): Semgrep Community Edition's p/default
// rules and Poutine's own (config/semgrep-rules: Electron hardening) over the repository (.semgrepignore says what is skipped), checked against the triage in
// config/semgrep-policy.json. It fails on a finding no suppression covers, on a suppression that no
// longer matches anything (stale), and on a scan error the policy does not tolerate (a file Semgrep
// could not parse at all, or a rule that timed out, is a file nobody scanned). A partial parse
// leaves part of a file unscanned, so it is tolerated only in the files a toleratedErrors entry
// names, and an entry whose files all parse is stale too.
// A suppression with linePattern also requires that pattern in the finding's source window (the
// matched line and the 15 lines above it), so naming a file does not allow every regexp in it.
//
//   node scripts/semgrep-check.mjs                       scan, then check
//   node scripts/semgrep-check.mjs --report <file.json>  check a saved `semgrep scan --json` report
//   node scripts/semgrep-check.mjs --files <path>...     the commit gate: scan only these files
//
// --files walks the tree with an --include per file, so .semgrepignore still applies (Semgrep
// scans a file named as a target even when .semgrepignore lists it). It does not report stale
// suppressions: only a whole-tree scan can tell that a suppression matches nothing.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, matchesGlob } from 'node:path'
import { infrastructureExitCode } from './lib/infraFailure.mjs'
import { offlineCause } from './lib/networkProbe.mjs'
import { hostPlatform } from '../electron/platform/host.ts'

/**
 * Semgrep's own per-rule, per-file timeout. Measured (FLAKE-AH, 18 cores): src/app/AppShellInner.tsx, the
 * slowest file, scans in 1.9s alone (unknown-value-with-script-tag 0.86s of it) and in 9s beside 72 busy
 * loops. 120s is over 12 times the loaded time; a scan that still hits it is a starved machine, not a finding.
 */
export const semgrepTimeoutSeconds = 120

export const semgrepArgs = ['scan', '--config', 'p/default', '--config', 'config/semgrep-rules', '--oss-only', '--metrics=off', '--json', '--quiet', '--timeout', String(semgrepTimeoutSeconds), '.']

/** The scan of `files` only: the whole-tree arguments with one --include per file. */
export function semgrepFileArgs(files) {
  return [...semgrepArgs.slice(0, -1), ...files.flatMap((file) => ['--include', file]), '.']
}

function errorType(error) {
  return Array.isArray(error.type) ? String(error.type[0]) : String(error.type)
}

function errorPaths(error) {
  if (error.path) return [error.path]
  return Array.isArray(error.type) && Array.isArray(error.type[1]) ? error.type[1].map((span) => span.path).filter(Boolean) : []
}

/** The finding's line and the 15 above it. A fixture with no file uses `extra.lines`. */
function findingSource(finding) {
  const start = finding.start?.line
  const end = finding.end?.line ?? start
  if (start && finding.path) {
    try {
      const rows = splitLines(readFileSync(finding.path, 'utf8'))
      const from = Math.max(0, start - 1 - 15)
      return rows.slice(from, Math.min(rows.length, end)).join('\n')
    } catch {
      // best-effort: the report names a path this tree does not have.
    }
  }
  return typeof finding.extra?.lines === 'string' ? finding.extra.lines : ''
}

function linePattern(entry) {
  if (!entry.linePattern) return null
  try {
    return new RegExp(entry.linePattern, 'u')
  } catch {
    // best-effort: a line pattern that does not compile is not used
    return undefined
  }
}

function covers(entry, finding) {
  if (entry.rule !== finding.check_id) return false
  if (!entry.paths.some((glob) => matchesGlob(finding.path, glob))) return false
  const pattern = linePattern(entry)
  if (pattern === undefined) return false
  if (pattern === null) return true
  return pattern.test(findingSource(finding))
}

export const infrastructureProblemPrefix = 'infrastructure:'

/** `value` with every `path` string written with `/`: Semgrep on Windows reports a backslash path, and the policy's globs use `/`. */
function slashPaths(value) {
  if (Array.isArray(value)) return value.map(slashPaths)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'path' && typeof item === 'string' ? item.replaceAll('\\', '/') : slashPaths(item)]))
  }
  return value
}

/** Every problem in `semgrepReport` (Semgrep's JSON output) under `policy`, as one line each; empty when it passes. */
export function semgrepProblems(semgrepReport, policy, { stale = true, platform = hostPlatform() } = {}) {
  const report = slashPaths(semgrepReport)
  const problems = []
  const used = new Set()
  for (const finding of report.results ?? []) {
    const index = policy.suppressions.findIndex((entry) => covers(entry, finding))
    if (index >= 0) used.add(index)
    else problems.push(`finding: ${finding.path}:${finding.start?.line ?? 0} ${finding.check_id}: ${splitLines(String(finding.extra?.message ?? ''))[0].slice(0, 160)}`)
  }
  policy.suppressions.forEach((entry, index) => {
    if (!entry.reason?.trim()) problems.push(`policy: the suppression of ${entry.rule} has no reason.`)
    if (entry.linePattern && linePattern(entry) === undefined) problems.push(`policy: the suppression of ${entry.rule} has an invalid linePattern.`)
    // `matchesOn` names the systems whose Semgrep reports the finding; elsewhere an unused entry is expected.
    if (stale && !used.has(index) && (entry.matchesOn?.includes(platform) ?? true)) {
      const where = entry.linePattern ? `${entry.paths.join(', ')} (linePattern ${entry.linePattern})` : entry.paths.join(', ')
      problems.push(`stale: the suppression of ${entry.rule} in ${where} matches no finding; remove it.`)
    }
  })
  const toleratedUsed = new Set()
  for (const error of report.errors ?? []) {
    const index = (policy.toleratedErrors ?? []).findIndex((entry) => tolerates(entry, error))
    if (index >= 0) {
      toleratedUsed.add(index)
      continue
    }
    const type = errorType(error)
    if (type === 'Timeout') {
      problems.push(`${infrastructureProblemPrefix} semgrep timed out after ${semgrepTimeoutSeconds}s in ${errorPaths(error).join(', ') || '(no path)'} on rule ${error.rule_id ?? '(unknown rule)'}; the machine was starved or the rule is slow on this file. Rerun the scan.`)
      continue
    }
    problems.push(`scan error: ${type} in ${errorPaths(error).join(', ') || '(no path)'}${error.rule_id ? ` (${error.rule_id})` : ''}`)
  }
  for (const [index, entry] of (policy.toleratedErrors ?? []).entries()) {
    if (!entry.paths?.length) problems.push(`policy: the toleration of ${entry.type} names no paths.`)
    if (stale && !toleratedUsed.has(index) && (entry.matchesOn?.includes(platform) ?? true)) problems.push(`stale: the toleration of ${entry.type} in ${(entry.paths ?? []).join(', ')} matches no scan error; remove it.`)
  }
  return problems
}

/** A scan error `entry` tolerates: its type, and every path it names matched by one of the entry's globs. */
function tolerates(entry, error) {
  if (entry.type !== errorType(error)) return false
  const paths = errorPaths(error)
  return paths.length > 0 && paths.every((path) => (entry.paths ?? []).some((glob) => matchesGlob(path, glob)))
}

class InfrastructureError extends Error {}

/** Where the registry's p/default rules are kept for a run with no network (filled by the first online run). */
export const cachedRulesFile = join(process.env.POUTINE_CACHE_DIR ?? join(homedir(), '.cache/poutine'), 'semgrep/p-default.yaml')
const rulesHost = 'semgrep.dev'

/** `args` with the registry's p/default rules replaced by the cached copy at `file`. */
export function cachedRulesArgs(args, file) {
  return args.map((arg) => (arg === 'p/default' ? file : arg))
}

function spawnSemgrep(args) {
  // Windows Python reads files in the ANSI code page unless told to use UTF-8, as the rules and sources are.
  const result = spawnSync('semgrep', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PYTHONUTF8: '1' } })
  if (result.error) throw new InfrastructureError(`semgrep did not start: ${result.error.message} (brew install semgrep)`)
  return result
}

/**
 * `report` with the registry's rule ids back. Semgrep names a rule from a local config file with that file's
 * folder first (/home/u/.cache/poutine/semgrep/p-default.yaml gives `home.u..cache.poutine.semgrep.<id>`), so an
 * offline scan of the cached rules would match no suppression. `ruleIds` are the ids the cached file holds.
 */
export function registryRuleIds(report, ruleIds) {
  const known = new Set(ruleIds)
  const unprefixed = (id) => {
    if (typeof id !== 'string' || known.has(id)) return id
    for (let at = id.indexOf('.'); at >= 0; at = id.indexOf('.', at + 1)) {
      if (known.has(id.slice(at + 1))) return id.slice(at + 1)
    }
    return id
  }
  return {
    ...report,
    results: (report.results ?? []).map((finding) => ({ ...finding, check_id: unprefixed(finding.check_id) })),
    errors: (report.errors ?? []).map((error) => (error.rule_id ? { ...error, rule_id: unprefixed(error.rule_id) } : error)),
  }
}

function cachedRuleIds(text, file) {
  try {
    return JSON.parse(text).rules.map((rule) => rule.id)
  } catch (error) {
    throw new InfrastructureError(`the cached p/default rules at ${file} are not the registry's JSON (${error.message}); delete the file and run the scan once online`)
  }
}

/** Keeps the registry's rules for an offline run; reports (does not hide) a fetch that fails. */
async function cacheRules(file, fetchRules, write) {
  try {
    const response = await fetchRules(`https://${rulesHost}/c/p/default`, { signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    write(file, await response.text())
  } catch (error) {
    console.error(`semgrep: could not cache the p/default rules for an offline run: ${error.message}`)
  }
}

export async function runSemgrep(args, { scan = spawnSemgrep, probe = offlineCause, cache = cachedRulesFile, exists = existsSync, read = (file) => readFileSync(file, 'utf8'), fetchRules = fetch, write = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) } } = {}) {
  const cause = await probe(rulesHost)
  const cached = exists(cache)
  const offlineRun = cause !== null && cached
  if (offlineRun) console.error(`semgrep: no network (${cause}); scanning with the cached p/default rules in ${cache}`)
  const result = scan(offlineRun ? cachedRulesArgs(args, cache) : args)
  // --json without --error exits 0 with findings; anything else is Semgrep failing to scan.
  if (result.status !== 0) {
    const exit = `semgrep exited ${result.status === null ? `on signal ${result.signal}` : result.status}`
    throw new InfrastructureError(cause === null ? exit : `${exit}: the sast step has no network (${cause}) and no cached p/default rules at ${cache}; run it once online`)
  }
  if (cause === null && !cached) await cacheRules(cache, fetchRules, write)
  const report = JSON.parse(result.stdout)
  return offlineRun ? registryRuleIds(report, cachedRuleIds(read(cache), cache)) : report
}

async function main(argv) {
  const reportAt = argv.indexOf('--report')
  const filesAt = argv.indexOf('--files')
  const files = filesAt >= 0 ? argv.slice(filesAt + 1) : null
  if (files && files.length === 0) {
    console.log('semgrep: no files to scan.')
    return 0
  }
  let report
  try {
    report = reportAt >= 0 ? JSON.parse(readFileSync(argv[reportAt + 1], 'utf8')) : await runSemgrep(files ? semgrepFileArgs(files) : semgrepArgs)
  } catch (error) {
    if (!(error instanceof InfrastructureError)) throw error
    console.error(`${infrastructureProblemPrefix} ${error.message}`)
    return infrastructureExitCode
  }
  const policy = JSON.parse(readFileSync(new URL('../config/semgrep-policy.json', import.meta.url), 'utf8'))
  const problems = semgrepProblems(report, policy, { stale: files === null })
  for (const line of problems) console.error(line)
  const tolerated = (report.errors ?? []).filter((error) => (policy.toleratedErrors ?? []).some((entry) => tolerates(entry, error))).length
  console.log(`semgrep: ${files ? `${files.length} files, ` : ''}${(report.results ?? []).length} findings, ${policy.suppressions.length} suppressions, ${tolerated} tolerated scan errors, ${problems.length} problems.`)
  if (problems.length === 0) return 0
  // A timeout is the scanner starving, not the change: a code of its own, unless a real problem is also listed.
  return problems.every((line) => line.startsWith(infrastructureProblemPrefix)) ? infrastructureExitCode : 1
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))
