import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { iosSmokePlan, parseIosSmokeArgs, pickSimulator } from './ios-smoke.mjs'

const simctlDevices = {
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [
      { name: 'iPhone 17 Pro', udid: 'AAA', state: 'Shutdown', isAvailable: true },
      { name: 'iPad Pro 13-inch (M5)', udid: 'BBB', state: 'Booted', isAvailable: true },
      { name: 'iPhone 17', udid: 'CCC', state: 'Shutdown', isAvailable: false },
    ],
  },
}

describe('ios-smoke', () => {
  it('parses flags with defaults', () => {
    expect(parseIosSmokeArgs([], {})).toEqual({
      device: 'iPhone 17 Pro',
      udid: null,
      bundleId: 'app.poutine.mobile',
      appPath: expect.stringMatching(/ios[/\\]App[/\\]DerivedData[/\\]simulator-build-check[/\\]Build[/\\]Products[/\\]Debug-iphonesimulator[/\\]App\.app$/u),
      screenshot: expect.stringMatching(/test-results[/\\]ios-smoke[/\\]launch\.png$/u),
      launchWaitMs: 5000,
      build: true,
      dryRun: false,
      settingsFlick: true,
    })
    const parsed = parseIosSmokeArgs(['--device', 'iPad Pro 13-inch (M5)', '--no-build', '--dry-run', '--wait', '8000', '--screenshot', '/tmp/x.png'], { POUTINE_SIMULATOR_BUNDLE_ID: 'app.poutine.dev' })
    expect(parsed).toMatchObject({ device: 'iPad Pro 13-inch (M5)', build: false, dryRun: true, launchWaitMs: 8000, bundleId: 'app.poutine.dev' })
    expect(parsed.screenshot).toMatch(/[/\\]tmp[/\\]x\.png$/u)
  })

  it('picks an available simulator by name or udid and explains a miss', () => {
    expect(pickSimulator(simctlDevices, { device: 'iPhone 17 Pro' })).toMatchObject({ udid: 'AAA', booted: false })
    expect(pickSimulator(simctlDevices, { device: 'ignored', udid: 'BBB' })).toMatchObject({ name: 'iPad Pro 13-inch (M5)', booted: true })
    expect(() => pickSimulator(simctlDevices, { device: 'iPhone 17' })).toThrow(/No available simulator named "iPhone 17"/u)
  })

  it('plans build, boot, install, launch, screenshot and the Settings flick screenshot in order', () => {
    const options = parseIosSmokeArgs(['--screenshot', '/tmp/shot.png'], {})
    const plan = iosSmokePlan(options, { name: 'iPhone 17 Pro', udid: 'AAA', booted: false })
    expect(plan.map((step) => [step.command, ...step.args].join(' '))).toEqual([
      'npm run mobile:simulator:build:check',
      'xcrun simctl boot AAA',
      'xcrun simctl bootstatus AAA -b',
      `xcrun simctl install AAA ${options.appPath}`,
      'xcrun simctl launch --terminate-running-process AAA app.poutine.mobile',
      'wait 5000',
      `xcrun simctl io AAA screenshot ${options.screenshot}`,
      'xcodebuild test -project ios/App/App/App.xcodeproj -scheme AppUITests -configuration Debug -destination platform=iOS Simulator,id=AAA'
        + ' -derivedDataPath ios/App/DerivedData/simulator-ui-tests -only-testing AppUITests/AppUITests/testIPhoneSettingsStaysRenderedAfterFastFlicks'
        + ' -test-timeouts-enabled YES -default-test-execution-time-allowance 300 -maximum-test-execution-time-allowance 600 -collect-test-diagnostics never',
    ])
    // The UI test flicks Settings twice (the U5 blank-Settings repro) and writes
    // settings-after-flick.png next to the launch screenshot.
    expect(plan.at(-1)?.env).toEqual({ TEST_RUNNER_POUTINE_UI_TEST_SCREENSHOT_DIR: dirname(options.screenshot) })
  })

  it('gives every real step a hard wall-clock limit, so a hung xcodebuild/simctl fails fast', () => {
    const plan = iosSmokePlan(parseIosSmokeArgs([], {}), { name: 'iPhone 17 Pro', udid: 'AAA', booted: false })
    for (const step of plan.filter((candidate) => candidate.command !== 'wait')) {
      expect(step.timeoutMs, [step.command, ...step.args].join(' ')).toBeGreaterThan(0)
    }
  })

  it('runs the Settings flick step only on iPhone simulators, unless disabled', () => {
    const options = parseIosSmokeArgs(['--no-build'], {})
    expect(iosSmokePlan(options, { name: 'iPad Pro 13-inch (M5)', udid: 'BBB', booted: true }).some((step) => step.command === 'xcodebuild')).toBe(false)
    const disabled = parseIosSmokeArgs(['--no-build', '--no-settings-flick'], {})
    expect(disabled.settingsFlick).toBe(false)
    expect(iosSmokePlan(disabled, { name: 'iPhone 17 Pro', udid: 'AAA', booted: true }).some((step) => step.command === 'xcodebuild')).toBe(false)
  })

  it('skips the build and the boot when not needed', () => {
    const options = parseIosSmokeArgs(['--no-build'], {})
    const plan = iosSmokePlan(options, { name: 'iPad', udid: 'BBB', booted: true })
    expect(plan.map((step) => step.args[0] === 'simctl' ? step.args[1] : step.command)).toEqual(['bootstatus', 'install', 'launch', 'wait', 'io'])
  })
})
