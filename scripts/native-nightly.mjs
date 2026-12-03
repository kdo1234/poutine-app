#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Nightly native CI, run locally (no cloud CI): builds the mobile web bundle and the iOS +
// watchOS apps, boots the paired iPhone + Apple Watch simulators together (headless — never
// Simulator.app), runs every XCUITest suite through scripts/mobile-simulator-ui-test.mjs
// (app UI tests, quick capture, the iPhone usability tour, accessibility audits, the Watch app
// tests and the paired Watch → iPhone capture), turns each .xcresult into a JSON summary with
// xcresulttool, and writes summary.json + SUMMARY.md into a dated folder under
// test-results/native-nightly/. Before the iPhone boots, the iPad device-index gate
// (scripts/ios-index-probe.mjs, `npm run ios:index:probe`) runs the same build on a fresh iPad
// simulator it deletes afterwards. Every step has a hard wall-clock limit; both simulators are
// shut down at the end, also on failure or Ctrl-C. Not part of `npm run ci` (~1 h).
//
//   npm run native:nightly
//   npm run native:nightly -- --phone <UDID> --watch <UDID>   a specific paired iPhone + Watch
//   npm run native:nightly -- --no-build                      reuse the last build (no mobile:sync)
//   npm run native:nightly -- --only a11y-audit,watch-ui      just those suites or gates (ids: see --dry-run)
//   npm run native:nightly -- --only a11y-audit-ipad --tests AccessibilityAuditUITests/testCalendarPassesAudit
//                                                             just those tests of the chosen suites
//   npm run native:nightly -- --with tracker-gitlab-live       add opt-in gates (also POUTINE_NIGHTLY_WITH)
//   npm run native:nightly -- --out DIR | --dry-run | --max-load 12
//
// Low footprint: run it under `nice -n 15` (children inherit it); one xcodebuild at a time;
// before each build/suite it waits (up to 10 min) while the 1-minute load is above --max-load
// (POUTINE_NIGHTLY_MAX_LOAD, default 12).
//
// Env: POUTINE_NIGHTLY_PHONE_UDID / POUTINE_NIGHTLY_WATCH_UDID, or POUTINE_NIGHTLY_PHONE (name of
// the paired iPhone, default "iPhone 18 Pro Max"); POUTINE_NIGHTLY_PAD_UDID or POUTINE_NIGHTLY_PAD
// (the iPad for the iPad audit, default "iPad Air 13-inch (M4)"); POUTINE_HANG_TIMEOUT_SCALE
// stretches limits.
// Commit before running: mobile:sync stamps HEAD into the bundle (`-dirty` otherwise).
import { execFileSync, spawnSync } from 'node:child_process'
import { xcrunBin } from './lib/systemBins.mjs'
import { gitBin } from './lib/gitBin.mjs'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { loadavg as osLoadavg } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { joinUnderPath } from '../src/domain/vaultPathIdentity.ts'
import { fileURLToPath } from 'node:url'
import { derivedDataPath } from './mobile-simulator-ui-test.mjs'
import { formatDuration, runWithTimeout, stepTimeoutsMs } from './lib/runWithTimeout.mjs'
import { simctlStep } from './lib/scriptBasics.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const minute = 60_000
export const phoneBundleId = 'app.poutine.mobile'
export const watchBundleId = 'app.poutine.mobile.watchkitapp'
export const phoneAppPath = `${derivedDataPath}/Build/Products/Debug-iphonesimulator/App.app`

/**
 * Scripted gates (not XCUITest suites), run after the builds. `needsBuild`: runs on the iOS
 * build (its own simulator). `optIn`: only with `--with <id>` (or `--only <id>`).
 */
export const nightlyGates = [
  // READ-6/APP-5: first launch, two iPad windows, background sync, vendored SQLite, perf caps.
  { id: 'ios-index-probe', title: 'iPad device index probe (fresh iPad simulator)', timeoutMs: 45 * minute, needsBuild: true, args: (outDir) => ['scripts/ios-index-probe.mjs', '--app', phoneAppPath, '--out', joinUnderPath(outDir, 'ios-index-probe')] },
  // The GitLab tracker connector against a real GitLab in a throwaway container (docs/tracker-mirror.md "GitLab").
  { id: 'tracker-gitlab-live', title: 'GitLab tracker connector live gate (throwaway GitLab container)', timeoutMs: 40 * minute, optIn: true, args: () => ['scripts/gitlab-live-test.mjs'] },
]

