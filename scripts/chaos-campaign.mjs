#!/usr/bin/env node
// The long, randomized chaos / fault-injection campaign (nightly): every chaos case
// of every suite with POUTINE_CHAOS_DEEP=1, i.e. its fixed regression seeds plus
// POUTINE_CHAOS_SEEDS fresh random seeds. `npm test` / `npm run ci` run only the
// fixed seeds. See docs/testing-strategy.md "Chaos and fault-injection tests".
//
//   npm run test:chaos                          every step, hard limit 120 min total
//   npm run test:chaos -- --only vitest,relay   just those steps
//   npm run test:chaos -- --seeds 5             fresh seeds per case (default: each suite's own)
//   npm run test:chaos -- --minutes 60          total hard limit
//   npm run test:chaos -- --list                print the steps
//
// Every step runs under scripts/lib/runWithTimeout.mjs (its own wall-clock limit,
// the process tree killed on expiry) and the whole campaign stops starting steps
// once the total limit is spent. A failure prints the seed and the
// POUTINE_CHAOS_SEED=<n> that replays it.
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runWithTimeout } from './lib/runWithTimeout.mjs'
import { swiftTestArgs } from './lib/swiftSelection.mjs'
import { argValue } from './lib/scriptBasics.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const minute = 60_000

export const chaosSteps = [
  {
    id: 'vitest',
    title: 'Vitest chaos cases (saves, disk faults, agent runs, clock skew, sleep/wake)',
    command: ['npx', ['vitest', 'run', '.chaos.test.']],
    timeoutMs: 30 * minute,
  },
  {
    id: 'lan',
    title: 'Two real LAN helper processes: network proxy faults, kill -9, SIGSTOP sleep, skewed clocks',
    command: ['swift', swiftTestArgs('mac/BluetoothSyncHelper', ['--filter', 'HelperChaosE2ETests'])],
    timeoutMs: 45 * minute,
  },
  {
    id: 'relay',
    title: 'Remote relay over smart-HTTP through the fault proxy',
    command: ['swift', swiftTestArgs('swift/PoutineGitCore', ['--filter', 'RemoteRelayChaosTests'])],
    timeoutMs: 20 * minute,
  },
  {
    id: 'capture',
    title: 'Capture outbox processing killed -9 at seeded points',
    command: ['swift', swiftTestArgs('ios/PoutineMobileCore', ['--filter', 'captureProcessingKilledAtSeededPoints'])],
    timeoutMs: 30 * minute,
  },
  {
    id: 'electron',
    title: 'Electron app: kill -9 while typing, killed git commit, read-only note',
    command: ['npx', ['playwright', 'test', '--config', 'playwright.electron.config.ts', 'tests/electron/save-faults.e2e.ts']],
    timeoutMs: 20 * minute,
  },
]

export function parseChaosArgs(argv) {
  const value = (flag) => argValue(argv, flag)
  const ids = new Set(chaosSteps.map((step) => step.id))
  const only = (value('--only') ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  for (const id of only) if (!ids.has(id)) throw new Error(`Unknown chaos step "${id}". Steps: ${[...ids].join(', ')}`)
  const seeds = value('--seeds')
  const minutes = Number(value('--minutes') ?? 120)
  return { only, seeds: seeds === undefined ? undefined : Number(seeds), minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 120, list: argv.includes('--list') }
}

async function main() {
  const options = parseChaosArgs(process.argv.slice(2))
  const steps = chaosSteps.filter((step) => options.only.length === 0 || options.only.includes(step.id))
  if (options.list) {
    for (const step of steps) console.log(`${step.id}: ${[step.command[0], ...step.command[1]].join(' ')}  (${step.timeoutMs / minute} min)`)
    return 0
  }
  const env = { ...process.env, POUTINE_CHAOS_DEEP: '1', ...(options.seeds !== undefined ? { POUTINE_CHAOS_SEEDS: String(options.seeds) } : {}) }
  const deadline = Date.now() + options.minutes * minute
  const results = []
  for (const step of steps) {
    const left = deadline - Date.now()
    if (left < minute) {
      results.push({ id: step.id, ok: false, detail: 'not run: the campaign time limit was spent' })
      continue
    }
    console.log(`\n=== chaos: ${step.id} — ${step.title}`)
    const [command, args] = step.command
    const result = await runWithTimeout(command, args, { cwd: repoRoot, env, timeoutMs: Math.min(step.timeoutMs, left), label: `chaos ${step.id}` })
    const ok = !result.timedOut && result.status === 0
    results.push({ id: step.id, ok, detail: result.timedOut ? 'timed out' : ok ? '' : `exited ${result.status ?? result.signal}`, ms: result.durationMs })
  }
  console.log('\n=== chaos summary')
  for (const result of results) console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.id.padEnd(9)} ${result.ms === undefined ? '' : `${Math.round(result.ms / 1000)}s`.padStart(6)}  ${result.detail}`)
  return results.every((result) => result.ok) ? 0 : 1
}

if (import.meta.main) {
  main().then((code) => process.exit(code), (error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(2)
  })
}
