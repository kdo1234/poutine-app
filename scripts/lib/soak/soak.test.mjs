import net from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { FlakyLink } from './flakyLink.mjs'
import { CONTENDED_FIELD, SoakLedger, checkConvergedVault, renderNote, renderTask, setTopLevelField, topLevelFields } from './model.mjs'
import { judgeTrend, linearSlope, seriesTrend } from './resources.mjs'
import { renderMarkdown, uniqueFindings } from './report.mjs'
import { launchedPid, newestFileMs } from './simLeg.mjs'
import { makeRng, parseSoakArgs } from '../../sync-soak.mjs'

const at = '2026-09-29T10:00:00.000Z'
const hot = 'task/task_demo_x.toml'
const hotSeed = renderTask({ id: 'task_demo_x', name: 'Seed', at })

function vault(entries) { return new Map(Object.entries(entries)) }

describe('soak model', () => {
  it('edits one top-level field and leaves the rest byte-identical', () => {
    const note = renderNote({ id: 'note_1', title: 'T', lines: ['name = "not a field"'], at })
    const edited = setTopLevelField(note, 'sequence', '7')
    expect(topLevelFields(edited).sequence).toBe('7')
    expect(edited.replace('sequence = 7', 'sequence = 0')).toBe(note)
    expect(setTopLevelField(hotSeed, 'recurrence', '"weekly"')).toContain('recurrence = "weekly"')
  })

  it('passes a vault that holds exactly the acknowledged writes', () => {
    const ledger = new SoakLedger({ seedPaths: [hot], hotPaths: [hot] })
    const own = renderTask({ id: 'task_a1', name: 'A1', at })
    ledger.ackOwned('task/task_a1.toml', 'soak-a', own)
    ledger.ackOwned('task/task_gone.toml', 'soak-b', renderTask({ id: 'task_gone', name: 'x', at }))
    ledger.ackOwned('task/task_gone.toml', 'soak-b', null)
    ledger.ackHot(hot, 'name', 'soak-a', '"A #1"')
    ledger.ackHot(hot, CONTENDED_FIELD, 'soak-a', '11')
    ledger.ackHot(hot, CONTENDED_FIELD, 'soak-b', '12')
    ledger.ackCapture('watchcap9x1', 'Watch')
    ledger.ackOwned('task/task_cap.toml', 'soak-a', renderTask({ id: 'task_cap', name: 'deskcap3x3', at }))
    ledger.ackCapture('deskcap3x3', 'desktop', { path: 'task/task_cap.toml' })
    ledger.ackOwned('task/task_cap.toml', 'soak-a', null)
    const files = vault({
      [hot]: setTopLevelField(setTopLevelField(hotSeed, 'name', '"A #1"'), CONTENDED_FIELD, '12'),
      'task/task_a1.toml': own,
      'task/task_inbox_1.toml': renderTask({ id: 'task_inbox_1', name: 'Soak Watch capture watchcap9x1', at }),
      'settings/settings.yaml': 'format: poutine.settings.v1\nvaultId: vault_x\n',
      'sync-resolutions.json': '{"watchcap9x1": 1}',
    })
    ledger.seedPaths.add('task/task_inbox_1.toml')
    expect(checkConvergedVault({ ledger, files, seedFiles: vault({ [hot]: hotSeed }), conflictInboxes: { 'soak-a': [{ objectPath: hot, pendingFields: [CONTENDED_FIELD], device: 'soak-b' }] } })).toEqual([])
  })

  it('reports loss, resurrection, stale fields, duplicates and leaks', () => {
    const ledger = new SoakLedger({ seedPaths: [hot], hotPaths: [hot] })
    ledger.ackOwned('task/task_lost.toml', 'soak-a', renderTask({ id: 'task_lost', name: 'L', at }))
    ledger.ackOwned('task/task_stale.toml', 'soak-c', renderTask({ id: 'task_stale', name: 'v2', at }))
    ledger.ackOwned('task/task_back.toml', 'soak-b', null)
    ledger.ackHot(hot, 'name', 'soak-a', '"A #2"')
    ledger.ackHot(hot, CONTENDED_FIELD, 'soak-a', '5')
    ledger.ackCapture('phonecap1x1', 'iPhone')
    ledger.ackCapture('deskcap2x2', 'desktop')
    const files = vault({
      [hot]: setTopLevelField(setTopLevelField(hotSeed, 'name', '"A #1"'), CONTENDED_FIELD, '99'),
      'task/task_stale.toml': renderTask({ id: 'task_stale', name: 'v1', at }),
      'task/task_back.toml': renderTask({ id: 'task_back', name: 'B', at }),
      'task/task_dup.toml': renderTask({ id: 'task_back', name: 'deskcap2x2', at }),
      'task/task_dup2.toml': renderTask({ id: 'task_dup2', name: 'deskcap2x2', at }),
      'task/x_conflict_soak-b.toml': 'title = "copy"\n',
      'note/marked.md': '<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n',
    })
    const checks = checkConvergedVault({ ledger, files, conflictInboxes: { 'soak-b': [{ objectPath: 'task/task_stale.toml', pendingFields: ['name'], device: 'soak-c' }] } })
    const summary = checks.map((finding) => `${finding.check} ${finding.path ?? ''}`)
    expect(summary).toEqual(expect.arrayContaining([
      'no-data-loss task/task_lost.toml',
      'no-data-loss task/task_stale.toml',
      'no-resurrection task/task_back.toml',
      `no-data-loss ${hot}`,
      'no-data-loss ',
      'no-duplicates task/task_dup.toml, task/task_dup2.toml',
      'no-conflict-leak task/x_conflict_soak-b.toml',
      'no-conflict-leak note/marked.md',
      'no-conflict-leak task/task_stale.toml',
    ]))
    expect(checks.filter((finding) => finding.path === hot).map((finding) => finding.detail).join('\n')).toMatch(/name = "A #1".*\n.*sequence = 99 was never written/u)
    expect(summary).toContain('no-duplicates task/task_back.toml, task/task_dup.toml')
  })
})