/** The XCUITest suites, in run order. `device` is which half of the pair runs the tests. */
export const nightlySuites = [
  // ListeningUITests: a Learn walk on the native player with the real bundled audio (docs/learn/listening-mode-design.md).
  { id: 'app-ui', device: 'phone', scheme: 'AppUITests', onlyTesting: 'AppUITests/AppUITests,AppUITests/ListeningUITests,AppUITests/AgentWalkUITests,AppUITests/BackupReminderUITests,AppUITests/HardwareKeyCommandsUITests', title: 'App UI tests + Learn listening, the agent walk, the backup reminder and key commands' },
  { id: 'quick-capture', device: 'phone', scheme: 'AppUITests', onlyTesting: 'AppUITests/QuickCaptureUITests', title: 'Quick capture' },
  { id: 'a11y-audit', device: 'phone', scheme: 'AppUITests', onlyTesting: 'AppUITests/AccessibilityAuditUITests', title: 'iPhone accessibility audits', attachments: true },
  // The tour walks ~40 surfaces (~11 min); its own allowance is 15 min, above the runner's 10 min ceiling.
  { id: 'usability-tour', device: 'phone', scheme: 'AppUITests', onlyTesting: 'AppUITests/IPhoneUsabilityTourUITests', title: 'iPhone usability tour', screenshots: true, maxTestSeconds: 1200 },
  // A11-15: the same seven audit types over the iPad surfaces (sidebar, lists, Chat, Review, Calendar).
  { id: 'a11y-audit-ipad', device: 'pad', scheme: 'AppUITests', onlyTesting: 'AppUITests/AccessibilityAuditUITests', title: 'iPad accessibility audits', attachments: true },
  // Every other UI test class on the iPad too: the iPad-only tests (Power Dim, the native page editor, the iPad
  // tour) skip on the iPhone, so without this suite nothing ran them. nightlySuiteCoverage (the test) keeps it whole.
  {
    id: 'app-ui-ipad',
    device: 'pad',
    scheme: 'AppUITests',
    onlyTesting: 'AppUITests/AppUITests,AppUITests/ListeningUITests,AppUITests/AgentWalkUITests,AppUITests/BackupReminderUITests,AppUITests/HardwareKeyCommandsUITests,AppUITests/QuickCaptureUITests,AppUITests/IPadUsabilityTourUITests',
    title: 'App UI tests and the iPad usability tour on the iPad',
    screenshots: true,
    maxTestSeconds: 1200,
  },
  {
    id: 'watch-ui',
    device: 'watch',
    scheme: 'PoutineWatchUITests',
    onlyTesting: 'PoutineWatchUITests/WatchCaptureUITests,PoutineWatchUITests/WatchListeningUITests,PoutineWatchUITests/WatchAccessibilityAuditUITests',
    title: 'Watch app, Listening screen + Watch accessibility audits',
    attachments: true,
    testEnv: { POUTINE_WATCH_MIC_DENIED: '1' },
  },
  { id: 'watch-paired', device: 'watch', scheme: 'PoutineWatchUITests', onlyTesting: 'PoutineWatchUITests/WatchPairedCaptureUITests', title: 'Paired Watch → iPhone capture', attachments: true, paired: true },
]

