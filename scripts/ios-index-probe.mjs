#!/usr/bin/env node
// The iPad device-index gate (READ-6, APP-5): builds the Debug simulator app (offline when the
// Swift package checkouts are already in its DerivedData), creates a FRESH iPad simulator, boots
// it headless (never Simulator.app), installs the app and runs DeviceIndexSimulatorProbe's phases
// in the real app process (ios/PoutinePlugins/Sources/PoutinePlugins/DeviceIndexSimulatorProbe.swift):
//
//   main        the fresh install's first launch: exactly one full build before the timing, then
//               a timed rebuild of 2,000 seeded tasks and 200 timed 50-row list pages from the web view
//   sqlite      the SQLite that runs (engine and the web view's reads) is the vendored pin
//   background  a sync while the app is in the background is indexed, and back in the
//               foreground the row is there with no rebuild
//   people      the iPad paper editor's people directory resolves handwriting through the owner
//               (exact, prefix, fuzzy, "me"; ambiguous text stays unresolved) and shows an id by
//               its current name after a rename
//   readerrors  a file the index cannot parse, or the device cannot read (mode 000), reaches the web view as the vaultReadErrors event and
//               the notice, and clears when fixed; previewFile presents a QuickLook controller
//   clouddeletion  the cloud-deletion bridge (SD2): a vault folder outside the app container is mounted,
//               a file another app removes is held and the plugin lists its question, Keep in History
//               leaves the file undeleted and Save as Deleted records the deletion
//   windows     a second iPad window on the same vault builds nothing; one write is one indexing
//               pass that both windows' web views see
//
// Each phase's JSON report (the app container's tmp folder) is checked against the assertions
// below and the `simulator` caps in config/ios-index-performance-targets.json. The simulator is
// deleted at the end, also on failure or Ctrl-C. Run by `npm run native:nightly`; not part of
// `npm test` or `npm run ci` (~10 min with a warm build).
//
//   npm run ios:index:probe                          build + fresh iPad + every phase
//   npm run ios:index:probe -- --no-build            reuse the last build
//   npm run ios:index:probe -- --budget              also enforce the wall-clock caps (rebuild, list pages): a quiet Mac only
//   npm run ios:index:probe -- --app <App.app>       a specific Debug simulator build (implies --no-build)
//   npm run ios:index:probe -- --device-type <id> --runtime <id> --keep --out DIR --dry-run
//
// Commit before building: mobile:sync stamps HEAD into the bundle (`-dirty` otherwise).
import { spawnSync } from 'node:child_process'
import { xcrunBin } from './lib/systemBins.mjs'
import { gitBin } from './lib/gitBin.mjs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatDuration, runWithTimeout, stepTimeoutsMs } from './lib/runWithTimeout.mjs'
import { sleep } from './lib/scriptBasics.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const minute = 60_000
export const bundleId = 'app.poutine.mobile'
export const derivedDataPath = 'ios/App/DerivedData/simulator-build-check'
export const defaultAppPath = `${derivedDataPath}/Build/Products/Debug-iphonesimulator/App.app`
export const defaultDeviceType = 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB'
/** The app's deployment target (ios/App/App/App.xcodeproj): older runtimes cannot install it. */
export const minimumRuntime = [26, 5]
/**
 * Run order: `main` must be the fresh install's first launch (its one full build is asserted);
 * `windows` last, because iPadOS restores the second window it opens on every later launch, and
 * with two windows the background phase's return to the foreground never reached the probe.
 */
export const probePhases = ['main', 'sqlite', 'background', 'people', 'readerrors', 'clouddeletion', 'windows']