describe('soak resource trend', () => {
  const series = (minutes, rss, cpuPerMinute) => Array.from({ length: minutes + 1 }, (_, index) => ({ t: index * 60_000, rssMb: rss(index), cpuSeconds: index * cpuPerMinute }))

  it('fits a least-squares slope', () => {
    expect(linearSlope([{ x: 0, y: 1 }, { x: 1, y: 3 }, { x: 2, y: 5 }])).toBeCloseTo(2)
    expect(linearSlope([{ x: 0, y: 1 }])).toBe(0)
  })

  it('passes a flat helper and fails a leaking one', () => {
    const flat = seriesTrend(series(60, (minute) => 40 + (minute % 3), 3))
    expect(flat.cpuMeanPercent).toBeCloseTo(5)
    expect(judgeTrend('flat', flat)).toEqual([])
    const leaking = seriesTrend(series(60, (minute) => 40 + minute * 2, 3))
    expect(leaking.rssSlopeMbPerHour).toBeCloseTo(120, 0)
    expect(judgeTrend('leaky', leaking)[0]).toMatch(/RSS grows 120/u)
    const spinning = seriesTrend(Array.from({ length: 61 }, (_, index) => ({ t: index * 60_000, rssMb: 40, cpuSeconds: index * index * 0.5 })))
    expect(judgeTrend('spin', spinning).some((failure) => /CPU climbs/u.test(failure))).toBe(true)
  })

  it('does not fail on bursty but flat CPU', () => {
    let cpu = 0
    const bursty = Array.from({ length: 61 }, (_, index) => { cpu += index % 7 === 0 ? 40 : 1; return { t: index * 60_000, rssMb: 40, cpuSeconds: cpu } })
    expect(judgeTrend('bursty', seriesTrend(bursty))).toEqual([])
  })

  it('does not judge a lifetime that is too short', () => {
    expect(judgeTrend('short', seriesTrend(series(2, (minute) => 40 + minute * 50, 3)))).toEqual([])
  })
})