export function parseNightlyArgs(argv, env = {}, now = new Date()) {
  const value = (flag) => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const list = (text) => (text ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  const only = list(value('--only'))
  const withGates = [...list(value('--with')), ...list(env.POUTINE_NIGHTLY_WITH)]
  const known = [...nightlySuites, ...nightlyGates].map((entry) => entry.id)
  const unknown = [...only, ...withGates].filter((id) => !known.includes(id))
  if (unknown.length) throw new Error(`Unknown suite id(s): ${unknown.join(', ')}. Known: ${known.join(', ')}`)
  return {
    phoneUdid: value('--phone') ?? env.POUTINE_NIGHTLY_PHONE_UDID ?? null,
    watchUdid: value('--watch') ?? env.POUTINE_NIGHTLY_WATCH_UDID ?? null,
    phoneName: env.POUTINE_NIGHTLY_PHONE ?? 'iPhone 18 Pro Max',
    padUdid: value('--pad') ?? env.POUTINE_NIGHTLY_PAD_UDID ?? null,
    padName: env.POUTINE_NIGHTLY_PAD ?? 'iPad Air 13-inch (M4)',
    build: !argv.includes('--no-build'),
    only,
    tests: list(value('--tests')),
    withGates,
    outDir: resolve(repoRoot, value('--out') ?? join('test-results', 'native-nightly', stamp(now))),
    dryRun: argv.includes('--dry-run'),
    maxLoad: Number(value('--max-load') ?? env.POUTINE_NIGHTLY_MAX_LOAD ?? 12),
  }
}

/**
 * `--tests`: the suite's `onlyTesting` cut to the listed tests (`Class/test`, or `Target/Class/test`)
 * whose class the suite runs; '' when it runs none of them.
 */
export function narrowedOnlyTesting(suite, tests) {
  const classes = suite.onlyTesting.split(',')
  const target = classes[0].split('/')[0]
  return tests
    .map((test) => (test.startsWith(`${target}/`) ? test : `${target}/${test}`))
    .filter((test) => classes.some((entry) => test === entry || test.startsWith(`${entry}/`)))
    .join(',')
}

/** 2026-09-29_0930 (local time), sortable and safe in a path. */
export function stamp(date) {
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`
}

/** The iPad the iPad suites run on, from `simctl list devices available --json` (an explicit udid wins). */
export function pickPad(devicesJson, { padUdid, padName }) {
  const devices = Object.values(devicesJson.devices ?? {}).flat()
  const match = devices.find((device) => (padUdid ? device.udid === padUdid : device.name === padName))
  if (!match) throw new Error(`No simulator iPad ${padUdid ?? `"${padName}"`}. Pass --pad or POUTINE_NIGHTLY_PAD.`)
  return { name: match.name, udid: match.udid }
}

/** The paired iPhone + Watch from `simctl list pairs --json` (explicit udids win). */
export function pickPair(pairsJson, { phoneUdid, watchUdid, phoneName }) {
  const pairs = Object.values(pairsJson.pairs ?? {})
  const match = pairs.find((pair) => (phoneUdid ? pair.phone?.udid === phoneUdid : pair.phone?.name === phoneName) && (!watchUdid || pair.watch?.udid === watchUdid))
  if (!match) {
    throw new Error(phoneUdid || watchUdid
      ? `No simulator pair with phone ${phoneUdid ?? '(any)'} and watch ${watchUdid ?? '(any)'}.`
      : `No simulator pair whose iPhone is "${phoneName}". Pass --phone/--watch or POUTINE_NIGHTLY_PHONE.`)
  }
  return { phone: { name: match.phone.name, udid: match.phone.udid }, watch: { name: match.watch.name, udid: match.watch.udid } }
}

const uiTest = (args) => ({ command: 'node', args: ['scripts/mobile-simulator-ui-test.mjs', ...args] })
const simctl = (args, timeoutMs = stepTimeoutsMs.simctlQuick) => simctlStep(args, timeoutMs)

/**
 * The ordered nightly steps. Kinds: `command` (a failure is recorded, the run goes on),
 * `setup` (a failure skips every later suite), `suite` (an XCUITest run → .xcresult),
 * `wait`, `check` (a JS check, e.g. the paired capture on the phone), `shutdown` (always runs).
 */
/**
 * The steps before each Watch suite: an erased, booted Watch whose Poutine app has its microphone access
 * revoked (the Record fallback test needs it denied; it also keeps the host mic out of the run). xcodebuild's
 * install at the start of the suite is then a first install. On watchOS 27.0 an install over an installed
 * Poutine Watch app, as an uninstall + `simctl install` before xcodebuild's own install was, makes linkd purge
 * the bundle's live App Intents entities through AppIntentsLiveEntityService, which traps (freshDeviceSteps in
 * mobile-simulator-ui-test.mjs says how). The erase keeps the pair record and empties the capture outbox; the
 * revoke is stored before the app is installed and holds through the install. A paired suite launches the
 * iPhone app after these steps, so it activates WatchConnectivity with the Watch the test runs on.
 */
export function freshWatchSteps(watch, suiteId) {
  return [
    { id: `shutdown-watch-for-${suiteId}`, kind: 'command', title: 'Shut down the Watch before its erase', ...simctl(['shutdown', watch.udid], stepTimeoutsMs.simctlBoot), allowFailure: /current state: Shutdown/u },
    { id: `erase-watch-for-${suiteId}`, kind: 'setup', title: 'Erase the Watch (xcodebuild\'s install is a first install)', ...simctl(['erase', watch.udid], stepTimeoutsMs.simctlBoot) },
    { id: `boot-watch-for-${suiteId}`, kind: 'setup', title: `Boot ${watch.name}`, ...simctl(['boot', watch.udid], stepTimeoutsMs.simctlBoot) },
    { id: `bootstatus-watch-for-${suiteId}`, kind: 'setup', title: 'Wait for the Watch to finish booting', ...simctl(['bootstatus', watch.udid, '-b'], stepTimeoutsMs.simctlBootstatus) },
    { id: `deny-watch-mic-for-${suiteId}`, kind: 'command', title: 'Revoke the Watch app microphone access', ...simctl(['privacy', watch.udid, 'revoke', 'microphone', watchBundleId]) },
  ]
}

export function nightlyPlan({ phone, watch, pad }, { build = true, only = [], tests = [], withGates = [], outDir, pairedText }) {
  const suites = nightlySuites
    .filter((suite) => (!only.length || only.includes(suite.id)) && (suite.device !== 'pad' || pad))
    .map((suite) => (tests.length ? { ...suite, onlyTesting: narrowedOnlyTesting(suite, tests) } : suite))
    .filter((suite) => suite.onlyTesting)
  const gates = nightlyGates.filter((gate) => (only.length ? only.includes(gate.id) : !gate.optIn || withGates.includes(gate.id)))
  const udidOf = (suite) => (suite.device === 'watch' ? watch.udid : suite.device === 'pad' ? pad.udid : phone.udid)
  const steps = []
  if (build && (suites.length > 0 || gates.some((gate) => gate.needsBuild))) {
    steps.push({ id: 'build-ios', kind: 'setup', title: 'mobile:sync + build iOS app and AppUITests', heavy: true, ...uiTest(['--udid', phone.udid, '--build-only']), timeoutMs: stepTimeoutsMs.mobileSync + stepTimeoutsMs.xcodebuildBuild })
    steps.push({ id: 'build-watch', kind: 'setup', title: 'Build Watch app and PoutineWatchUITests', heavy: true, ...uiTest(['--udid', watch.udid, '--scheme', 'PoutineWatchUITests', '--build-only', '--no-sync']), timeoutMs: stepTimeoutsMs.xcodebuildBuild })
  }
  for (const gate of gates) {
    // A gate runs before the pair boots (one simulator at a time): the iPad probe creates, boots
    // and deletes its own simulator over the app the iOS build step just built; the GitLab live
    // gate starts and removes its own container.
    steps.push({
      id: gate.id,
      kind: 'command',
      heavy: true,
      title: gate.title,
      command: 'node',
      args: gate.args(outDir),
      timeoutMs: gate.timeoutMs,
    })
  }
  // Simulators boot only once a step needs them (nothing is booted during the builds). Every iPhone
  // and iPad suite runs with --fresh-device: the UI test runner erases and boots the device before each
  // xcodebuild test run, so each run's install is a first install (an install over an installed
  // Poutine crashes AppIntentsLiveEntityService on iOS 27.0, freshDeviceSteps in
  // mobile-simulator-ui-test.mjs) and no state leaks between suites or nights. The erase keeps the
  // pair record. The iPhone boots here only for a paired suite with no iPhone suite before it; the
  // Watch is erased and booted before each of its suites (freshWatchSteps).
  if (!suites.some((suite) => suite.device === 'phone') && suites.some((suite) => suite.paired)) {
    steps.push({ id: 'boot-phone', kind: 'setup', title: `Boot ${phone.name}`, ...simctl(['boot', phone.udid], stepTimeoutsMs.simctlBoot), allowFailure: /current state: Booted/u })
    steps.push({ id: 'bootstatus-phone', kind: 'setup', title: 'Wait for the iPhone to finish booting', ...simctl(['bootstatus', phone.udid, '-b'], stepTimeoutsMs.simctlBootstatus) })
  }
  for (const suite of suites) {
    if (suite.device === 'watch') steps.push(...freshWatchSteps(watch, suite.id))
    if (suite.paired) {
      steps.push({ id: 'launch-phone-app', kind: 'setup', title: 'Launch Poutine on the paired iPhone', ...simctl(['launch', '--terminate-running-process', phone.udid, phoneBundleId]) })
      steps.push({ id: 'phone-app-settle', kind: 'wait', title: 'Let the iPhone app boot and activate WatchConnectivity', ms: 15_000 })
    }
    const resultBundlePath = joinUnderPath(outDir, `xcresults/${suite.id}.xcresult`)
    const testEnv = { ...suite.testEnv }
    if (suite.screenshots) testEnv.POUTINE_UI_TEST_SCREENSHOT_DIR = joinUnderPath(outDir, `screenshots/${suite.id}`)
    if (suite.paired) Object.assign(testEnv, { POUTINE_WATCH_PAIRED: '1', POUTINE_WATCH_PAIRED_TEXT: pairedText })
    const args = ['--udid', udidOf(suite), '--scheme', suite.scheme, '--without-building', ...(suite.device === 'watch' ? [] : ['--fresh-device']), '--only-testing', suite.onlyTesting, '--result-bundle', resultBundlePath]
    for (const [key, value] of Object.entries(testEnv)) args.push('--test-env', `${key}=${value}`)
    if (suite.maxTestSeconds) args.push('--max-test-time', String(suite.maxTestSeconds))
    steps.push({
      id: suite.id,
      kind: 'suite',
      heavy: true,
      title: suite.title,
      suite,
      resultBundlePath,
      screenshotDir: testEnv.POUTINE_UI_TEST_SCREENSHOT_DIR ?? null,
      ...uiTest(args),
      timeoutMs: stepTimeoutsMs.xcodebuildTest + stepTimeoutsMs.simctlBootstatus,
    })
    if (suite.paired) {
      steps.push({ id: 'paired-capture-on-phone', kind: 'check', title: 'The Watch capture is stored on the iPhone', check: 'pairedCaptureOnPhone', udid: phone.udid, text: pairedText })
      steps.push({ id: 'terminate-phone-app', kind: 'command', title: 'Quit Poutine on the iPhone', ...simctl(['terminate', phone.udid, phoneBundleId]), allowFailure: /found nothing to terminate|not running/iu })
    }
  }
  if (suites.some((suite) => suite.device === 'pad')) steps.push({ id: 'shutdown-pad', kind: 'shutdown', title: `Shut down ${pad.name}`, ...simctl(['shutdown', pad.udid], stepTimeoutsMs.simctlBoot), allowFailure: /current state: Shutdown/u })
  steps.push({ id: 'shutdown-watch', kind: 'shutdown', title: `Shut down ${watch.name}`, ...simctl(['shutdown', watch.udid], stepTimeoutsMs.simctlBoot), allowFailure: /current state: Shutdown/u })
  steps.push({ id: 'shutdown-phone', kind: 'shutdown', title: `Shut down ${phone.name}`, ...simctl(['shutdown', phone.udid], stepTimeoutsMs.simctlBoot), allowFailure: /current state: Shutdown/u })
  return steps
}

/** Pass/fail counts from `xcresulttool get test-results summary` JSON. */
export function suiteCounts(summary) {
  const failures = (summary?.testFailures ?? []).map((failure) => ({
    test: failure.testIdentifierString ?? failure.testName ?? 'unknown test',
    message: splitLines(String(failure.failureText ?? ''))[0].slice(0, 400),
  }))
  return {
    result: summary?.result ?? 'Unknown',
    total: summary?.totalTestCount ?? 0,
    passed: summary?.passedTests ?? 0,
    failed: summary?.failedTests ?? 0,
    skipped: summary?.skippedTests ?? 0,
    expectedFailures: summary?.expectedFailures ?? 0,
    failures,
  }
}

/** Per-surface ISSUE / EXCLUDED counts from exported `audit-<surface>-issues` attachments. */
export function auditFindings(files) {
  return files.map(({ name, text }) => {
    const lines = splitLines(text).filter(Boolean)
    return {
      surface: name.replace(/^audit-/u, '').replace(/-issues(\.txt)?$/u, ''),
      issues: lines.filter((line) => line.startsWith('ISSUE')),
      excluded: lines.filter((line) => line.startsWith('EXCLUDED')),
    }
  })
}

export function totals(report) {
  const suites = report.steps.filter((step) => step.kind === 'suite')
  const sum = (key) => suites.reduce((total, step) => total + (step.counts?.[key] ?? 0), 0)
  const stepFailures = report.steps.filter((step) => step.status === 'failed' || step.status === 'timed out')
  return { passed: sum('passed'), failed: sum('failed'), skipped: sum('skipped'), total: sum('total'), failedSteps: stepFailures.map((step) => step.id) }
}

export function renderMarkdown(report) {
  const sums = totals(report)
  const verdict = sums.failedSteps.length === 0 && sums.failed === 0 ? 'PASS' : 'FAIL'
  const lines = [
    `# Native nightly — ${report.startedAt}`,
    '',
    `**${verdict}** · XCUITests ${sums.passed} passed, ${sums.failed} failed, ${sums.skipped} skipped (${sums.total} total) · ${formatDuration(report.durationMs)}`,
    '',
    `Commit \`${report.git.sha}\`${report.git.dirty ? ' (dirty tree — the bundle is stamped `-dirty`)' : ''} · ${report.pair.phone.name} \`${report.pair.phone.udid}\` + ${report.pair.watch.name} \`${report.pair.watch.udid}\``,
    '',
    '| Step | Status | Tests (pass / fail / skip) | Duration |',
    '| --- | --- | --- | --- |',
  ]
  for (const step of report.steps) {
    const counts = step.counts ? `${step.counts.passed} / ${step.counts.failed} / ${step.counts.skipped}` : ''
    lines.push(`| ${step.title} (\`${step.id}\`) | ${step.status}${step.note ? ` — ${step.note}` : ''} | ${counts} | ${step.durationMs != null ? formatDuration(step.durationMs) : ''} |`)
  }
  const failures = report.steps.flatMap((step) => (step.counts?.failures ?? []).map((failure) => `- \`${step.id}\` ${failure.test}: ${failure.message}`))
  if (failures.length) lines.push('', '## Failures', '', ...failures)
  const audits = report.steps.flatMap((step) => step.audits ?? [])
  if (audits.length) {
    lines.push('', '## Accessibility audits', '', '| Surface | Issues | Excluded |', '| --- | --- | --- |')
    for (const audit of audits) lines.push(`| ${audit.surface} | ${audit.issues.length} | ${audit.excluded.length} |`)
    const issueLines = audits.flatMap((audit) => audit.issues.map((issue) => `- ${audit.surface}: ${issue}`))
    if (issueLines.length) lines.push('', ...issueLines)
  }
  lines.push('', 'Result bundles: `xcresults/`; xcresulttool summaries: `summaries/`; step logs: `logs/`; screenshots: `screenshots/`; exported attachments: `attachments/`.', '')
  return lines.join('\n')
}

