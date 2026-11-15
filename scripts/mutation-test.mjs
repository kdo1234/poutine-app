#!/usr/bin/env node
// `npm run test:mutation` — StrykerJS mutation testing on the critical modules, one module at a time.
//
//   npm run test:mutation                         every module (manual; not part of `npm run ci`)
//   npm run test:mutation -- --only merge,fsrs    just those modules
//   npm run test:mutation -- --list               print the modules, their files and thresholds
//   npm run test:mutation -- --full               ignore the incremental baseline (re-test every mutant)
//
// Each module runs Stryker (stryker.config.mjs) with a hard wall-clock limit, in incremental
// mode (reports/mutation/<module>/incremental.json), so a re-run only re-tests mutants whose
// code or tests changed. A module fails when its mutation score is below its threshold
// (scripts/mutation/modules.mjs) or Stryker times out; the run exits non-zero if any failed.
import { execFileSync } from 'node:child_process'
import { sysctlBin } from './lib/systemBins.mjs'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mutationModules } from './mutation/modules.mjs'
import { formatDuration, runWithTimeout } from './lib/runWithTimeout.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const args = { only: null, list: false, full: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--list') args.list = true
    else if (arg === '--full') args.full = true
    else if (arg === '--only') args.only = argv[++i]?.split(',').map((id) => id.trim()).filter(Boolean) ?? []
    else if (arg.startsWith('--only=')) args.only = arg.slice('--only='.length).split(',').map((id) => id.trim()).filter(Boolean)
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return args
}

/** Mutation score (killed + timeout over all valid mutants, ignored excluded) from Stryker's JSON report. */
export function scoreFromReport(report) {
  const counts = { Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0, Ignored: 0, CompileError: 0, RuntimeError: 0 }
  for (const file of Object.values(report.files ?? {})) {
    for (const mutant of file.mutants ?? []) counts[mutant.status] = (counts[mutant.status] ?? 0) + 1
  }
  const detected = counts.Killed + counts.Timeout
  const valid = detected + counts.Survived + counts.NoCoverage
  return { ...counts, score: valid === 0 ? 100 : (detected / valid) * 100 }
}

/**
 * Test files of the module that ran no test in Stryker's dry run. Stryker still reports
 * "Initial test run succeeded" when a whole file fails to load in its sandbox (it once
 * could not serve a wasm asset there), and every mutant only that file covers then
 * shows as "no coverage". Such a run must fail, not report a misleading score.
 */
export function testFilesWithoutTests(module, report) {
  const ran = new Set(Object.entries(report.testFiles ?? {})
    .filter(([, file]) => (file.tests ?? []).length > 0)
    .map(([path]) => path.replace(/\\/gu, '/')))
  return module.tests.filter((path) => !ran.has(path))
}

/** 1-minute load average (macOS `vm.loadavg`), or null when it cannot be read. */
function oneMinuteLoad() {
  try {
    const match = /[\d.]+/u.exec(execFileSync(sysctlBin, ['-n', 'vm.loadavg'], { encoding: 'utf8' }))
    return match ? Number(match[0]) : null
  } catch {
    // best-effort: a load average that cannot be read is unknown
    return null
  }
}

/** Waits (at most `maxWaitMs`) while the machine is busier than `maxLoad`, so a run never piles onto other work. */
async function waitForQuietMachine(maxLoad = Number(process.env.POUTINE_MUTATION_MAX_LOAD ?? 12), maxWaitMs = Number(process.env.POUTINE_MUTATION_MAX_WAIT_MINUTES ?? 10) * 60_000) {
  const started = Date.now()
  for (let load = oneMinuteLoad(); load !== null && load > maxLoad; load = oneMinuteLoad()) {
    if (Date.now() - started > maxWaitMs) {
      console.log(`[mutation] load ${load} still above ${maxLoad} after ${formatDuration(maxWaitMs)}; running anyway`)
      return
    }
    console.log(`[mutation] load ${load} above ${maxLoad}; waiting`)
    await sleep(30_000)
  }
}

async function runModule(module, { full }) {
  await waitForQuietMachine()
  const reportPath = resolve(repoRoot, `reports/mutation/${module.id}/mutation.json`)
  rmSync(reportPath, { force: true })
  // Low priority: the run shares the machine with the owner's work.
  const args = ['-n', '15', 'npx', 'stryker', 'run', 'stryker.config.mjs']
  if (full) args.push('--force')
  const result = await runWithTimeout('nice', args, {
    cwd: repoRoot,
    label: `stryker (${module.id})`,
    timeoutMs: module.timeoutMinutes * 60_000,
    env: {
      ...process.env,
      POUTINE_MUTATION_MODULE: module.id,
      // Property tests (if a module lists one) replay one fixed seed, so a score never depends on luck.
      POUTINE_PROP_SEED: process.env.POUTINE_PROP_SEED ?? '20260929',
    },
  })
  // Stryker removes its sandbox on success; make sure a killed or timed-out run leaves none behind either.
  rmSync(resolve(repoRoot, `.stryker-tmp/${module.id}`), { recursive: true, force: true })
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null
  const score = report ? scoreFromReport(report) : null
  const missingTestFiles = report ? testFilesWithoutTests(module, report) : []
  const ok = result.status === 0 && !result.timedOut && score !== null && missingTestFiles.length === 0 && score.score >= module.threshold
  return { module, result, score, missingTestFiles, ok }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const selected = args.only ? args.only.map((id) => {
    const found = mutationModules.find((module) => module.id === id)
    if (!found) throw new Error(`Unknown mutation module "${id}". Known: ${mutationModules.map((module) => module.id).join(', ')}`)
    return found
  }) : mutationModules
  if (args.list) {
    for (const module of selected) {
      console.log(`${module.id} (break < ${module.threshold}%, limit ${module.timeoutMinutes} min): ${module.title}`)
      console.log(`  mutate: ${module.mutate.join(' ')}`)
      console.log(`  tests:  ${module.tests.join(' ')}`)
    }
    return
  }
  const outcomes = []
  for (const module of selected) {
    console.log(`\n=== mutation: ${module.id} — ${module.title}`)
    outcomes.push(await runModule(module, args))
  }
  console.log('\nMutation summary')
  for (const { module, result, score, missingTestFiles, ok } of outcomes) {
    const detail = result.timedOut
      ? `timed out after ${formatDuration(result.durationMs)}`
      : missingTestFiles.length > 0
        ? `no tests ran from ${missingTestFiles.join(', ')} (failed to load in the Stryker sandbox?)`
        : score
        ? `${score.score.toFixed(1)}% (killed ${score.Killed}, timeout ${score.Timeout}, survived ${score.Survived}, no coverage ${score.NoCoverage}, ignored ${score.Ignored}) — break < ${module.threshold}%`
        : `no report (stryker exited ${result.status})`
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${module.id}: ${detail} in ${formatDuration(result.durationMs)}`)
  }
  if (outcomes.some((outcome) => !outcome.ok)) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