export function parseIndexProbeArgs(argv, env = {}, now = new Date()) {
  const value = (flag) => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const app = value('--app')
  return {
    build: !argv.includes('--no-build') && !app,
    appPath: resolve(repoRoot, app ?? defaultAppPath),
    deviceType: value('--device-type') ?? env.POUTINE_INDEX_PROBE_DEVICE_TYPE ?? defaultDeviceType,
    runtime: value('--runtime') ?? env.POUTINE_INDEX_PROBE_RUNTIME ?? null,
    keep: argv.includes('--keep'),
    budget: argv.includes('--budget'),
    dryRun: argv.includes('--dry-run'),
    outDir: resolve(repoRoot, value('--out') ?? join('test-results', 'ios-index-probe', stamp(now))),
  }
}

/** 2026-10-17_0930 (local time). */
export function stamp(date) {
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`
}

/** The newest available iOS runtime at or above the deployment target, or the requested one. */
export function pickRuntime(runtimesJson, requested = null) {
  const runtimes = (runtimesJson.runtimes ?? []).filter((runtime) => runtime.isAvailable && /iOS/u.test(runtime.platform ?? runtime.name ?? ''))
  if (requested) {
    const match = runtimes.find((runtime) => runtime.identifier === requested || runtime.name === requested)
    if (!match) throw new Error(`No available iOS simulator runtime "${requested}".`)
    return match.identifier
  }
  const version = (runtime) => String(runtime.version ?? '').split('.').map(Number)
  const atLeast = (parts) => parts[0] > minimumRuntime[0] || (parts[0] === minimumRuntime[0] && (parts[1] ?? 0) >= minimumRuntime[1])
  const usable = runtimes.filter((runtime) => atLeast(version(runtime)))
    .sort((a, b) => version(b)[0] - version(a)[0] || (version(b)[1] ?? 0) - (version(a)[1] ?? 0))
  if (!usable.length) throw new Error(`No available iOS simulator runtime ${minimumRuntime.join('.')} or newer.`)
  return usable[0].identifier
}

/**
 * The build: the mobile web bundle + cap sync (`npm run mobile:sync`), then the Debug simulator
 * app. With the package checkouts already in DerivedData, xcodebuild resolves nothing over the
 * network (the pinned Package.resolved versions, no update); without them it resolves them once.
 */
export function buildSteps({ offline }) {
  const xcodebuildArgs = [
    '-project', 'ios/App/App/App.xcodeproj', '-scheme', 'App', '-configuration', 'Debug',
    '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derivedDataPath,
    ...(offline ? ['-disableAutomaticPackageResolution', '-onlyUsePackageVersionsFromResolvedFile', '-skipPackageUpdates'] : []),
    'build',
  ]
  return [
    { id: 'mobile-sync', command: 'npm', args: ['run', 'mobile:sync'], timeoutMs: stepTimeoutsMs.mobileSync },
    { id: 'xcodebuild', command: 'xcodebuild', args: xcodebuildArgs, timeoutMs: stepTimeoutsMs.xcodebuildBuild, env: { POUTINE_SKIP_XCODE_WEB_BUNDLE: '1' } },
  ]
}

export function launchArgs(phase) {
  return ['-PoutineDeviceIndexProbe', `index-probe-${phase}.json`, '-PoutineDeviceIndexProbePhase', phase]
}

/** The `simulator` caps of config/ios-index-performance-targets.json and the vendored SQLite pin. */
export function loadExpectations(root = repoRoot) {
  const targets = JSON.parse(readFileSync(join(root, 'config/ios-index-performance-targets.json'), 'utf8')).simulator
  const pin = JSON.parse(readFileSync(join(root, 'swift/PoutineIndexCore/Sources/CSQLite/sqlite-version.json'), 'utf8'))
  return { targets, sqliteSourceId: pin.sourceId }
}

/** Every assertion over the phases' reports: `{ phase, check, ok, detail }`. */
/** The order evaluateReports lists the checks in (the phases run in probePhases order). */
const evaluatedPhases = ['main', 'sqlite', 'windows', 'people', 'readerrors', 'clouddeletion', 'background']

export function evaluateReports(reports, expectations) {
  return evaluatedPhases.flatMap((phase) => evaluatePhase(phase, reports[phase], expectations))
}

/** One check's line, as the summary and the live output print it. */
export function checkLine(result) {
  return `  ${result.ok ? 'PASS' : 'FAIL'}  ${result.phase.padEnd(10)} ${result.check} — ${result.detail}`
}

/** The checks of one phase's report: printed as soon as the phase ends, and again in the summary. */
export function evaluatePhase(phase, report, { targets, sqliteSourceId, budget = false }) {
  const results = []
  const check = (checkPhase, name, ok, detail) => results.push({ phase: checkPhase, check: name, ok: Boolean(ok), detail })
  const done = (donePhase) => {
    const ok = report?.status === 'done'
    check(donePhase, 'the probe phase finished', ok, report ? `status ${report.status}${report.error ? `: ${report.error}` : ''}` : 'no report')
    return ok ? report : null
  }

  if (phase === 'main') {
    const main = done('main')
    if (main) {
      check('main', 'first launch: exactly one full build', main.rebuildsBeforeTiming === 1, `rebuildsBeforeTiming ${main.rebuildsBeforeTiming}`)
      check('main', `seeded ${targets.seededTasks} tasks`, main.seeded === targets.seededTasks, `seeded ${main.seeded}`)
      check('main', 'the timed rebuild is one full build', main.rebuildCountDelta === 1, `rebuildCountDelta ${main.rebuildCountDelta}`)
      // Wall-clock caps are the budget class (scripts/lib/slowTests.mjs): load on the Mac moves
      // them, so a plain run only requires the timings to be measured and --budget enforces them.
      const cap = (name, measured, max, detail) => check('main', budget ? `${name} within ${max} ms` : `${name} measured (cap enforced with --budget)`, budget ? measured <= max : Number.isFinite(measured), detail)
      cap(`rebuild of ${targets.seededTasks} tasks`, main.rebuildMs, targets.rebuildMaxMs, `rebuildMs ${main.rebuildMs}`)
      const page = main.listPage ?? {}
      check('main', 'list pages answer 50 rows', !page.error && page.rows === 50, page.error ? `error ${page.error}` : `rows ${page.rows}`)
      cap('list page p50', page.p50, targets.listPageP50MaxMs, `p50 ${round(page.p50)} ms`)
      cap('list page p95', page.p95, targets.listPageP95MaxMs, `p95 ${round(page.p95)} ms, max ${round(page.max)} ms`)
    }

  }
  if (phase === 'sqlite') {
    const sqlite = done('sqlite')
    if (sqlite) {
      check('sqlite', 'the vendored header is the pin', sqlite.sqliteVendoredSourceId === sqliteSourceId, `vendored ${sqlite.sqliteVendoredSourceId}`)
      check('sqlite', 'the engine runs the pinned SQLite', sqlite.sqliteEngineSourceId === sqliteSourceId, `engine ${sqlite.sqliteEngineSourceId}`)
      check('sqlite', 'the web view reads through the pinned SQLite', sqlite.sqliteSchemeRead?.id === sqliteSourceId, `scheme read ${sqlite.sqliteSchemeRead?.id ?? sqlite.sqliteSchemeRead?.error}`)
    }

  }
  if (phase === 'windows') {
    const windows = done('windows')
    if (windows) {
      const views = Array.isArray(windows.twoWindowViews) ? windows.twoWindowViews : []
      check('windows', 'the second window builds nothing', windows.secondWindowRebuilds === 0, `secondWindowRebuilds ${windows.secondWindowRebuilds}`)
      check('windows', 'one write is one indexing pass', windows.twoWindowPathIndexed === 1, `twoWindowPathIndexed ${windows.twoWindowPathIndexed}, batches ${windows.twoWindowWriteBatches}`)
      check('windows', 'both windows see the write', views.length >= 2 && views.every((view) => view.hasRow === true && view.changes >= 1), JSON.stringify(views))
    }

  }
  if (phase === 'clouddeletion') {
    const cloud = done('clouddeletion')
    if (cloud) {
      const rounds = Array.isArray(cloud.cloudDeletionRounds) ? cloud.cloudDeletionRounds : []
      for (const [file, saves] of [['keep.txt', false], ['save.txt', true]]) {
        const got = rounds.find((candidate) => candidate.file === file) ?? {}
        const answer = saves ? 'Save as Deleted' : 'Keep in History'
        check('clouddeletion', `the plugin asks about ${file} and the "${answer}" answer settles the question`, typeof got.asked === 'string' && got.asked.includes(file) && got.answered === true && typeof got.pendingAfter === 'string' && !got.pendingAfter.includes(file), JSON.stringify(got))
        check('clouddeletion', `"${answer}" ${saves ? 'records' : 'does not record'} the deletion in history`, typeof got.historyDeleted === 'string' && got.historyDeleted.includes('true') === saves, `history ${got.historyDeleted}`)
      }
    }
  }
  if (phase === 'readerrors') {
    const errors = done('readerrors')
    if (errors) {
      check('readerrors', 'the web view hears vaultReadErrors for the unparseable file', typeof errors.readErrorHeard === 'string' && errors.readErrorHeard.includes('task_93000001.toml'), `heard ${errors.readErrorHeard}`)
      check('readerrors', 'the window shows the notice', errors.readErrorNotice === true, `notice ${errors.readErrorNotice}`)
      check('readerrors', 'the notice clears when the file is fixed', errors.readErrorNoticeCleared === true, `cleared ${errors.readErrorNoticeCleared}`)
      check('readerrors', 'a synced file the device cannot read (mode 000) reaches the web view as vaultReadErrors and the notice', typeof errors.unreadableHeard === 'string' && errors.unreadableHeard.includes('task_93000002.toml') && errors.unreadableNotice === true, `heard ${errors.unreadableHeard}, notice ${errors.unreadableNotice}`)
      check('readerrors', 'the unreadable file\'s notice clears when it is readable again', errors.unreadableNoticeCleared === true, `cleared ${errors.unreadableNoticeCleared}`)
      check('readerrors', 'previewFile presents QLPreviewController', errors.previewResolved === true && errors.previewController === 'QLPreviewController', `resolved ${errors.previewResolved}, top ${errors.previewController}`)
      check('readerrors', 'the frame check forwards the main frame and drops a sub-frame (SC2)', Array.isArray(errors.frameMessages) && errors.frameMessages.length === 1 && errors.frameMessages[0] === 'main', `frameMessages ${JSON.stringify(errors.frameMessages)}`)
    }
  }
  if (phase === 'people') {
    const people = done('people')
    if (people) {
      const resolved = { exact: people.peopleExact, prefix: people.peoplePrefix, fuzzy: people.peopleFuzzy, me: people.peopleMe }
      check('people', 'the paper editor resolves handwriting through the owner (exact, prefix, fuzzy, me)', Object.values(resolved).every((id) => id === 'person_probe_riley'), JSON.stringify(resolved))
      check('people', 'ambiguous handwriting stays unresolved', people.peopleAmbiguous === 'ambiguous:2', `peopleAmbiguous ${people.peopleAmbiguous}`)
      check('people', 'an assignee id shows its current name after a rename', people.peopleLabel === 'Augusta Morganson' && people.peopleRenamedLabel === 'Katherine Morganson', `label ${people.peopleLabel}, renamed ${people.peopleRenamedLabel}`)
    }

  }
  if (phase === 'background') {
    const background = done('background')
    if (background) {
      check('background', 'the background sync is indexed', background.backgroundPathIndexed === 1, `backgroundPathIndexed ${background.backgroundPathIndexed}`)
      check('background', 'the background entry hands the web layer the Z5 checkpoint and a flush request', ['poutineAppCheckpoint:sceneDidEnterBackground', 'poutineFlushUnsavedData:native:sceneDidEnterBackground'].every((event) => String(background.checkpointEvents).includes(event)), `checkpointEvents ${background.checkpointEvents}`)
      check('background', 'the foreground reads the synced row', background.foregroundHasRow === true, `foregroundHasRow ${background.foregroundHasRow}`)
      check('background', 'a window write between the sync report and its catch-up is read once', background.backgroundWindowPathIndexed === 1, `backgroundWindowPathIndexed ${background.backgroundWindowPathIndexed}`)
      check('background', 'no rebuild since launch', background.rebuildsSinceLaunch === 0, `rebuildsSinceLaunch ${background.rebuildsSinceLaunch}`)
    }
  }
  return results
}

function round(value) {
  return typeof value === 'number' ? Math.round(value * 100) / 100 : value
}

export function renderSummary(results, { simulator, durationMs }) {
  const failed = results.filter((result) => !result.ok)
  const lines = [`iOS device index probe on ${simulator}: ${failed.length ? `FAIL (${failed.length} of ${results.length} checks)` : `PASS (${results.length} checks)`} in ${formatDuration(durationMs)}`]
  for (const result of results) lines.push(checkLine(result))
  return lines.join('\n')
}

// --- Runner -----------------------------------------------------------------------------

function simctl(args, timeout = 2 * minute) {
  const result = spawnSync(xcrunBin, ['simctl', ...args], { encoding: 'utf8', timeout })
  if (result.status !== 0) throw new Error(`simctl ${args.join(' ')} failed: ${(result.stderr || result.error?.message || '').trim().slice(0, 400)}`)
  return result.stdout.trim()
}


function readReport(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // best-effort: a probe report that cannot be read is absent
    return null
  }
}

/** Polls the phase's report until `until(status)` or the deadline; the last report read. */
async function waitForReport(path, until, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let report = null
  while (Date.now() < deadline) {
    report = readReport(path) ?? report
    if (report && (until(report.status) || report.status === 'failed')) return report
    await sleep(1_000)
  }
  return report ? { ...report, status: report.status === 'done' ? 'done' : `timed out (last status ${report.status})` } : { status: 'timed out (no report)' }
}

async function runPhase(udid, phase, reportDir) {
  const reportPath = join(simctl(['get_app_container', udid, bundleId, 'data']), 'tmp', `index-probe-${phase}.json`)
  console.log(`[ios-index-probe] ${phase}: launching`)
  simctl(['launch', '--terminate-running-process', udid, bundleId, ...launchArgs(phase)])
  let report
  if (phase === 'background') {
      report = await waitForReport(reportPath, (status) => status === 'waiting-for-background', 8 * minute)
      if (report.status === 'waiting-for-background') {
        // Another app in front sends Poutine to the background, where the probe's sync lands.
        simctl(['launch', udid, 'com.apple.Preferences'])
        report = await waitForReport(reportPath, (status) => status === 'background-sync-done', 2 * minute)
        if (report.status === 'background-sync-done') {
          simctl(['launch', udid, bundleId])
          report = await waitForReport(reportPath, (status) => status === 'done', 2 * minute)
        }
      }
    } else {
      report = await waitForReport(reportPath, (status) => status === 'done', 10 * minute)
    }
    writeFileSync(join(reportDir, `${phase}.json`), `${JSON.stringify(report, null, 2)}\n`)
    console.log(`[ios-index-probe] ${phase}: ${report.status}`)
    return report
  }

  async function main() {
    const options = parseIndexProbeArgs(process.argv.slice(2), process.env)
    const offline = existsSync(join(repoRoot, derivedDataPath, 'SourcePackages', 'checkouts'))
    const runtime = pickRuntime(JSON.parse(simctl(['list', 'runtimes', '--json'])), options.runtime)
    if (options.dryRun) {
      console.log(JSON.stringify({ ...options, runtime, build: options.build ? buildSteps({ offline }) : [], phases: probePhases.map((phase) => ({ phase, launch: launchArgs(phase) })) }, null, 2))
      return 0
    }
    const expectations = { ...loadExpectations(), budget: options.budget }
    const started = Date.now()
    if (options.build) {
      const dirty = spawnSync(gitBin, ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).stdout.trim() !== ''
      if (dirty) console.warn('[ios-index-probe] the tree is dirty: commit first so mobile:sync stamps a clean SHA (AGENTS.md).')
      for (const step of buildSteps({ offline })) {
        console.log(`[ios-index-probe] ${step.id}: ${[step.command, ...step.args].join(' ')}`)
        const result = await runWithTimeout(step.command, step.args, { cwd: repoRoot, timeoutMs: step.timeoutMs, label: step.id, env: { ...process.env, ...step.env } })
        if (result.timedOut || result.status !== 0) throw new Error(`${step.id} ${result.timedOut ? 'timed out' : `failed (exit ${result.status ?? result.signal})`}`)
      }
    }
    if (!existsSync(options.appPath)) throw new Error(`No simulator build at ${options.appPath}: run without --no-build, or pass --app.`)
    const reportDir = join(options.outDir, 'reports')
    mkdirSync(reportDir, { recursive: true })

    const name = `Poutine index probe ${stamp(new Date())} ${process.pid}`
    const udid = simctl(['create', name, options.deviceType, runtime])
    console.log(`[ios-index-probe] created ${name} (${udid}) on ${runtime}`)
    let cleaned = false
    const cleanUp = () => {
      if (cleaned) return
      cleaned = true
      spawnSync(xcrunBin, ['simctl', 'shutdown', udid], { timeout: 2 * minute })
      if (options.keep) {
        console.log(`[ios-index-probe] kept the simulator ${udid} (--keep)`)
        return
      }
      const deleted = spawnSync(xcrunBin, ['simctl', 'delete', udid], { encoding: 'utf8', timeout: 2 * minute })
      console.log(`[ios-index-probe] deleted the simulator ${udid}${deleted.status === 0 ? '' : ` (delete failed: ${deleted.stderr?.trim()})`}`)
    }
    const onSignal = (signal) => {
      console.error(`[ios-index-probe] ${signal}: deleting the simulator`)
      cleanUp()
      process.exit(130)
    }
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
    const reports = {}
    try {
      // Headless: simctl boots the device without Simulator.app.
      simctl(['boot', udid], stepTimeoutsMs.simctlBoot)
      simctl(['bootstatus', udid, '-b'], stepTimeoutsMs.simctlBootstatus)
      simctl(['install', udid, options.appPath], 5 * minute)
      for (const phase of probePhases) {
        reports[phase] = await runPhase(udid, phase, reportDir)
        // Each check's line as soon as its phase is decided, not only in the end summary.
        for (const result of evaluatePhase(phase, reports[phase], expectations)) console.log(checkLine(result))
      }
      spawnSync(xcrunBin, ['simctl', 'terminate', udid, bundleId], { timeout: minute })
    } finally {
      cleanUp()
    }
    const results = evaluateReports(reports, expectations)
    const durationMs = Date.now() - started
    const summary = renderSummary(results, { simulator: `${options.deviceType.split('.').pop()} (${runtime.split('.').pop()})`, durationMs })
    writeFileSync(join(options.outDir, 'summary.json'), `${JSON.stringify({ runtime, deviceType: options.deviceType, targets: expectations.targets, results, durationMs }, null, 2)}\n`)
    console.log(summary)
    console.log(`[ios-index-probe] reports: ${reportDir}`)
    return results.every((result) => result.ok) ? 0 : 1
  }

  if (import.meta.main) {
    try {
      process.exit(await main())
    } catch (error) {
      console.error(`[ios-index-probe] ${error instanceof Error ? error.message : error}`)
      process.exit(1)
    }
  }