// --- Runner -----------------------------------------------------------------------------

function gitState() {
  const git = (...args) => spawnSync(gitBin, args, { cwd: repoRoot, encoding: 'utf8' }).stdout.trim()
  return { sha: git('rev-parse', '--short', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD'), dirty: git('status', '--porcelain') !== '' }
}

function xcresultJson(args, timeout = 2 * minute) {
  const result = spawnSync(xcrunBin, ['xcresulttool', ...args], { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`xcresulttool ${args.slice(0, 3).join(' ')} failed: ${(result.stderr || result.error?.message || '').trim().slice(0, 300)}`)
  return JSON.parse(result.stdout)
}

function collectSuite(step, outDir) {
  if (!existsSync(step.resultBundlePath)) return { note: 'no .xcresult written' }
  const summary = xcresultJson(['get', 'test-results', 'summary', '--path', step.resultBundlePath])
  const tests = xcresultJson(['get', 'test-results', 'tests', '--path', step.resultBundlePath])
  mkdirSync(join(outDir, 'summaries'), { recursive: true })
  writeFileSync(join(outDir, 'summaries', `${step.id}.summary.json`), `${JSON.stringify(summary, null, 2)}\n`)
  writeFileSync(join(outDir, 'summaries', `${step.id}.tests.json`), `${JSON.stringify(tests, null, 2)}\n`)
  const collected = { counts: suiteCounts(summary) }
  if (step.suite.attachments) {
    const dir = join(outDir, 'attachments', step.id)
    mkdirSync(dir, { recursive: true })
    const exported = spawnSync(xcrunBin, ['xcresulttool', 'export', 'attachments', '--path', step.resultBundlePath, '--output-path', dir], { encoding: 'utf8', timeout: 5 * minute })
    if (exported.status === 0 && existsSync(join(dir, 'manifest.json'))) {
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
      const files = manifest.flatMap((entry) => entry.attachments ?? [])
        .filter((attachment) => /^audit-.*-issues/u.test(attachment.suggestedHumanReadableName ?? ''))
        .map((attachment) => ({ name: attachment.suggestedHumanReadableName.replace(/_\d+_[0-9A-F-]+(\.txt)?$/iu, ''), text: readFileSync(join(dir, attachment.exportedFileName), 'utf8') }))
      collected.audits = auditFindings(files)
    }
  }
  return collected
}

/** Paths (relative to the app's data / app-group containers) of text files containing `text`. */
export function findTextInContainers(roots, text, { maxFiles = 40_000, maxBytes = 2 * 1024 * 1024 } = {}) {
  const hits = []
  let seen = 0
  const walk = (root, dir) => {
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch {
      // best-effort: a directory that cannot be listed is skipped
      return
    }
    for (const entry of entries) {
      if (seen >= maxFiles) return
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!/^(Caches|WebKit|SplashBoard|\.git)$/u.test(entry.name)) walk(root, path)
      } else if (entry.isFile()) {
        seen += 1
        try {
          if (statSync(path).size <= maxBytes && readFileSync(path).includes(text)) hits.push(`${root.label}/${relative(root.path, path).split(sep).join('/')}`)
        } catch {
          // best-effort: an unreadable file is skipped
        }
      }
    }
  }
  for (const root of roots) walk(root, root.path)
  return hits
}

function phoneContainers(udid) {
  const roots = []
  const container = (kind) => spawnSync(xcrunBin, ['simctl', 'get_app_container', udid, phoneBundleId, kind], { encoding: 'utf8', timeout: 60_000 })
  const data = container('data')
  if (data.status === 0) roots.push({ label: 'data', path: data.stdout.trim() })
  const groups = container('groups')
  if (groups.status === 0) {
    for (const line of splitLines(groups.stdout).filter(Boolean)) {
      const [label, path] = line.split('\t')
      if (path) roots.push({ label, path: path.trim() })
    }
  }
  return roots
}

const checks = {
  pairedCaptureOnPhone(step) {
    // The capture outbox only proves receipt; a vault file proves the pipeline wrote the object.
    const hits = findTextInContainers(phoneContainers(step.udid), step.text)
    const inVault = hits.filter((hit) => !/CaptureOutbox\//u.test(hit) && !/\.sqlite/u.test(hit))
    const where = `${hits.slice(0, 4).join(', ')}${hits.length > 4 ? ` (+${hits.length - 4})` : ''}`
    if (inVault.length) return { status: 'passed', note: `in ${where}` }
    return { status: 'failed', note: hits.length ? `only in ${where} (not written to the vault)` : 'the capture text is in no file of the iPhone app containers' }
  },
}

/** Before a heavy step: wait (bounded) while the 1-minute load average is above `maxLoad`. */
export async function waitForLoad({ maxLoad, maxWaitMs, loadavg = () => osLoadavg()[0], sleep = (ms) => new Promise((done) => setTimeout(done, ms)), pollMs = 15_000 }) {
  const started = Date.now()
  let load = loadavg()
  while (load > maxLoad && Date.now() - started < maxWaitMs) {
    await sleep(pollMs)
    load = loadavg()
  }
  return { load, waitedMs: Date.now() - started, ok: load <= maxLoad }
}

async function runCommandStep(step, logPath) {
  const fd = openSync(logPath, 'a')
  try {
    const result = await runWithTimeout(step.command, step.args, { timeoutMs: step.timeoutMs, label: step.id, cwd: repoRoot, stdio: ['ignore', fd, fd], log: (line) => writeFileSync(logPath, `${line}\n`, { flag: 'a' }) })
    const log = readFileSync(logPath, 'utf8')
    if (result.timedOut) return { status: 'timed out', durationMs: result.durationMs, note: `killed after ${formatDuration(result.durationMs)}` }
    if (result.status === 0 || (step.allowFailure && step.allowFailure.test(log))) return { status: 'passed', durationMs: result.durationMs }
    return { status: 'failed', durationMs: result.durationMs, note: `exit ${result.status ?? result.signal}` }
  } finally {
    closeSync(fd)
  }
}

async function main() {
  const options = parseNightlyArgs(process.argv.slice(2), process.env)
  const pairs = JSON.parse(execFileSync(xcrunBin, ['simctl', 'list', 'pairs', '--json'], { encoding: 'utf8', timeout: 60_000 }))
  const devices = JSON.parse(execFileSync(xcrunBin, ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8', timeout: 60_000 }))
  const pair = { ...pickPair(pairs, options), pad: pickPad(devices, options) }
  const pairedText = `Nightly Watch capture ${stamp(new Date())} ${Math.random().toString(36).slice(2, 8)}`
  const plan = nightlyPlan(pair, { ...options, pairedText })
  if (options.dryRun) {
    console.log(JSON.stringify({ pair, outDir: options.outDir, steps: plan.map(({ suite, ...step }) => step) }, null, 2))
    return
  }
  const git = gitState()
  if (git.dirty && options.build) console.warn('[native-nightly] the tree is dirty: commit first so mobile:sync stamps a clean SHA (AGENTS.md).')
  mkdirSync(join(options.outDir, 'logs'), { recursive: true })
  const report = { startedAt: new Date().toISOString(), git, pair, outDir: options.outDir, steps: [], durationMs: 0 }
  const started = Date.now()
  let interrupted = false
  const onSignal = (signal) => {
    interrupted = true
    console.error(`[native-nightly] ${signal}: stopping after the current step, then shutting the simulators down.`)
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  let setupFailed = null
  const write = () => {
    report.durationMs = Date.now() - started
    report.totals = totals(report)
    writeFileSync(join(options.outDir, 'summary.json'), `${JSON.stringify(report, null, 2)}\n`)
    writeFileSync(join(options.outDir, 'SUMMARY.md'), renderMarkdown(report))
  }
  try {
    for (const step of plan) {
      if (step.kind === 'shutdown') continue
      const entry = { id: step.id, kind: step.kind, title: step.title }
      report.steps.push(entry)
      if (interrupted || setupFailed) {
        Object.assign(entry, { status: 'skipped', note: interrupted ? 'interrupted' : `after ${setupFailed} failed` })
        continue
      }
      if (step.heavy) {
        const load = await waitForLoad({ maxLoad: options.maxLoad, maxWaitMs: 10 * minute })
        if (load.waitedMs > 1000) entry.note = `waited ${formatDuration(load.waitedMs)} for load ${load.load.toFixed(1)}`
      }
      console.log(`[native-nightly] ${step.id}: ${step.title}`)
      if (step.kind === 'wait') {
        await new Promise((done) => setTimeout(done, step.ms))
        Object.assign(entry, { status: 'passed', durationMs: step.ms })
      } else if (step.kind === 'check') {
        const stepStarted = Date.now()
        Object.assign(entry, checks[step.check](step), { durationMs: Date.now() - stepStarted })
      } else {
        if (step.screenshotDir) mkdirSync(step.screenshotDir, { recursive: true })
        Object.assign(entry, await runCommandStep(step, join(options.outDir, 'logs', `${step.id}.log`)))
        if (step.kind === 'suite') {
          try {
            Object.assign(entry, collectSuite(step, options.outDir))
          } catch (error) {
            entry.note = [entry.note, error.message].filter(Boolean).join('; ')
          }
        }
        if (step.kind === 'setup' && entry.status !== 'passed') setupFailed = step.id
      }
      console.log(`[native-nightly] ${step.id}: ${entry.status}${entry.counts ? ` (${entry.counts.passed} passed, ${entry.counts.failed} failed, ${entry.counts.skipped} skipped)` : ''}${entry.durationMs != null ? ` in ${formatDuration(entry.durationMs)}` : ''}`)
      write()
    }
  } finally {
    // Always, also after a failure or Ctrl-C: nothing booted by the nightly stays up.
    for (const shutdown of plan.filter((step) => step.kind === 'shutdown')) {
      const entry = { id: shutdown.id, kind: shutdown.kind, title: shutdown.title }
      report.steps.push(entry)
      Object.assign(entry, await runCommandStep(shutdown, join(options.outDir, 'logs', `${shutdown.id}.log`)))
      console.log(`[native-nightly] ${shutdown.id}: ${entry.status}`)
    }
    write()
  }
  const sums = totals(report)
  console.log(`[native-nightly] XCUITests: ${sums.passed} passed, ${sums.failed} failed, ${sums.skipped} skipped in ${formatDuration(report.durationMs)}${sums.failedSteps.length ? `; failed steps: ${sums.failedSteps.join(', ')}` : ''}`)
  console.log(`[native-nightly] ${relative(repoRoot, join(options.outDir, 'SUMMARY.md'))}`)
  process.exitCode = interrupted ? 130 : sums.failed || sums.failedSteps.length ? 1 : 0
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
