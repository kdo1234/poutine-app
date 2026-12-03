import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { taskRecordFixture } from '../../src/test/recordFixtures'
import { makeVault, removeFolder, tempFolder, writeVaultObject } from '../testFixtures/indexServiceFixtures'
import { bundledThreads, loadVaultId, messagePortClient, startLoadService, walBytes, writeSeededVault } from '../testFixtures/indexServiceLoadHarness'
import { startIndexService } from './indexService'
import type { IndexServiceEvent, IndexWriteResult } from '../../src/services/deviceIndex/protocol'
import { until } from '../../src/test/eventWaits'
import { at } from '../../src/test/at'

/**
 * The index service under load on REAL worker threads through a real MessagePort
 * (electron/testFixtures/indexServiceLoadHarness.ts): continuous reads from several clients while
 * the writer commits batch after batch. Asserts what is counted or bounded, never a wall-clock
 * time: the dispatcher's checkpoints keep the WAL bounded and reads keep flowing through them, a
 * full rebuild reads every file and leaves about one chunk of WAL, and a runaway read is cut at
 * its budget. The performance targets (list page, global search, rebuild per object, single
 * update) are the real-time bench, tests/perf/indexService.perf.test.ts (`npm run test:perf`);
 * the rebuild's linear work is counted in src/services/deviceIndex/indexWriter.test.ts.
 */

const pageSize = 4096
const walFrameLimit = 400
/** The writer's chunk on a small vault: 600 objects make three chunks, as 6,000 make three at the desktop's 2,000. */
const rebuildChunkSize = 200
/** PF12: the WAL a full rebuild leaves behind. */
const maxWalBytesAfterRebuild = 64 * 1024 * 1024

