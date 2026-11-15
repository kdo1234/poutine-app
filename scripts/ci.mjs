#!/usr/bin/env node
// Local CI: the same steps .github/workflows/ci.yml runs on macOS, runnable on a dev Mac.
//
//   npm run ci                         every step, keep going, summary at the end
//   npm run ci -- --only lint,unit     just those steps
//   npm run ci -- --skip swift,e2e     everything else
//   npm run ci -- --fail-fast          stop at the first failing step
//   npm run ci -- --list               print the steps and their commands
//
// The workflow runs one `node scripts/ci.mjs --only <step> --fail-fast` per job step, so
// the two cannot drift (scripts/ci.test.mjs checks that).
import { spawn, spawnSync } from 'node:child_process'
import { shBin } from './lib/systemBins.mjs'
import { killProcessGroup, signalProcessGroup, stopProcessGroup } from './lib/runWithTimeout.mjs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { argValue } from './lib/scriptBasics.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const ciSteps = [
  {
    id: 'typecheck',
    // tsconfig.json references the app, Electron, Playwright and Electron e2e projects, so the gate's tsc -b checks them too.
    title: 'TypeScript (app, Electron, Playwright, Electron e2e)',
    commands: [['npx', ['tsc', '-b']]],
  },
  {
    id: 'lint',
    title: 'ESLint (fast + type-checked strict)',
    commands: [['npm', ['run', 'lint']], ['npm', ['run', 'lint:typechecked:strict']]],
  },
  {
    id: 'repo-checks',
    title: 'Generated artifacts, architecture principles, fixture names, prose, doc links, dependency policy, no-compat, dependency audit, popover geometry, native logging',
    commands: [
      ['npm', ['run', 'generated:check']],
      ['npm', ['run', 'principles:check']],
      ['npm', ['run', 'fixture-names:check']],
      ['npm', ['run', 'prose:check']],
      ['npm', ['run', 'docs:links:check']],
      ['npm', ['run', 'dependency-policy:check']],
      ['npm', ['run', 'no-compat:check']],
      ['npm', ['run', 'deps:audit']],
      ['npm', ['run', 'popover-geometry:check']],
      ['npm', ['run', 'native-logging:check-final']],
    ],
  },
  {
    id: 'security',
    title: 'Dependency advisories: osv-scanner over every lockfile (osv-scanner.toml ignores only advisories that cannot reach Poutine)',
    requires: 'osv-scanner',
    commands: [['npm', ['run', 'security:sca']]],
  },
  {
    id: 'sast',
    title: 'Static analysis: Semgrep p/default, every finding triaged in config/semgrep-policy.json (scripts/semgrep-check.mjs)',
    requires: 'semgrep',
    commands: [['npm', ['run', 'security:sast:check']]],
  },
  {
    id: 'secrets',
    title: 'Secrets: gitleaks over the whole git history, allowlists in .gitleaks.toml (scripts/gitleaks-check.mjs)',
    requires: 'gitleaks',
    commands: [['npm', ['run', 'security:secrets:check']]],
  },
  {
    id: 'runtime',
    title: 'python3, git daemon, the sandbox helper, the pinned CPython, and PoutineLanSyncHelper',
    commands: [['node', ['scripts/ci-provide.mjs']]],
  },
  {
    id: 'unit',
    title: 'Vitest (app-shell render smoke first, then the full run, including the sandbox escape + real Python sidecar tests)',
    // The smoke is the first test in src/tests/app-shell.test.tsx. Running it before the
    // rest of the suite makes a shell crash fail in seconds instead of after the slow UI files.
    commands: [
      ['npx', ['vitest', 'run', 'src/tests/app-shell.test.tsx', '-t', 'renders the shell$', '--bail', '1']],
      ['npx', ['vitest', 'run']],
    ],
  },
  {
    id: 'python',
    title: 'Sandbox sidecar pytest',
    requires: 'uv',
    commands: [['npm', ['run', 'test:sandbox:py']]],
  },
  {
    id: 'swift',
    title: 'swiftformat + swiftlint + SwiftPM package tests',
    requires: 'swift',
    commands: [['npm', ['run', 'swift:test']]],
  },
  {
    id: 'e2e',
    title: 'Electron CDP e2e (tests/electron)',
    commands: [['npm', ['run', 'test:e2e:electron']]],
  },
  {
    id: 'mobile-layout',
    title: 'Mobile layout (mobile bundle in Playwright WebKit at iPhone/iPad viewports, faked native bridge)',
    commands: [['npm', ['run', 'test:e2e:mobile']]],
  },
]

