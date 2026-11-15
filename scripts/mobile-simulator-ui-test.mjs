#!/usr/bin/env node
// XCUITest run on a simulator: mobile:sync, then boot + `bootstatus -b` the simulator
// explicitly, turn on Prefer Non-Blinking Cursor (iOS; nonBlinkingCursorSteps), then `xcodebuild test`
// with per-test execution-time allowances. Every step has
// a hard wall-clock limit (scripts/lib/runWithTimeout.mjs), so an app that never goes idle
// fails the run with a clear message instead of stalling it for half an hour.
//
//   npm run mobile:simulator:ui-test                               AppUITests on "iPhone 17 Pro"
//   node scripts/mobile-simulator-ui-test.mjs --udid <UDID> --only-testing AppUITests/QuickCaptureUITests
//   node scripts/mobile-simulator-ui-test.mjs --udid <WATCH> --scheme PoutineWatchUITests   (watchOS simulator)
//   --build-only           mobile:sync + `xcodebuild build-for-testing` (no simulator boot)
//   --without-building     `xcodebuild test-without-building` (after --build-only)
//   --no-sync              skip mobile:sync (the web bundle is already current)
//   --fresh-device         shut down and erase the simulator before each xcodebuild test run (see freshDeviceSteps)
//   --result-bundle PATH   write the .xcresult there
//   --test-env KEY=VALUE   pass KEY to the test runner (xcodebuild's TEST_RUNNER_ prefix; repeatable)
//   --max-test-time SECONDS  raise the per-test ceiling (default 600 s) for a long test such as the tour
//   (a run that includes HardwareKeyCommandsUITests reboots the simulator, or erases it with --fresh-device, runs that
//   suite alone, then the rest with -skip-testing, after a second erase with --fresh-device)
//   --dry-run              print the plan as JSON, run nothing
//
// Env fallbacks: POUTINE_SIMULATOR_DEVICE, POUTINE_SIMULATOR_UDID, POUTINE_SIMULATOR_ONLY_TESTING,
// POUTINE_SIMULATOR_SCHEME. Used by scripts/native-nightly.mjs for every XCUITest run.
import { spawnSync } from 'node:child_process'
import { xcrunBin } from './lib/systemBins.mjs'
import { pickSimulator } from './ios-smoke.mjs'
import { runOrExit, runWithTimeout, stepTimeoutsMs, xctestTimeoutArgs } from './lib/runWithTimeout.mjs'

export const derivedDataPath = 'ios/App/DerivedData/simulator-ui-tests'

export function parseUiTestArgs(argv, env = {}) {
  const value = (flag) => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const testEnv = {}
  argv.forEach((arg, index) => {
    if (arg !== '--test-env') return
    const [key, ...rest] = String(argv[index + 1] ?? '').split('=')
    if (key) testEnv[key] = rest.join('=')
  })
  return {
    device: value('--device') ?? env.POUTINE_SIMULATOR_DEVICE ?? 'iPhone 17 Pro',
    udid: value('--udid') ?? env.POUTINE_SIMULATOR_UDID ?? null,
    scheme: value('--scheme') ?? env.POUTINE_SIMULATOR_SCHEME ?? 'AppUITests',
    onlyTesting: value('--only-testing') ?? env.POUTINE_SIMULATOR_ONLY_TESTING ?? '',
    action: argv.includes('--build-only') ? 'build-for-testing' : argv.includes('--without-building') ? 'test-without-building' : 'test',
    sync: !argv.includes('--no-sync') && !argv.includes('--without-building'),
    freshDevice: argv.includes('--fresh-device'),
    resultBundlePath: value('--result-bundle') ?? null,
    testEnv,
    maxTestSeconds: Number(value('--max-test-time')) || null,
    dryRun: argv.includes('--dry-run'),
  }
}

/** 'watchOS Simulator' for a watch runtime, else 'iOS Simulator' (from `simctl list devices --json`). */
export function simulatorPlatform(simctlJson, udid) {
  for (const [runtime, devices] of Object.entries(simctlJson.devices ?? {})) {
    if (devices.some((device) => device.udid === udid)) return /watchOS/iu.test(runtime) ? 'watchOS Simulator' : 'iOS Simulator'
  }
  return 'iOS Simulator'
}