describe('soak flaky link', () => {
  it('forwards, refuses while down, and cuts live connections', async () => {
    const echo = net.createServer((socket) => { socket.on("error", () => {}); socket.pipe(socket) })
    await new Promise((resolve) => echo.listen(0, '127.0.0.1', resolve))
    const link = new FlakyLink({ from: 'a', to: 'b', targetPort: echo.address().port })
    const port = await link.listen()
    const roundTrip = () => new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('data', (data) => { resolve(String(data)); socket.destroy() })
      socket.once('close', () => resolve('closed'))
      socket.once('error', () => resolve('error'))
      socket.write('ping')
    })
    expect(await roundTrip()).toBe('ping')
    link.takeDown(60_000)
    expect(await roundTrip()).toMatch(/closed|error/u)
    link.heal()
    const live = net.connect(port, '127.0.0.1')
    await new Promise((resolve) => live.once('connect', resolve))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const closed = new Promise((resolve) => live.once('close', resolve))
    live.on('error', () => {})
    link.cut()
    await closed
    expect(link.stats).toMatchObject({ connections: 2, refused: 1, cuts: 2 })
    await link.close()
    await new Promise((resolve) => echo.close(resolve))
  })
})

describe('soak CLI', () => {
  it('defaults per mode and validates', () => {
    expect(parseSoakArgs(['--mode', 'smoke', '--seed', '3'], {})).toMatchObject({ mode: 'smoke', minutes: 5, checkEvery: 2, peers: 2, sims: false, seed: 3, maxLoad: 12 })
    expect(parseSoakArgs(['--mode', 'nightly'], {})).toMatchObject({ minutes: 60, sims: true, simMinutes: 10, caffeinate: true })
    expect(parseSoakArgs(['--mode', 'nightly', '--no-sims', '--minutes', '90'], {})).toMatchObject({ minutes: 90, sims: false })
    expect(parseSoakArgs([], { POUTINE_SOAK_MINUTES: '12', POUTINE_SOAK_SIMS: '1' })).toMatchObject({ minutes: 12, sims: true })
    expect(() => parseSoakArgs(['--peers', '1'], {})).toThrow(/peers/u)
    expect(() => parseSoakArgs(['--mode', 'forever'], {})).toThrow(/mode/u)
  })

  it('replays the same operation stream from a seed', () => {
    const draw = (seed) => { const rng = makeRng(seed); return Array.from({ length: 5 }, () => rng.weighted([['a', 1], ['b', 2], ['c', 3]])) }
    expect(draw(42)).toEqual(draw(42))
    expect(draw(42)).not.toEqual(draw(43))
  })

  it('reads the pid simctl launch prints', () => {
    expect(launchedPid('app.poutine.mobile: 4242\n')).toBe(4242)
    expect(launchedPid('')).toBe(0)
  })

  it('renders a summary with failures and dedupes repeated findings', () => {
    const checkpoints = [
      { index: 1, findings: [{ check: 'no-data-loss', path: 'x', detail: 'gone' }] },
      { index: 2, findings: [{ check: 'no-data-loss', path: 'x', detail: 'gone' }] },
    ]
    const findings = uniqueFindings(checkpoints)
    expect(findings).toEqual([{ check: 'no-data-loss', path: 'x', detail: 'gone', firstCheckpoint: 1, count: 2 }])
    const markdown = renderMarkdown({
      mode: 'smoke', passed: false, runId: 'r', seed: 1, startedAt: 's', finishedAt: 'f', wallMinutes: 5, opsMinutes: 5, gitSha: 'abc',
      peers: [{ id: 'soak-a', instances: 1 }], sim: null, ops: { total: 3, byKind: { edit_task: { ok: 3, count: 3 } }, conflicts: { seen: 1, resolved: 1, unexpected: 0 } },
      ledger: { acknowledgedWrites: 3, liveOwnedFiles: 1, deletedOwnedFiles: 0, captures: 0 },
      failures: ['no-data-loss: x — gone'], checkpoints: checkpoints.map((checkpoint) => ({ ...checkpoint, atMinutes: 1, converged: true, rounds: 1, convergeSeconds: 2, headsEqual: true, trackedFiles: 3, conflictEntries: 0, idleCpuMaxPercent: 0.1 })),
      findings, resources: [], network: { links: 6, connections: 1, refused: 0, cuts: 0, megabytes: 0 },
    })
    expect(markdown).toMatch(/# Sync soak — smoke — FAIL/u)
    expect(markdown).toMatch(/seen 2×/u)
  })
})

describe('simLeg newestFileMs', () => {
  it('surfaces a directory that cannot be read', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => newestFileMs('/no/such/poutine-newest-file-ms')).toThrow(/ENOENT/u)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})