const stepIds = new Set(ciSteps.map((step) => step.id))

function idList(value) {
  const ids = (value ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  for (const id of ids) {
    if (!stepIds.has(id)) throw new Error(`Unknown CI step "${id}". Steps: ${[...stepIds].join(', ')}`)
  }
  return ids
}

export function parseCiArgs(argv) {
  const value = (flag) => argValue(argv, flag)
  return {
    only: idList(value('--only')),
    onlyRequested: argv.includes('--only'),
    skip: idList(value('--skip')),
    failFast: argv.includes('--fail-fast'),
    list: argv.includes('--list'),
  }
}

export function selectCiSteps(options) {
  if (options.onlyRequested && options.only.length === 0) return []
  return ciSteps.filter((step) => (options.only.length === 0 || options.only.includes(step.id)) && !options.skip.includes(step.id))
}

function commandExists(command) {
  return spawnSync(shBin, ['-c', `command -v ${command}`], { stdio: 'ignore' }).status === 0
}

// Each command runs in its own process group. When it exits, or ci is interrupted, the whole
// group is killed: a dev server, browser or app a step started can never outlive the step
// (a vite server and WebKit processes left by an interrupted mobile run kept ~2,000 window
// surfaces alive, a step towards the WindowServer abort that ended the session).
const liveGroups = new Set()

function forwardInterrupt(signal) {
  for (const pid of liveGroups) signalProcessGroup(pid, signal)
  setTimeout(() => {
    for (const pid of liveGroups) killProcessGroup(pid)
    process.exit(130)
  }, 10_000).unref()
}

let interruptsForwarded = false
function forwardInterrupts() {
  if (interruptsForwarded) return
  interruptsForwarded = true
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => forwardInterrupt(signal))
}

function runCommand(command, args) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd: repoRoot, stdio: 'inherit', detached: true, env: { ...process.env, CI: process.env.CI ?? '1' } })
    liveGroups.add(child.pid)
    child.on('error', (error) => {
      liveGroups.delete(child.pid)
      resolvePromise({ error })
    })
    child.on('exit', (status, signal) => {
      // Anything the command left behind in its group goes with it.
      stopProcessGroup(child.pid, 2000)
      liveGroups.delete(child.pid)
      resolvePromise({ status, signal })
    })
  })
}

export async function runStep(step) {
  if (step.requires && !commandExists(step.requires)) {
    return { ok: false, detail: `${step.requires} is not installed` }
  }
  forwardInterrupts()
  for (const [command, args] of step.commands) {
    console.log(`\n> ${command} ${args.join(' ')}`)
    const result = await runCommand(command, args)
    if (result.error) return { ok: false, detail: result.error.message }
    if (result.status !== 0) return { ok: false, detail: `${command} ${args.join(' ')} exited ${result.status ?? result.signal}` }
  }
  return { ok: true, detail: '' }
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(0)}s`
}

async function main() {
  const options = parseCiArgs(process.argv.slice(2))
  const steps = selectCiSteps(options)
  if (steps.length === 0) {
    console.error('ci: nothing ran')
    return 64
  }
  if (options.list) {
    for (const step of steps) console.log(`${step.id}: ${step.commands.map(([command, args]) => [command, ...args].join(' ')).join(' && ')}`)
    return 0
  }
  const results = []
  for (const step of steps) {
    console.log(`\n=== ci: ${step.id} — ${step.title}`)
    const started = Date.now()
    const result = await runStep(step)
    results.push({ id: step.id, ...result, ms: Date.now() - started })
    if (!result.ok && options.failFast) break
  }
  console.log('\n=== ci summary')
  for (const result of results) console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.id.padEnd(12)} ${formatSeconds(result.ms).padStart(5)}  ${result.detail}`)
  const skipped = steps.slice(results.length).map((step) => step.id)
  if (skipped.length > 0) console.log(`not run (fail-fast): ${skipped.join(', ')}`)
  return results.every((result) => result.ok) && skipped.length === 0 ? 0 : 1
}

if (import.meta.main) {
  try {
    process.exit(await main())
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(2)
  }
}
