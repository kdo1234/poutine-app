import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeVault, removeFolder, tempFolder, writeVaultObject } from '../../electron/testFixtures/indexServiceFixtures'
import { bundledThreads, loadVaultId, messagePortClient, startLoadService, taskFixture, writeSeededVault } from '../../electron/testFixtures/indexServiceLoadHarness'
import type { IndexWriteResult } from '../../src/services/deviceIndex/protocol'

/**
 * The index service's real-time bench (`npm run test:perf`, not a gate): on REAL worker threads
 * through a real MessagePort (electron/testFixtures/indexServiceLoadHarness.ts), a list page and
 * a global search on a seeded index, a full rebuild of a vault from its files and a single-object
 * update, against the performance targets below. The gate's assertions about the same service
 * are counted, not timed: electron/indexService/indexService.load.test.ts and the rebuild's
 * linear-work test in src/services/deviceIndex/indexWriter.test.ts.
 * `POUTINE_INDEX_LOAD_REPORT=<file>` writes the measured numbers there.
 */

// POUTINE_INDEX_LOAD_TASKS / POUTINE_INDEX_LOAD_NOTES seed a bigger index for a measurement run.
const seededTasks = Number(process.env.POUTINE_INDEX_LOAD_TASKS) || 4_000
const seededNotes = Number(process.env.POUTINE_INDEX_LOAD_NOTES) || 2_000
// The rebuild's vault (files on disk, read by the real writer): 20 projects + 4 000 tasks + 2 000 notes by default.
const rebuildTasks = Number(process.env.POUTINE_INDEX_LOAD_REBUILD_TASKS) || 4_000
const rebuildNotes = Number(process.env.POUTINE_INDEX_LOAD_REBUILD_NOTES) || 2_000

/**
 * Performance targets (docs/technical-guide.md "Device Index Service", Tests): 3–4× the worst
 * p95 (for the rebuild, the worst run) measured on the development Mac over repeated runs,
 * alone and beside a parallel vitest run of the other suites, so a regression of that size
 * fails while the suite's normal load does not. The rebuild's target scales with the vault
 * (2 ms an object: 12 s for the default 6 020).
 */
const targets = { listPageP95Ms: 15, globalSearchP95Ms: 120, rebuildMsPerObject: 2, singleUpdateP95Ms: 50, fourTermSearch50kNotesP95Ms: 2_700 }

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

