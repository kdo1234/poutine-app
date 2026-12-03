import { sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildSteps, checkLine, defaultDeviceType, evaluatePhase, evaluateReports, launchArgs, loadExpectations, parseIndexProbeArgs, pickRuntime, probePhases, renderSummary } from './ios-index-probe.mjs'

const expectations = { targets: { seededTasks: 2000, rebuildMaxMs: 6000, listPageP50MaxMs: 12, listPageP95MaxMs: 25 }, sqliteSourceId: 'PIN' }

/** Reports as DeviceIndexSimulatorProbe writes them on a passing run. */
function passingReports() {
  return {
    main: { status: 'done', rebuildsBeforeTiming: 1, seeded: 2000, rebuildCountDelta: 1, rebuildMs: 1400, listPage: { p50: 2.4, p95: 4.8, max: 9, rows: 50 } },
    sqlite: { status: 'done', sqliteVendoredSourceId: 'PIN', sqliteEngineSourceId: 'PIN', sqliteSchemeRead: { id: 'PIN', version: '3.53.1' } },
    windows: { status: 'done', secondWindowRebuilds: 0, twoWindowPathIndexed: 1, twoWindowWriteBatches: 1, twoWindowViews: [{ changes: 1, hasRow: true }, { changes: 2, hasRow: true }] },
    background: { status: 'done', backgroundPathIndexed: 1, backgroundWindowPathIndexed: 1, checkpointEvents: '["poutineAppCheckpoint:sceneDidEnterBackground","poutineFlushUnsavedData:native:sceneDidEnterBackground"]', foregroundHasRow: true, rebuildsSinceLaunch: 0 },
    readerrors: { status: 'done', readErrorHeard: '["task/task_93000001.toml"]', readErrorNotice: true, readErrorNoticeCleared: true, unreadableHeard: '["task/task_93000002.toml"]', unreadableNotice: true, unreadableNoticeCleared: true, frameMessages: ['main'], previewResolved: true, previewController: 'QLPreviewController' },
    clouddeletion: { status: 'done', cloudDeletionRounds: [{ file: 'keep.txt', asked: '[{"id":"a","paths":["keep.txt"]}]', answered: true, pendingAfter: '[]', historyDeleted: '[false]' }, { file: 'save.txt', asked: '[{"id":"b","paths":["save.txt"]}]', answered: true, pendingAfter: '[]', historyDeleted: '[true,false]' }] },
    people: { status: 'done', peopleExact: 'person_probe_riley', peoplePrefix: 'person_probe_riley', peopleFuzzy: 'person_probe_riley', peopleMe: 'person_probe_riley', peopleAmbiguous: 'ambiguous:2', peopleLabel: 'Augusta Morganson', peopleRenamedLabel: 'Katherine Morganson' },
  }
}

const failedChecks = (reports) => evaluateReports(reports, expectations).filter((result) => !result.ok).map((result) => `${result.phase}: ${result.check}`)