describe('index service under load (real worker threads, MessagePort)', () => {
  let workDir = ''
  let threads: Awaited<ReturnType<typeof bundledThreads>>
  let loaded: Awaited<ReturnType<typeof startLoadService>>

  beforeAll(async () => {
    workDir = tempFolder('poutine-index-load-')
    threads = await bundledThreads()
    loaded = await startLoadService(workDir, threads, { tasks: 400, notes: 200, walFrameLimit, rebuildChunkSize })
  })

  afterAll(async () => {
    await loaded?.service.shutdown()
    for (const folder of [workDir, threads?.bundleDir, loaded?.folder]) if (folder) removeFolder(folder)
  })

  it('rebuilds a vault from its files through the real writer, reading every file and leaving about one chunk of WAL', async () => {
    const rebuildRoot = makeVault(join(workDir, 'vault-rebuild'), 'vault_rebuild')
    const objects = writeSeededVault(rebuildRoot, 400, 200)
    await loaded.request({ type: 'open-vault', vaultId: 'vault_rebuild', root: rebuildRoot })
    const result = await loaded.request<IndexWriteResult>({ type: 'rebuild', vaultId: 'vault_rebuild', root: rebuildRoot, head: null })
    expect(result.errors).toEqual([])
    expect(result.read).toBe(objects)
    // PF12: the rebuild commits every chunk (200 objects here, 2,000 on the desktop), so the WAL it leaves holds about one chunk, not
    // the whole vault, and the TRUNCATE checkpoint after it empties the file.
    const walFrameBytes = 4_096 + 24
    await loaded.service.dispatcher.writesIdle()
    expect(result.walFrames * walFrameBytes).toBeLessThan(maxWalBytesAfterRebuild)
    // About one chunk's frames whatever the vault's size (one transaction for all of them leaves far more).
    expect(result.walFrames).toBeLessThan(1.5 * rebuildChunkSize)
    expect(walBytes(loaded.file)).toBe(0)
  })

  it('keeps the WAL bounded under continuous reads and writes, and reads keep flowing through each checkpoint', async () => {
    const { service, request, root, file } = loaded
    const clients = Array.from({ length: 6 }, (_, index) => {
      const client = messagePortClient()
      service.handle({ type: 'connect', portId: `load_${index}`, vaultIds: [loadVaultId, 'vault_rebuild'] }, [client.servicePort])
      return client
    })
    let stop = false
    let reads = 0
    let failures = 0
    const loops = clients.map(async (client, index) => {
      while (!stop) {
        const outcome = await client.read(index % 3 === 0 ? 'globalSearchRows' : 'listRows', index % 3 === 0
          ? { query: ['harbor', 'ember ridge', 'quartz'][reads % 3], options: { limit: 50 } }
          : { input: { kind: index % 2 ? 'note' : 'task', search: reads % 4 === 0 ? 'willow' : undefined, page: { limit: 50, offset: (reads % 20) * 25 } } })
        if (outcome.ok) reads += 1
        else failures += 1
      }
    })
    const paths = Array.from({ length: 40 }, (_, index) => `task/task_${String(index).padStart(5, '0')}.toml`)
    let maxWal = 0
    const readsAtCheckpoints: number[] = []
    let lastCheckpoints = 0
    for (let batch = 0; batch < 20; batch += 1) {
      for (const [index, path] of paths.entries()) {
        writeVaultObject(root, taskRecordFixture({ id: path.slice(5, -5), name: `Task harbor rewritten ${batch} ${index} ${'x'.repeat(200)}`, updatedAt: `2026-10-${String(1 + (batch % 28)).padStart(2, '0')}T10:00:00.000Z` }))
      }
      const result = await request<IndexWriteResult>({ type: 'apply', vaultId: loadVaultId, root, changes: paths.map((path) => ({ path, status: 'M' })), source: 'queue' })
      expect(result.changed).toHaveLength(paths.length)
      maxWal = Math.max(maxWal, walBytes(file))
      const checkpoints = service.dispatcher.stats.checkpoints
      if (checkpoints > lastCheckpoints) {
        lastCheckpoints = checkpoints
        readsAtCheckpoints.push(reads)
      }
    }
    await service.dispatcher.writesIdle()
    const readsBeforeStop = reads
    // Reads go on after the last write: wait for one more from each client, not for a time.
    while (reads < readsBeforeStop + clients.length && failures === 0) await new Promise((resolveWait) => setImmediate(resolveWait))
    stop = true
    await Promise.all(loops)
    for (const client of clients) client.close()

    const stats = service.dispatcher.stats
    expect(failures).toBe(0)
    expect(stats.checkpoints).toBeGreaterThan(1)
    // Bounded: the WAL never grows far past the limit (one batch beyond it, then it is truncated).
    expect(maxWal).toBeLessThan(walFrameLimit * pageSize * 3)
    // Reads kept flowing between checkpoints and after the last one.
    expect(readsAtCheckpoints.length).toBeGreaterThan(1)
    expect(readsAtCheckpoints.at(-1)).toBeGreaterThan(at(readsAtCheckpoints, 0))
    expect(reads).toBeGreaterThan(readsBeforeStop)
    expect(reads).toBeGreaterThan(100)
  })

  it('cuts a runaway read (a recursive CTE) at its budget on a real reader thread, and the next read and a checkpoint still run', async () => {
    // A service of its own: one reader, a short read budget.
    const runawayEvents: IndexServiceEvent[] = []
    const runawayFolder = tempFolder('poutine-index-runaway-')
    const runaway = await startIndexService({ folder: runawayFolder, spawnWriter: () => threads.startThread('indexWriterWorker.mjs'), spawnReader: () => threads.startThread('indexReaderWorker.mjs'), post: (event) => runawayEvents.push(event), readerCount: 1, readBudgetMs: 300, exit: () => undefined })
    let requestId = 1
    const ask = async (command: Record<string, unknown>) => {
      const id = requestId++
      runaway.handle({ ...command, requestId: id } as never)
      await until(() => runawayEvents.some((event) => event.type === 'reply' && event.requestId === id), 10)
    }
    const emptyVault = makeVault(join(workDir, 'runaway-vault'), loadVaultId)
    await ask({ type: 'open-vault', vaultId: loadVaultId, root: emptyVault })
    await ask({ type: 'rebuild', vaultId: loadVaultId, root: emptyVault, head: null })
    const client = messagePortClient()
    runaway.handle({ type: 'connect', portId: 'runaway', vaultIds: [loadVaultId] }, [client.servicePort])
    // Forty million rows: far past the 300 ms budget, so only the budget's cut answers `timeout`.
    const cut = await client.read('sqlConsole', { sql: 'with recursive c(x) as (select 1 union all select x + 1 from c where x < 40000000) select count(*) from c' })
    expect(cut).toMatchObject({ ok: false, reason: 'timeout' })
    // The next read runs on the reader that replaced the stuck one.
    const next = await client.read('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } })
    expect(next.ok).toBe(true)
    await expect(runaway.dispatcher.checkpoint()).resolves.toMatchObject({ log: expect.any(Number) })
    expect(runaway.dispatcher.stats.readsTimedOut).toBe(1)
    client.close()
    await runaway.shutdown()
    // The reader that overran its budget is stopped with Worker.terminate while it is still inside
    // sqlite. Windows keeps that file locked until the call returns; give the query time to end.
    removeFolder(runawayFolder, 400)
  })
})