describe('index service real-time bench (real worker threads, MessagePort)', () => {
  let workDir = ''
  let threads: Awaited<ReturnType<typeof bundledThreads>>
  let loaded: Awaited<ReturnType<typeof startLoadService>>
  const report: Record<string, unknown> = {}

  beforeAll(async () => {
    workDir = tempFolder('poutine-index-bench-')
    threads = await bundledThreads()
    loaded = await startLoadService(workDir, threads, { tasks: seededTasks, notes: seededNotes })
    report.seeded = loaded.seed
  }, 120_000)

  afterAll(async () => {
    await loaded?.service.shutdown()
    if (process.env.POUTINE_INDEX_LOAD_REPORT) writeFileSync(process.env.POUTINE_INDEX_LOAD_REPORT, `${JSON.stringify(report, null, 2)}\n`)
    for (const folder of [workDir, threads?.bundleDir, loaded?.folder]) if (folder) removeFolder(folder)
  })

  it('answers a task list page and a global search through the MessagePort within the targets', async () => {
    const client = messagePortClient()
    loaded.service.handle({ type: 'connect', portId: 'latency', vaultIds: [loadVaultId] }, [client.servicePort])
    const timings: number[] = []
    for (let index = 0; index < 120; index += 1) {
      const started = performance.now()
      const outcome = await client.read('listRows', { input: { kind: 'task', filters: { archive: 'active' }, page: { limit: 50, offset: (index % 10) * 50 } } })
      timings.push(performance.now() - started)
      expect(outcome.ok).toBe(true)
    }
    const searches: number[] = []
    for (let index = 0; index < 40; index += 1) {
      const started = performance.now()
      const outcome = await client.read('globalSearchRows', { query: index % 2 ? 'harbor ridge' : 'lantern', options: { limit: 50 } })
      searches.push(performance.now() - started)
      expect(outcome.ok).toBe(true)
    }
    const list = { p50: percentile(timings.slice(20), 50), p95: percentile(timings.slice(20), 95) }
    const search = { p50: percentile(searches.slice(5), 50), p95: percentile(searches.slice(5), 95) }
    report.listPageMs = list
    report.globalSearchMs = search
    expect(list.p95).toBeLessThan(targets.listPageP95Ms)
    expect(search.p95).toBeLessThan(targets.globalSearchP95Ms)
    client.close()
  })

  it('rebuilds a seeded vault from its files through the real writer within the target', async () => {
    const rebuildRoot = makeVault(join(workDir, 'vault-rebuild'), 'vault_rebuild')
    const objects = writeSeededVault(rebuildRoot, rebuildTasks, rebuildNotes)
    await loaded.request({ type: 'open-vault', vaultId: 'vault_rebuild', root: rebuildRoot })
    const started = performance.now()
    const result = await loaded.request<IndexWriteResult>({ type: 'rebuild', vaultId: 'vault_rebuild', root: rebuildRoot, head: null })
    const elapsedMs = performance.now() - started
    report.rebuild = { objects, ms: Math.round(elapsedMs) }
    expect(result.read).toBe(objects)
    expect(elapsedMs).toBeLessThan(targets.rebuildMsPerObject * result.read)
  }, 180_000)

  it('indexes a single-object update (one saved file) within the target', async () => {
    const timings: number[] = []
    for (let index = 0; index < 60; index += 1) {
      const path = writeVaultObject(loaded.root, taskFixture(7, { name: `Task harbor saved ${index}`, updatedAt: `2026-10-0${1 + (index % 9)}T10:00:00.000Z` }))
      const started = performance.now()
      const result = await loaded.request<IndexWriteResult>({ type: 'apply', vaultId: loadVaultId, root: loaded.root, changes: [{ path, status: 'M' }], source: 'queue' })
      timings.push(performance.now() - started)
      expect(result.changed).toHaveLength(1)
    }
    const update = { p50: percentile(timings.slice(10), 50), p95: percentile(timings.slice(10), 95) }
    report.singleUpdateMs = update
    expect(update.p95).toBeLessThan(targets.singleUpdateP95Ms)
  })
})

/**
 * SQ10: a four-term global search over a 50 000-note index. Every seeded note holds all eight
 * seed words, so each term matches every note. The target is 3x the worst p95 (about 900 ms)
 * of three runs beside the commit gate on the development Mac.
 */
describe('index service four-term search over 50 000 notes', () => {
  let workDir = ''
  let threads: Awaited<ReturnType<typeof bundledThreads>>
  let loaded: Awaited<ReturnType<typeof startLoadService>>

  beforeAll(async () => {
    workDir = tempFolder('poutine-index-bench-sq10-')
    threads = await bundledThreads()
    loaded = await startLoadService(workDir, threads, { tasks: 0, notes: 50_000 })
  }, 300_000)

  afterAll(async () => {
    await loaded?.service.shutdown()
    for (const folder of [workDir, threads?.bundleDir, loaded?.folder]) if (folder) removeFolder(folder)
  })

  it('answers a four-term global search within the target', async () => {
    const client = messagePortClient()
    loaded.service.handle({ type: 'connect', portId: 'sq10', vaultIds: [loadVaultId] }, [client.servicePort])
    const timings: number[] = []
    for (let index = 0; index < 20; index += 1) {
      const started = performance.now()
      const outcome = await client.read('globalSearchRows', { query: 'harbor lantern meadow quartz', options: { limit: 50 } })
      timings.push(performance.now() - started)
      expect(outcome.ok).toBe(true)
    }
    const p95 = percentile(timings.slice(3), 95)
    if (process.env.POUTINE_INDEX_LOAD_REPORT) writeFileSync(`${process.env.POUTINE_INDEX_LOAD_REPORT}.sq10`, `${JSON.stringify({ fourTermSearchMs: { p95 } })}\n`)
    expect(p95).toBeLessThan(targets.fourTermSearch50kNotesP95Ms)
    client.close()
  }, 120_000)
})
