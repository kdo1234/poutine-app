import { describe, expect, it } from 'vitest'
import { nonBlinkingCursorSteps, parseUiTestArgs, simulatorPlatform, uiTestPlan } from './mobile-simulator-ui-test.mjs'

describe('mobile-simulator-ui-test', () => {
  it('boots the simulator and waits for bootstatus before xcodebuild test, with test timeouts on', () => {
    const plan = uiTestPlan({ name: 'iPhone 17 Pro', udid: 'AAA', booted: false }, { onlyTesting: 'AppUITests/AppUITests/testA, AppUITests/AppUITests/testB' })
    expect(plan.map((step) => [step.command, ...step.args.slice(0, 3)].join(' '))).toEqual([
      'npm run mobile:sync',
      'xcrun simctl boot AAA',
      'xcrun simctl bootstatus AAA',
      'xcrun simctl spawn AAA',
      'xcodebuild test -project ios/App/App/App.xcodeproj',
    ])
    const test = plan.at(-1)
    expect(test.args.join(' ')).toContain('-destination platform=iOS Simulator,id=AAA')
    expect(test.args.join(' ')).toContain('-test-timeouts-enabled YES -default-test-execution-time-allowance 300 -maximum-test-execution-time-allowance 600')
    // A failing test must not stall the run in xcodebuild's automatic `simctl diagnose` (up to 10 min).
    expect(test.args.join(' ')).toContain('-collect-test-diagnostics never')
    expect(test.args.join(' ')).toContain('-only-testing AppUITests/AppUITests/testA -only-testing AppUITests/AppUITests/testB')
    expect(plan[2].args).toEqual(['simctl', 'bootstatus', 'AAA', '-b'])
    for (const step of plan) expect(step.timeoutMs).toBeGreaterThan(0)
  })

  it('skips the boot for an already booted simulator but still waits for bootstatus', () => {
    const plan = uiTestPlan({ name: 'iPhone 17 Pro', udid: 'BBB', booted: true }, { onlyTesting: 'AppUITests/QuickCaptureUITests' })
    expect(plan.map((step) => step.args[1] ?? step.command)).toEqual(['mobile:sync', 'bootstatus', 'spawn', '-project'])
  })

  it('settles a fresh device before the runner launches: shut down if booted, erase, boot, bootstatus', () => {
    const steps = (booted) => uiTestPlan({ name: 'iPad', udid: 'PAD', booted }, parseUiTestArgs(['--fresh-device', '--no-sync', '--only-testing', 'AppUITests/QuickCaptureUITests'])).map((step) => step.args[1] ?? step.command)
    expect(steps(true)).toEqual(['shutdown', 'erase', 'boot', 'bootstatus', 'spawn', '-project'])
    expect(steps(false)).toEqual(['erase', 'boot', 'bootstatus', 'spawn', '-project'])
    expect(uiTestPlan({ name: 'iPad', udid: 'PAD', booted: false }, parseUiTestArgs(['--fresh-device', '--build-only'])).map((step) => step.args[1] ?? step.command)).not.toContain('erase')
  })

  it('erases a fresh device before every xcodebuild test run, so no run installs over an installed Poutine (iOS 27.0 App Intents purge crash)', () => {
    const kinds = (args) => uiTestPlan({ name: 'iPhone', udid: 'P', booted: true }, parseUiTestArgs(['--fresh-device', '--no-sync', ...args])).map((step) => step.args[1] ?? step.command)
    const split = kinds(['--only-testing', 'AppUITests/HardwareKeyCommandsUITests,AppUITests/AgentWalkUITests'])
    expect(split).toEqual(['shutdown', 'erase', 'boot', 'bootstatus', 'spawn', '-project', 'shutdown', 'erase', 'boot', 'bootstatus', 'spawn', '-project'])
    for (const plan of [split, kinds([]), kinds(['--without-building', '--only-testing', 'AppUITests/QuickCaptureUITests'])]) {
      const runs = plan.flatMap((kind, index) => (kind === '-project' ? [index] : []))
      runs.forEach((run, n) => expect(plan.slice(n ? runs[n - 1] : 0, run)).toContain('erase'))
    }
  })

  it('reboots the simulator without erasing before HardwareKeyCommandsUITests', () => {
    const steps = (booted, only) => uiTestPlan({ name: 'iPad', udid: 'PAD', booted }, parseUiTestArgs(['--only-testing', only])).map((step) => step.args[1] ?? step.command)
    expect(steps(true, 'AppUITests/HardwareKeyCommandsUITests')).toEqual(['mobile:sync', 'shutdown', 'boot', 'bootstatus', 'spawn', '-project'])
    expect(steps(false, 'AppUITests/HardwareKeyCommandsUITests/testX')).toEqual(['mobile:sync', 'boot', 'bootstatus', 'spawn', '-project'])
    expect(steps(true, 'AppUITests/QuickCaptureUITests')).toEqual(['mobile:sync', 'bootstatus', 'spawn', '-project'])
  })

  it('splits a run that includes HardwareKeyCommandsUITests: reboot, that suite alone, then the rest skipping it', () => {
    const plan = (args, booted = true) => uiTestPlan({ name: 'iPad', udid: 'PAD', booted }, parseUiTestArgs(['--no-sync', ...args]))
    const kinds = (steps) => steps.map((step) => step.args[1] ?? step.command)
    const whole = plan(['--result-bundle', 'out/r.xcresult'])
    expect(kinds(whole)).toEqual(['shutdown', 'boot', 'bootstatus', 'spawn', '-project', '-project', 'merge'])
    const [hardware, rest, merge] = whole.slice(-3)
    // The halves merge into the bundle the caller named, and the merge still runs when the rest failed.
    expect(merge.args).toEqual(['xcresulttool', 'merge', 'out/r-hardware.xcresult', 'out/r-rest.xcresult', '--output-path', 'out/r.xcresult'])
    expect(merge.continueOnFailure).toBe(true)
    expect(rest.continueOnFailure).toBe(true)
    expect(hardware.args).toContain('AppUITests/HardwareKeyCommandsUITests')
    expect(hardware.args).not.toContain('-skip-testing')
    expect(hardware.continueOnFailure).toBe(true)
    expect(hardware.args).toContain('out/r-hardware.xcresult')
    expect(rest.args.join(' ')).toContain('-skip-testing AppUITests/HardwareKeyCommandsUITests')
    expect(rest.args).not.toContain('-only-testing')
    expect(rest.args).toContain('out/r-rest.xcresult')

    const mixed = plan(['--only-testing', 'AppUITests/QuickCaptureUITests,AppUITests/HardwareKeyCommandsUITests'])
    const [mixedHardware, mixedRest] = mixed.slice(-2)
    expect(mixedRest.continueOnFailure).toBeUndefined()
    expect(mixedHardware.args.filter((arg) => arg.startsWith('AppUITests/'))).toEqual(['AppUITests/HardwareKeyCommandsUITests'])
    expect(mixedRest.args.join(' ')).toContain('-only-testing AppUITests/QuickCaptureUITests -skip-testing AppUITests/HardwareKeyCommandsUITests')

    expect(kinds(plan(['--only-testing', 'AppUITests/HardwareKeyCommandsUITests']))).toEqual(['shutdown', 'boot', 'bootstatus', 'spawn', '-project'])
    expect(kinds(plan(['--scheme', 'PoutineWatchUITests']))).toEqual(['bootstatus', 'spawn', '-project'])
    expect(kinds(plan(['--build-only']))).toEqual(['-project'])
  })

  it('builds for testing without booting, then tests without building into a result bundle', () => {
    const phone = { name: 'iPhone 18 Pro Max', udid: 'PPP', booted: false }
    const build = uiTestPlan(phone, parseUiTestArgs(['--build-only']))
    expect(build.map((step) => step.args[1] ?? step.command)).toEqual(['mobile:sync', '-project'])
    expect(build[1].args[0]).toBe('build-for-testing')
    expect(build[1].args).not.toContain('-test-timeouts-enabled')

    const run = uiTestPlan({ ...phone, booted: true }, parseUiTestArgs([
      '--without-building', '--only-testing', 'AppUITests/AccessibilityAuditUITests',
      '--result-bundle', 'out/a11y.xcresult', '--test-env', 'POUTINE_UI_TEST_SCREENSHOT_DIR=/tmp/shots', '--test-env', 'FLAG=a=b',
    ]))
    expect(run.map((step) => step.args[1] ?? step.command)).toEqual(['bootstatus', 'spawn', '-project'])
    const test = run.at(-1)
    expect(test.args[0]).toBe('test-without-building')
    expect(test.args.join(' ')).toContain('-resultBundlePath out/a11y.xcresult')
    expect(test.args.join(' ')).toContain('-collect-test-diagnostics never')
    expect(test.args.join(' ')).toContain('-maximum-test-execution-time-allowance 600')
    const long = uiTestPlan({ ...phone, booted: true }, parseUiTestArgs(['--without-building', '--max-test-time', '1500'])).at(-1)
    expect(long.args.join(' ')).toContain('-default-test-execution-time-allowance 300 -maximum-test-execution-time-allowance 1500')
    expect(test.env).toMatchObject({ TEST_RUNNER_POUTINE_UI_TEST_SCREENSHOT_DIR: '/tmp/shots', TEST_RUNNER_FLAG: 'a=b', POUTINE_SKIP_XCODE_WEB_BUNDLE: '1' })
  })

  it('targets a watchOS simulator with the Watch UI test scheme', () => {
    const simctl = { devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-27-0': [{ udid: 'PPP' }],
      'com.apple.CoreSimulator.SimRuntime.watchOS-27-0': [{ udid: 'WWW' }],
    } }
    expect(simulatorPlatform(simctl, 'PPP')).toBe('iOS Simulator')
    expect(simulatorPlatform(simctl, 'WWW')).toBe('watchOS Simulator')
    const options = parseUiTestArgs(['--scheme', 'PoutineWatchUITests', '--no-sync', '--udid', 'WWW'], { POUTINE_SIMULATOR_UDID: 'ignored' })
    expect(options).toMatchObject({ udid: 'WWW', scheme: 'PoutineWatchUITests', sync: false, action: 'test' })
    const plan = uiTestPlan({ name: 'Apple Watch', udid: 'WWW', booted: true, platform: 'watchOS Simulator' }, options)
    expect(plan.at(-1).args.join(' ')).toContain('-scheme PoutineWatchUITests -configuration Debug -destination platform=watchOS Simulator,id=WWW')
    expect(plan.map((step) => step.args[1] ?? step.command)).not.toContain('spawn')
  })

  it('turns on Prefer Non-Blinking Cursor on a booted iOS simulator before the tests, so a stale cursor blink never stalls XCTest', () => {
    expect(nonBlinkingCursorSteps({ udid: 'PAD' }).map((step) => step.args)).toEqual([
      ['simctl', 'spawn', 'PAD', 'defaults', 'write', 'com.apple.Accessibility', 'PrefersNonBlinkingCursorIndicator', '-bool', 'true'],
    ])
    expect(nonBlinkingCursorSteps({ udid: 'WWW', platform: 'watchOS Simulator' })).toEqual([])
    const plan = uiTestPlan({ name: 'iPad', udid: 'PAD', booted: false }, parseUiTestArgs(['--no-sync', '--fresh-device', '--only-testing', 'AppUITests/IPadUsabilityTourUITests']))
    const kinds = plan.map((step) => step.args[1] ?? step.command)
    expect(kinds.indexOf('spawn')).toBe(kinds.indexOf('bootstatus') + 1)
    expect(kinds.indexOf('spawn')).toBeLessThan(kinds.indexOf('-project'))
  })
})
