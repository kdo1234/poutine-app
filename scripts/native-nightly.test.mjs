import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { auditFindings, findTextInContainers, nightlyPlan, nightlySuites, parseNightlyArgs, pickPad, pickPair, renderMarkdown, stamp, suiteCounts, totals, waitForLoad } from './native-nightly.mjs'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const pair = { phone: { name: 'iPhone 18 Pro Max', udid: 'PHONE' }, watch: { name: 'Apple Watch Series 12 (46mm)', udid: 'WATCH' }, pad: { name: 'iPad Air 13-inch (M4)', udid: 'PAD' } }
const ids = (steps) => steps.map((step) => step.id)
const watchPrep = (suiteId) => ['shutdown', 'erase', 'boot', 'bootstatus', 'deny-watch-mic'].map((step) => `${step}-watch-for-${suiteId}`.replace('deny-watch-mic-watch-', 'deny-watch-mic-'))

describe('native-nightly', () => {
  const temps = []
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('parses flags into a dated output folder and rejects unknown suites', () => {
    const options = parseNightlyArgs(['--no-build', '--only', 'a11y-audit, watch-ui'], {}, new Date(2026, 8, 29, 9, 5))
    expect(options).toMatchObject({ build: false, only: ['a11y-audit', 'watch-ui'], phoneName: 'iPhone 18 Pro Max', dryRun: false })
    expect(options.outDir.split(sep).join('/')).toMatch(/test-results\/native-nightly\/2026-09-29_0905$/u)
    expect(stamp(new Date(2026, 0, 2, 3, 4))).toBe('2026-01-02_0304')
    expect(() => parseNightlyArgs(['--only', 'nope'])).toThrow(/Unknown suite id/u)
  })

  it('narrows the chosen suites to the --tests listed and drops a suite that runs none of them', () => {
    const options = parseNightlyArgs(['--only', 'a11y-audit-ipad,quick-capture', '--tests', 'AccessibilityAuditUITests/testCalendarPassesAudit'])
    expect(options.tests).toEqual(['AccessibilityAuditUITests/testCalendarPassesAudit'])
    const steps = nightlyPlan({ ...pair, pad: { name: 'iPad', udid: 'D1' } }, { build: false, outDir: '/out', pairedText: 'x', ...options })
    const suites = steps.filter((step) => step.kind === 'suite')
    expect(suites.map((step) => step.id)).toEqual(['a11y-audit-ipad'])
    expect(suites[0].args[suites[0].args.indexOf('--only-testing') + 1]).toBe('AppUITests/AccessibilityAuditUITests/testCalendarPassesAudit')
  })

  it('picks the paired iPhone + Watch by phone name or udids', () => {
    const pairs = { pairs: {
      A: { phone: { name: 'iPhone Air', udid: 'P1' }, watch: { name: 'Watch 42', udid: 'W1' } },
      B: { phone: { name: 'iPhone 18 Pro Max', udid: 'P2' }, watch: { name: 'Watch 46', udid: 'W2' } },
    } }
    expect(pickPair(pairs, { phoneName: 'iPhone 18 Pro Max' })).toEqual({ phone: { name: 'iPhone 18 Pro Max', udid: 'P2' }, watch: { name: 'Watch 46', udid: 'W2' } })
    expect(pickPair(pairs, { phoneUdid: 'P1', watchUdid: 'W1', phoneName: 'x' }).watch.udid).toBe('W1')
    expect(() => pickPair(pairs, { phoneUdid: 'P1', watchUdid: 'W2' })).toThrow(/No simulator pair/u)
  })

  it('builds, boots the pair together, runs every suite through the UI test runner and always ends with shutdown', () => {
    const steps = nightlyPlan(pair, { build: true, outDir: '/out', pairedText: 'Nightly X' })
    expect(ids(steps)).toEqual([
      'build-ios', 'build-watch',
      'ios-index-probe',
      'app-ui', 'quick-capture', 'a11y-audit', 'usability-tour',
      'a11y-audit-ipad', 'app-ui-ipad',
      ...watchPrep('watch-ui'), 'watch-ui',
      ...watchPrep('watch-paired'), 'launch-phone-app', 'phone-app-settle', 'watch-paired', 'paired-capture-on-phone', 'terminate-phone-app',
      'shutdown-pad', 'shutdown-watch', 'shutdown-phone',
    ])
    for (const step of steps.filter((candidate) => candidate.command)) expect(step.timeoutMs, step.id).toBeGreaterThan(0)
    const suites = steps.filter((step) => step.kind === 'suite')
    expect(suites).toHaveLength(nightlySuites.length)
    for (const suite of suites) {
      expect(suite.args[0]).toBe('scripts/mobile-simulator-ui-test.mjs')
      expect(suite.args).toEqual(expect.arrayContaining(['--without-building', '--result-bundle', `/out/xcresults/${suite.id}.xcresult`]))
      // Each iPhone and iPad suite erases its device before each xcodebuild test run: an install over an
      // installed Poutine crashes AppIntentsLiveEntityService on iOS 27.0 (freshDeviceSteps).
      expect(suite.args.includes('--fresh-device'), suite.id).toBe(suite.suite.device !== 'watch')
    }
    const byId = Object.fromEntries(steps.map((step) => [step.id, step]))
    expect(byId['build-ios'].args).toEqual(['scripts/mobile-simulator-ui-test.mjs', '--udid', 'PHONE', '--build-only'])
    expect(byId['build-watch'].args).toEqual(expect.arrayContaining(['--scheme', 'PoutineWatchUITests', '--build-only', '--no-sync']))
    expect(byId['usability-tour'].args).toEqual(expect.arrayContaining(['--test-env', 'POUTINE_UI_TEST_SCREENSHOT_DIR=/out/screenshots/usability-tour']))
    expect(byId['usability-tour'].args).toEqual(expect.arrayContaining(['--max-test-time', '1200']))
    expect(byId['app-ui'].args).toEqual(expect.arrayContaining(['--only-testing', 'AppUITests/AppUITests,AppUITests/ListeningUITests,AppUITests/AgentWalkUITests,AppUITests/BackupReminderUITests,AppUITests/HardwareKeyCommandsUITests']))
    expect(byId['app-ui-ipad'].args).toEqual(expect.arrayContaining(['--udid', 'PAD', '--max-test-time', '1200']))
    expect(byId['watch-ui'].args).toEqual(expect.arrayContaining(['--udid', 'WATCH', '--test-env', 'POUTINE_WATCH_MIC_DENIED=1']))
    expect(byId['a11y-audit-ipad'].args).toEqual(expect.arrayContaining(['--udid', 'PAD', '--only-testing', 'AppUITests/AccessibilityAuditUITests']))
    expect(pickPad({ devices: { 'iOS-26': [{ name: 'iPad Air 13-inch (M4)', udid: 'PAD' }] } }, { padName: 'iPad Air 13-inch (M4)' })).toEqual({ name: 'iPad Air 13-inch (M4)', udid: 'PAD' })
    expect(() => pickPad({ devices: {} }, { padName: 'iPad Air 13-inch (M4)' })).toThrow(/No simulator iPad/u)
    expect(byId['watch-paired'].args).toEqual(expect.arrayContaining(['--test-env', 'POUTINE_WATCH_PAIRED=1', '--test-env', 'POUTINE_WATCH_PAIRED_TEXT=Nightly X']))
    expect(byId['deny-watch-mic-for-watch-ui'].args).toEqual(['simctl', 'privacy', 'WATCH', 'revoke', 'microphone', 'app.poutine.mobile.watchkitapp'])
    expect(byId['paired-capture-on-phone']).toMatchObject({ kind: 'check', udid: 'PHONE', text: 'Nightly X' })
    expect(byId['ios-index-probe']).toMatchObject({ kind: 'command', command: 'node' })
    expect(byId['ios-index-probe'].args).toEqual(['scripts/ios-index-probe.mjs', '--app', 'ios/App/DerivedData/simulator-ui-tests/Build/Products/Debug-iphonesimulator/App.app', '--out', '/out/ios-index-probe'])
  })

  it('runs opt-in gates only when asked: --with adds the GitLab live gate, --only runs it alone without the iOS builds', () => {
    expect(ids(nightlyPlan(pair, { build: true, outDir: '/out', pairedText: 'T' }))).not.toContain('tracker-gitlab-live')
    const withLive = nightlyPlan(pair, { build: true, withGates: ['tracker-gitlab-live'], outDir: '/out', pairedText: 'T' })
    expect(ids(withLive).slice(0, 4)).toEqual(['build-ios', 'build-watch', 'ios-index-probe', 'tracker-gitlab-live'])
    expect(withLive.find((step) => step.id === 'tracker-gitlab-live')).toMatchObject({ kind: 'command', heavy: true, command: 'node', args: ['scripts/gitlab-live-test.mjs'] })
    expect(ids(nightlyPlan(pair, { build: true, only: ['tracker-gitlab-live'], outDir: '/out', pairedText: 'T' }))).toEqual(['tracker-gitlab-live', 'shutdown-watch', 'shutdown-phone'])
    expect(parseNightlyArgs(['--with', 'tracker-gitlab-live'], {}).withGates).toEqual(['tracker-gitlab-live'])
    expect(parseNightlyArgs([], { POUTINE_NIGHTLY_WITH: 'tracker-gitlab-live' }).withGates).toEqual(['tracker-gitlab-live'])
    expect(() => parseNightlyArgs(['--with', 'nope'])).toThrow(/Unknown suite id/u)
  })

  it('marks builds and suites heavy and waits, bounded, while the load is high', async () => {
    const steps = nightlyPlan(pair, { build: true, outDir: '/out', pairedText: 'T' })
    expect(steps.filter((step) => step.heavy).map((step) => step.id)).toEqual(['build-ios', 'build-watch', 'ios-index-probe', ...nightlySuites.map((suite) => suite.id)])
    const loads = [14, 13, 9]
    const calm = await waitForLoad({ maxLoad: 12, maxWaitMs: 60_000, loadavg: () => loads.shift(), sleep: async () => {}, pollMs: 1 })
    expect(calm).toMatchObject({ ok: true, load: 9 })
    const busy = await waitForLoad({ maxLoad: 12, maxWaitMs: 0, loadavg: () => 20, sleep: async () => {} })
    expect(busy).toMatchObject({ ok: false, load: 20 })
  })

  it('erases the Watch before each Watch suite and never installs or uninstalls the Watch app itself (watchOS 27.0 App Intents purge crash)', () => {
    const steps = nightlyPlan(pair, { build: true, outDir: '/out', pairedText: 'T' })
    const touchesWatch = (step) => step.args?.[0] === 'simctl' && step.args.includes('WATCH')
    expect(steps.filter((step) => touchesWatch(step) && ['install', 'uninstall'].includes(step.args[1]))).toEqual([])
    let erased = false
    for (const step of steps) {
      if (touchesWatch(step) && step.args[1] === 'erase') erased = true
      if (step.kind === 'suite' && step.suite.device === 'watch') {
        expect(erased, step.id).toBe(true)
        erased = false
      }
    }
    const revoke = steps.findIndex((step) => step.id === 'deny-watch-mic-for-watch-ui')
    expect(revoke).toBeGreaterThan(steps.findIndex((step) => step.id === 'bootstatus-watch-for-watch-ui'))
    expect(ids(steps).indexOf('launch-phone-app')).toBeGreaterThan(ids(steps).indexOf('deny-watch-mic-for-watch-paired'))
  })

  it('--no-build and --only keep the boot, the Watch setup the suites need and the shutdown', () => {
    const steps = nightlyPlan(pair, { build: false, only: ['watch-paired'], outDir: '/out', pairedText: 'T' })
    expect(ids(steps)).toEqual([
      'boot-phone', 'bootstatus-phone',
      ...watchPrep('watch-paired'), 'launch-phone-app', 'phone-app-settle', 'watch-paired', 'paired-capture-on-phone', 'terminate-phone-app',
      'shutdown-watch', 'shutdown-phone',
    ])
  })

  it('reads xcresulttool summaries, audit issue lists and renders the markdown summary', () => {
    const counts = suiteCounts({
      result: 'Failed', totalTestCount: 5, passedTests: 3, failedTests: 1, skippedTests: 1,
      testFailures: [{ testIdentifierString: 'AccessibilityAuditUITests/testNewTaskPassesAudit()', failureText: 'Hit area is too small\nmore' }],
    })
    expect(counts).toMatchObject({ result: 'Failed', total: 5, passed: 3, failed: 1, skipped: 1, failures: [{ test: 'AccessibilityAuditUITests/testNewTaskPassesAudit()', message: 'Hit area is too small' }] })
    const audits = auditFindings([
      { name: 'audit-new-task-issues', text: 'ISSUE [hitRegion] Hit area is too small — x\nEXCLUDED [contrast] y — z — reason\n' },
      { name: 'audit-home-issues', text: 'no issues' },
    ])
    expect(audits.map((audit) => [audit.surface, audit.issues.length, audit.excluded.length])).toEqual([['new-task', 1, 1], ['home', 0, 0]])
    const report = {
      startedAt: '2026-09-29T09:00:00.000Z', durationMs: 90_000, git: { sha: 'abc1234', dirty: false }, pair,
      steps: [
        { id: 'build-ios', kind: 'setup', title: 'Build', status: 'passed', durationMs: 60_000 },
        { id: 'a11y-audit', kind: 'suite', title: 'Audits', status: 'failed', durationMs: 30_000, counts, audits },
      ],
    }
    expect(totals(report)).toEqual({ passed: 3, failed: 1, skipped: 1, total: 5, failedSteps: ['a11y-audit'] })
    const markdown = renderMarkdown(report)
    expect(markdown).toContain('**FAIL** · XCUITests 3 passed, 1 failed, 1 skipped (5 total) · 1.5 min')
    expect(markdown).toContain('| Audits (`a11y-audit`) | failed | 3 / 1 / 1 | 30 s |')
    expect(markdown).toContain('- `a11y-audit` AccessibilityAuditUITests/testNewTaskPassesAudit(): Hit area is too small')
    expect(markdown).toContain('| new-task | 1 | 1 |')
  })

  it('finds the paired capture text in the phone app containers', () => {
    const root = temp.make('nightly-containers-')
    temps.push(root)
    mkdirSync(join(root, 'data', 'Documents', 'vault', 'tasks'), { recursive: true })
    mkdirSync(join(root, 'data', 'Library', 'Caches'), { recursive: true })
    writeFileSync(join(root, 'data', 'Documents', 'vault', 'tasks', 'task.md'), '# Nightly Watch capture 42\n')
    writeFileSync(join(root, 'data', 'Library', 'Caches', 'copy.txt'), 'Nightly Watch capture 42')
    writeFileSync(join(root, 'data', 'other.md'), 'nothing')
    expect(findTextInContainers([{ label: 'data', path: join(root, 'data') }], 'Nightly Watch capture 42')).toEqual(['data/Documents/vault/tasks/task.md'])
  })

  // Nothing ran the iPad-only XCUITests, nor four App UI test classes on any device, because no suite listed them.
  // Every UI test class (the test classes declared in the UI test targets) is in a suite of each device it targets.
  it('runs every UI test class on every device it targets (nightlySuiteCoverage)', () => {
    const classesIn = (dir) => readdirSync(dir).filter((name) => name.endsWith('.swift'))
      .flatMap((name) => [...readFileSync(join(dir, name), 'utf8').matchAll(/^(?:final )?class (\w+UITests): \w+/gmu)].map((match) => match[1]))
    const covered = (device, target) => new Set(nightlySuites.filter((suite) => suite.device === device)
      .flatMap((suite) => suite.onlyTesting.split(',')).filter((entry) => entry.startsWith(`${target}/`)).map((entry) => entry.split('/')[1]))
    // Not a nightly test: scripts/dev/ios-open-panel.mjs drives it, and it skips without POUTINE_UI_TEST_OPEN_URL.
    const driverOnly = ['OpenPanelUITests']
    const app = classesIn('ios/App/App/AppUITests').filter((name) => !driverOnly.includes(name))
    expect(app.length).toBeGreaterThan(5)
    const missing = (device, target, classes) => classes.filter((name) => !covered(device, target).has(name)).map((name) => `${device}: ${name}`)
    expect([
      ...missing('phone', 'AppUITests', app.filter((name) => name !== 'IPadUsabilityTourUITests')),
      ...missing('pad', 'AppUITests', app.filter((name) => name !== 'IPhoneUsabilityTourUITests')),
      ...missing('watch', 'PoutineWatchUITests', classesIn('ios/WatchQuickCapture/UITests')),
    ]).toEqual([])
  })
})