/**
 * The settle step before each xcodebuild test run of a --fresh-device run: an erased simulator (each
 * command returns once the device reaches its state; no fixed wait). xcodebuild installs the app at
 * the start of every test run, and in the iOS 27.0 simulator runtime (24A434; watchOS 27.0 alike) an install over an
 * installed Poutine (linkd logs `removed: ["app.poutine.mobile"]`, then "Purging Live App Entities
 * for uninstalled bundle") or an uninstall of it makes linkd purge the bundle's live App Intents
 * entities through AppIntentsLiveEntityService, which traps on an XPC entitlement check
 * (XPCPeerRequirement.hasEntitlement). linkd retries once about 10 s later and traps again, so the
 * crashes land inside the run's first tests and XCTest fails them with "Critical process
 * AppIntentsLiveEntityService crashed". On an erased device xcodebuild's install is a first install,
 * which purges nothing; a second test run in the same erase would install over the first one, so
 * uiTestPlan erases before every test run, the two runs of a HardwareKeyCommandsUITests split included.
 */
export function freshDeviceSteps(simulator) {
  return [
    ...(simulator.booted ? [{ command: 'xcrun', args: ['simctl', 'shutdown', simulator.udid], timeoutMs: stepTimeoutsMs.simctlBoot }] : []),
    { command: 'xcrun', args: ['simctl', 'erase', simulator.udid], timeoutMs: stepTimeoutsMs.simctlBoot },
  ]
}

/**
 * Turns on Accessibility ▸ Prefer Non-Blinking Cursor on a booted iOS simulator; the app reads it at launch
 * (AXPrefersNonBlinkingTextInsertionIndicator() is 1 after this write, 0 without it). In some runs UIKit's cursor blink
 * animation (UIStandardTextCursorView, key `_uitcvba`, repeats forever) stays in the web view after editing ends, and
 * XCTest then waits its 60 s idle timeout on every action (docs/testing-strategy.md "Known gaps").
 */
export function nonBlinkingCursorSteps(simulator) {
  if (simulator.platform === 'watchOS Simulator') return []
  return [{
    command: 'xcrun',
    args: ['simctl', 'spawn', simulator.udid, 'defaults', 'write', 'com.apple.Accessibility', 'PrefersNonBlinkingCursorIndicator', '-bool', 'true'],
    timeoutMs: stepTimeoutsMs.simctlBootstatus,
  }]
}

/**
 * HardwareKeyCommandsUITests must be the first app process of a simulator boot. On iOS 27 a second or
 * later app process in one boot, with the software keyboard up, has its chords taken by SpringBoard
 * (docs/testing-strategy.md "Known gaps"). A shutdown and boot without erase makes the run pass.
 */
export const firstProcessOfBootTests = /HardwareKeyCommandsUITests/u

const hardwareSuite = 'AppUITests/HardwareKeyCommandsUITests'

/** The identifiers of a run, split into the ones naming HardwareKeyCommandsUITests and the rest. */
function splitHardware(onlyTesting, scheme) {
  const all = onlyTesting.split(',').map((value) => value.trim()).filter(Boolean)
  if (scheme !== 'AppUITests') return { hardware: [], rest: all, includesHardware: false }
  const hardware = all.filter((value) => firstProcessOfBootTests.test(value))
  if (all.length === 0) return { hardware: [hardwareSuite], rest: [], includesHardware: true, restIsEverythingElse: true }
  return { hardware, rest: all.filter((value) => !hardware.includes(value)), includesHardware: hardware.length > 0 }
}

/** The ordered steps for `simulator` ({ name, udid, booted, platform? }). A run that includes
 * HardwareKeyCommandsUITests is split: reboot (an erase with --fresh-device), that suite alone, then the
 * rest with -skip-testing (after another erase with --fresh-device, see freshDeviceSteps); the first
 * test step has continueOnFailure so one run reports both results. */