describe('ios-index-probe', () => {
  it('decides each phase\'s checks from its own report, so the probe prints them when the phase ends', () => {
    const reports = passingReports()
    reports.people = { status: 'failed', error: 'timeout' }
    const live = probePhases.flatMap((phase) => evaluatePhase(phase, reports[phase], expectations))
    const sorted = (results) => results.map(checkLine).sort()
    expect(sorted(live)).toEqual(sorted(evaluateReports(reports, expectations)))
    expect(evaluatePhase('people', reports.people, expectations).map(checkLine)).toEqual(['  FAIL  people     the probe phase finished — status failed: timeout'])
    expect(evaluatePhase('main', reports.main, expectations).every((result) => result.ok)).toBe(true)
  })

  it('enforces the wall-clock caps only in a --budget run, and always requires them measured', () => {
    const reports = passingReports()
    reports.main.rebuildMs = 13461
    reports.main.listPage.p95 = 90
    expect(failedChecks(reports)).toEqual([])
    const budgeted = evaluateReports(reports, { ...expectations, budget: true }).filter((result) => !result.ok).map((result) => `${result.phase}: ${result.check}`)
    expect(budgeted).toEqual(['main: rebuild of 2000 tasks within 6000 ms', 'main: list page p95 within 25 ms'])
    reports.main.rebuildMs = undefined
    expect(failedChecks(reports)).toEqual(['main: rebuild of 2000 tasks measured (cap enforced with --budget)'])
    expect(parseIndexProbeArgs(['--budget'], {}).budget).toBe(true)
    expect(parseIndexProbeArgs([], {}).budget).toBe(false)
  })

  it('parses flags: --app implies --no-build, an iPad by default, a dated output folder', () => {
    const options = parseIndexProbeArgs(['--app', 'out/App.app', '--keep'], {}, new Date(2026, 9, 17, 9, 5))
    expect(options).toMatchObject({ build: false, keep: true, dryRun: false, deviceType: defaultDeviceType })
    const slash = (path) => path.split(sep).join('/')
    expect(slash(options.appPath).endsWith('/out/App.app')).toBe(true)
    expect(slash(options.outDir).endsWith('/test-results/ios-index-probe/2026-10-17_0905')).toBe(true)
    expect(parseIndexProbeArgs([], {}).build).toBe(true)
    expect(defaultDeviceType).toMatch(/iPad/u)
  })

  it('runs main first (the fresh install\'s first launch), windows last, and passes each phase to the probe', () => {
    expect(probePhases).toEqual(['main', 'sqlite', 'background', 'people', 'readerrors', 'clouddeletion', 'windows'])
    expect(launchArgs('windows')).toEqual(['-PoutineDeviceIndexProbe', 'index-probe-windows.json', '-PoutineDeviceIndexProbePhase', 'windows'])
  })

  it('picks the newest iOS runtime at or above the deployment target', () => {
    const runtimes = { runtimes: [
      { identifier: 'ios-26-0', version: '26.0', platform: 'iOS', isAvailable: true },
      { identifier: 'ios-26-5', version: '26.5', platform: 'iOS', isAvailable: true },
      { identifier: 'ios-27-0', version: '27.0', platform: 'iOS', isAvailable: true },
      { identifier: 'ios-28-0', version: '28.0', platform: 'iOS', isAvailable: false },
      { identifier: 'watch-27', version: '27.0', platform: 'watchOS', isAvailable: true },
    ] }
    expect(pickRuntime(runtimes)).toBe('ios-27-0')
    expect(pickRuntime(runtimes, 'ios-26-5')).toBe('ios-26-5')
    expect(() => pickRuntime({ runtimes: [runtimes.runtimes[0]] })).toThrow(/26\.5 or newer/u)
  })

  it('builds offline only when the package checkouts are there', () => {
    const [, offline] = buildSteps({ offline: true })
    expect(offline.args).toEqual(expect.arrayContaining(['-disableAutomaticPackageResolution', '-onlyUsePackageVersionsFromResolvedFile', '-skipPackageUpdates', '-configuration', 'Debug']))
    const [sync, online] = buildSteps({ offline: false })
    expect(sync.args).toEqual(['run', 'mobile:sync'])
    expect(online.args).not.toContain('-disableAutomaticPackageResolution')
  })

  it('passes a run that meets every assertion and cap', () => {
    expect(failedChecks(passingReports())).toEqual([])
  })

  it('fails each assertion when its report says otherwise', () => {
    const reports = passingReports()
    reports.main.rebuildsBeforeTiming = 2
    reports.main.rebuildMs = 6001
    reports.main.listPage.p95 = 40
    reports.sqlite.sqliteEngineSourceId = 'system'
    reports.windows.secondWindowRebuilds = 1
    reports.windows.twoWindowPathIndexed = 2
    reports.windows.twoWindowViews[1].hasRow = false
    reports.background.backgroundWindowPathIndexed = 3
    reports.background.rebuildsSinceLaunch = 1
    reports.readerrors.readErrorNotice = false
    reports.readerrors.previewController = 'UIViewController'
    reports.readerrors.frameMessages = ['main', 'sub']
    reports.background.checkpointEvents = '[]'
    reports.people.peopleFuzzy = null
    reports.people.peopleAmbiguous = 'resolved'
    reports.people.peopleRenamedLabel = 'Augusta Morganson'
    expect(failedChecks(reports)).toEqual([
      'main: first launch: exactly one full build',
      'sqlite: the engine runs the pinned SQLite',
      'windows: the second window builds nothing',
      'windows: one write is one indexing pass',
      'windows: both windows see the write',
      'people: the paper editor resolves handwriting through the owner (exact, prefix, fuzzy, me)',
      'people: ambiguous handwriting stays unresolved',
      'people: an assignee id shows its current name after a rename',
      'readerrors: the window shows the notice',
      'readerrors: previewFile presents QLPreviewController',
      'readerrors: the frame check forwards the main frame and drops a sub-frame (SC2)',
      'background: the background entry hands the web layer the Z5 checkpoint and a flush request',
      'background: a window write between the sync report and its catch-up is read once',
      'background: no rebuild since launch',
    ])
  })

  it('fails a phase that did not finish, and says why', () => {
    const reports = passingReports()
    reports.windows = { status: 'failed', error: 'the second window never opened (1 web views)' }
    delete reports.background
    const results = evaluateReports(reports, expectations)
    expect(failedChecks(reports)).toEqual(['windows: the probe phase finished', 'background: the probe phase finished'])
    expect(renderSummary(results, { simulator: 'iPad', durationMs: 1000 })).toMatch(/FAIL {2}windows {4}the probe phase finished — status failed: the second window never opened/u)
  })

  it('reads the simulator caps and the vendored SQLite pin from the repo', () => {
    const loaded = loadExpectations()
    expect(loaded.targets).toMatchObject({ seededTasks: 2000 })
    expect(loaded.targets.rebuildMaxMs).toBeGreaterThan(0)
    expect(loaded.sqliteSourceId).toMatch(/^\d{4}-\d{2}-\d{2} /u)
  })

  it('fails the cloud-deletion and unreadable-file checks when the bridge or the read errors do not arrive', () => {
    const reports = passingReports()
    reports.clouddeletion.cloudDeletionRounds[1] = { ...reports.clouddeletion.cloudDeletionRounds[1], answered: false, historyDeleted: '[false]' }
    reports.readerrors = { ...reports.readerrors, unreadableHeard: '[]', unreadableNoticeCleared: false }
    expect(failedChecks(reports)).toEqual([
      'readerrors: a synced file the device cannot read (mode 000) reaches the web view as vaultReadErrors and the notice',
      'readerrors: the unreadable file\'s notice clears when it is readable again',
      'clouddeletion: the plugin asks about save.txt and the "Save as Deleted" answer settles the question',
      'clouddeletion: "Save as Deleted" records the deletion in history',
    ])
  })

  it('fails the unreadable-file check when only the notice is missing', () => {
    const reports = passingReports()
    reports.readerrors = { ...reports.readerrors, unreadableNotice: false }
    expect(failedChecks(reports)).toEqual(['readerrors: a synced file the device cannot read (mode 000) reaches the web view as vaultReadErrors and the notice'])
  })
})
