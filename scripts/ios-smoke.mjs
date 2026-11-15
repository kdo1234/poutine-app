#!/usr/bin/env node
// iOS simulator smoke: build the simulator app, then simctl boot → install → launch → screenshot.
// On iPhone simulators it then runs the AppUITests Settings flick test (the U5 "Settings goes
// blank when flick-scrolled" repro: open Settings, two fast flicks) and saves
// settings-after-flick.png next to the launch screenshot.
//
//   npm run mobile:simulator:smoke                       build + run on "iPhone 17 Pro"
//   node scripts/ios-smoke.mjs --device "iPad Pro 13-inch (M5)" --no-build
//   node scripts/ios-smoke.mjs --udid <UDID> --screenshot out.png --wait 8000
//   node scripts/ios-smoke.mjs --dry-run                 print the plan, run nothing
//   node scripts/ios-smoke.mjs --no-settings-flick       skip the Settings flick UI test
//
// Env fallbacks: POUTINE_SIMULATOR_DEVICE, POUTINE_SIMULATOR_UDID, POUTINE_SIMULATOR_BUNDLE_ID,
// POUTINE_SIMULATOR_LAUNCH_WAIT_MS. Simulator only — never a physical device.
import { spawnSync } from 'node:child_process'
import { xcrunBin } from './lib/systemBins.mjs'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runWithTimeout, stepTimeoutsMs, xctestTimeoutArgs } from './lib/runWithTimeout.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function parseIosSmokeArgs(argv, env) {
  const value = (flag) => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const wait = Number(value('--wait') ?? env.POUTINE_SIMULATOR_LAUNCH_WAIT_MS ?? 5000)
  return {
    device: value('--device') ?? env.POUTINE_SIMULATOR_DEVICE ?? 'iPhone 17 Pro',
    udid: value('--udid') ?? env.POUTINE_SIMULATOR_UDID ?? null,
    bundleId: value('--bundle-id') ?? env.POUTINE_SIMULATOR_BUNDLE_ID ?? 'app.poutine.mobile',
    appPath: resolve(repoRoot, value('--app') ?? 'ios/App/DerivedData/simulator-build-check/Build/Products/Debug-iphonesimulator/App.app'),
    screenshot: resolve(repoRoot, value('--screenshot') ?? 'test-results/ios-smoke/launch.png'),
    launchWaitMs: Number.isFinite(wait) && wait >= 0 ? wait : 5000,
    build: !argv.includes('--no-build'),
    dryRun: argv.includes('--dry-run'),
    settingsFlick: !argv.includes('--no-settings-flick'),
  }
}

/** Finds an available simulator in `xcrun simctl list devices --json` output. */
export function pickSimulator(simctlJson, { device, udid }) {
  const all = Object.values(simctlJson.devices ?? {}).flat().filter((candidate) => candidate.isAvailable)
  const match = udid ? all.find((candidate) => candidate.udid === udid) : all.find((candidate) => candidate.name === device)
  if (!match) {
    throw new Error(udid
      ? `No available simulator with udid ${udid}.`
      : `No available simulator named "${device}". Pass --device/--udid (or POUTINE_SIMULATOR_DEVICE) to choose another.`)
  }
  return { name: match.name, udid: match.udid, booted: match.state === 'Booted' }
}

/**
 * The ordered steps; `wait` is a pseudo-command handled by the runner. Every real step
 * carries a hard wall-clock `timeoutMs` (scripts/lib/runWithTimeout.mjs).
 */
export function iosSmokePlan(options, simulator) {
  const simctl = (...args) => ({ command: 'xcrun', args: ['simctl', ...args], timeoutMs: stepTimeoutsMs.simctlQuick })
  return [
    ...(options.build ? [{ command: 'npm', args: ['run', 'mobile:simulator:build:check'], timeoutMs: stepTimeoutsMs.mobileSync + stepTimeoutsMs.xcodebuildBuild }] : []),
    ...(simulator.booted ? [] : [{ ...simctl('boot', simulator.udid), timeoutMs: stepTimeoutsMs.simctlBoot }]),
    { ...simctl('bootstatus', simulator.udid, '-b'), timeoutMs: stepTimeoutsMs.simctlBootstatus },
    simctl('install', simulator.udid, options.appPath),
    simctl('launch', '--terminate-running-process', simulator.udid, options.bundleId),
    { command: 'wait', args: [String(options.launchWaitMs)] },
    simctl('io', simulator.udid, 'screenshot', options.screenshot),
    ...(options.settingsFlick && /iPhone/u.test(simulator.name) ? [settingsFlickStep(options, simulator)] : []),
  ]
}

/** simctl cannot inject touches, so the flick runs as an XCUITest; the runner writes the PNG. */
function settingsFlickStep(options, simulator) {
  return {
    command: 'xcodebuild',
    args: [
      'test', '-project', 'ios/App/App/App.xcodeproj', '-scheme', 'AppUITests', '-configuration', 'Debug',
      '-destination', `platform=iOS Simulator,id=${simulator.udid}`,
      '-derivedDataPath', 'ios/App/DerivedData/simulator-ui-tests',
      '-only-testing', 'AppUITests/AppUITests/testIPhoneSettingsStaysRenderedAfterFastFlicks',
      ...xctestTimeoutArgs,
    ],
    timeoutMs: stepTimeoutsMs.xcodebuildTest,
    // xcodebuild forwards TEST_RUNNER_-prefixed variables (prefix removed) to the test runner.
    env: { TEST_RUNNER_POUTINE_UI_TEST_SCREENSHOT_DIR: dirname(options.screenshot) },
  }
}

async function runStep(step) {
  if (step.command === 'wait') {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Number(step.args[0])))
    return
  }
  const commandLine = [step.command, ...step.args].join(' ')
  const result = await runWithTimeout(step.command, step.args, { cwd: repoRoot, timeoutMs: step.timeoutMs, label: commandLine, env: { ...process.env, ...step.env } })
  if (result.timedOut) throw new Error(`${commandLine} timed out (hard limit ${Math.round(result.durationMs / 1000)} s)`)
  if (result.status !== 0) throw new Error(`${commandLine} failed with ${result.status ?? result.signal}`)
}

async function main() {
  const options = parseIosSmokeArgs(process.argv.slice(2), process.env)
  const simulator = options.dryRun && options.udid
    ? { name: options.device, udid: options.udid, booted: false }
    : pickSimulator(JSON.parse(spawnSync(xcrunBin, ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8', timeout: 60_000 }).stdout || '{}'), options)
  const plan = iosSmokePlan(options, simulator)
  if (options.dryRun) {
    for (const step of plan) console.log([step.command, ...step.args].join(' '))
    return
  }
  mkdirSync(dirname(options.screenshot), { recursive: true })
  for (const step of plan) await runStep(step)
  const flicked = plan.some((step) => step.command === 'xcodebuild')
  console.log(`iOS smoke passed on ${simulator.name} (${simulator.udid}). Screenshot: ${options.screenshot}`
    + (flicked ? `; Settings after two fast flicks: ${resolve(dirname(options.screenshot), 'settings-after-flick.png')}` : ''))
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