export function uiTestPlan(simulator, { onlyTesting = '', scheme = 'AppUITests', action = 'test', sync = true, freshDevice = false, resultBundlePath = null, testEnv = {}, maxTestSeconds = null } = {}) {
  const testStep = (only, skip, bundlePath) => {
    const testArgs = [
      action,
      '-project',
      'ios/App/App/App.xcodeproj',
      '-scheme',
      scheme,
      '-configuration',
      'Debug',
      '-destination',
      `platform=${simulator.platform ?? 'iOS Simulator'},id=${simulator.udid}`,
      '-derivedDataPath',
      derivedDataPath,
    ]
    if (action !== 'build-for-testing') {
      const timeoutArgs = [...xctestTimeoutArgs]
      if (maxTestSeconds) timeoutArgs[timeoutArgs.indexOf('-maximum-test-execution-time-allowance') + 1] = String(maxTestSeconds)
      testArgs.push(...timeoutArgs)
    }
    if (bundlePath) testArgs.push('-resultBundlePath', bundlePath)
    for (const testIdentifier of only) testArgs.push('-only-testing', testIdentifier)
    for (const testIdentifier of skip) testArgs.push('-skip-testing', testIdentifier)
    const runnerEnv = Object.fromEntries(Object.entries(testEnv).map(([key, value]) => [`TEST_RUNNER_${key}`, String(value)]))
    return {
      command: 'xcodebuild',
      args: testArgs,
      timeoutMs: action === 'build-for-testing' ? stepTimeoutsMs.xcodebuildBuild : stepTimeoutsMs.xcodebuildTest,
      env: { POUTINE_SKIP_XCODE_WEB_BUNDLE: '1', ...runnerEnv },
    }
  }
  const needsSimulator = action !== 'build-for-testing'
  const erase = needsSimulator && freshDevice
  const split = needsSimulator ? splitHardware(onlyTesting, scheme) : { hardware: [], rest: onlyTesting.split(',').map((value) => value.trim()).filter(Boolean), includesHardware: false }
  const reboot = needsSimulator && !erase && split.includesHardware
  const runRest = split.rest.length > 0 || split.restIsEverythingElse
  const bundleFor = (suffix) => (resultBundlePath && split.includesHardware && runRest ? resultBundlePath.replace(/(\.xcresult)?$/u, `-${suffix}$1`) : resultBundlePath)
  // Two bundles, one result: the caller (the nightly) reads the bundle it named, so the halves merge into it, even
  // when the rest failed (that step continues on failure and the run still exits non-zero).
  const merge = resultBundlePath && split.includesHardware && runRest
    ? { command: 'xcrun', args: ['xcresulttool', 'merge', bundleFor('hardware'), bundleFor('rest'), '--output-path', resultBundlePath], timeoutMs: stepTimeoutsMs.simctlBoot, continueOnFailure: true }
    : null
  const shutdown = { command: 'xcrun', args: ['simctl', 'shutdown', simulator.udid], timeoutMs: stepTimeoutsMs.simctlBoot }
  const boot = { command: 'xcrun', args: ['simctl', 'boot', simulator.udid], timeoutMs: stepTimeoutsMs.simctlBoot }
  const bootstatus = { command: 'xcrun', args: ['simctl', 'bootstatus', simulator.udid, '-b'], timeoutMs: stepTimeoutsMs.simctlBootstatus }
  /** The steps that leave the simulator booted and settled for one xcodebuild test run. */
  const settle = (booted) => (needsSimulator
    ? [
        ...(erase ? freshDeviceSteps({ ...simulator, booted }) : []),
        ...(reboot && booted ? [shutdown] : []),
        ...(erase || reboot || !booted ? [boot] : []),
        bootstatus,
        ...nonBlinkingCursorSteps(simulator),
      ]
    : [])
  const tests = split.includesHardware
    ? [
        { ...testStep(split.hardware, [], bundleFor('hardware')), ...(runRest ? { continueOnFailure: true } : {}) },
        // The first run left Poutine installed: without an erase the rest's install would be an install over it.
        ...(runRest ? [...(erase ? settle(true) : []), { ...testStep(split.rest, [hardwareSuite], bundleFor('rest')), ...(merge ? { continueOnFailure: true } : {}) }] : []),
        ...(merge ? [merge] : []),
      ]
    : [testStep(split.rest, [], resultBundlePath)]
  return [
    ...(sync ? [{ command: 'npm', args: ['run', 'mobile:sync'], timeoutMs: stepTimeoutsMs.mobileSync }] : []),
    ...settle(simulator.booted),
    ...tests,
  ]
}

async function main() {
  const options = parseUiTestArgs(process.argv.slice(2), process.env)
  const list = spawnSync(xcrunBin, ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8', timeout: 60_000 })
  const simctlJson = JSON.parse(list.stdout || '{}')
  const simulator = pickSimulator(simctlJson, options)
  simulator.platform = simulatorPlatform(simctlJson, simulator.udid)
  const plan = uiTestPlan(simulator, options)
  if (options.dryRun) {
    console.log(JSON.stringify(plan, null, 2))
    return
  }
  let failed = 0
  for (const step of plan) {
    const options = {
      timeoutMs: step.timeoutMs,
      label: [step.command, ...step.args.slice(0, 2)].join(' '),
      env: { ...process.env, ...step.env },
    }
    if (!step.continueOnFailure) {
      await runOrExit(step.command, step.args, options)
      continue
    }
    const result = await runWithTimeout(step.command, step.args, options)
    if (result.timedOut || result.status !== 0) {
      failed = result.status || 1
      console.error(`[split] ${options.label} failed (${result.timedOut ? 'timed out' : `status ${result.status}`}); running the rest, the run still fails`)
    }
  }
  if (failed) process.exit(failed)
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
