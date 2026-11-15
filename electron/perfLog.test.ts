import { existsSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installReadModelSchema, queryGlobalSearchRowsFromDb, upsertReadModelRows } from '../src/services/readModel'
import { setReadModelPerfNote } from '../src/services/readModel/readModelPerf'
import { nodeTestIndex, testReadModelDb } from '../src/test/readModelTestDb'
import { taskRecordFixture } from '../src/test/recordFixtures'
import { electronLogFilePath, enableElectronTestLogIsolation, poutineElectronLogger } from './logger'
import { installReadModelPerfLog, logPerfEvent, logServicePerf, resetPerfLogForTests, slowGitSyncMs } from './perfLog'
import { runWithIpcOp } from './trustedIpc'

describe('perf events', () => {
  let info: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    enableElectronTestLogIsolation()
    resetPerfLogForTests()
    installReadModelPerfLog()
    info = vi.spyOn(poutineElectronLogger, 'info')
  })

  afterEach(() => {
    setReadModelPerfNote(null)
    resetPerfLogForTests()
    info.mockRestore()
  })

  function perfCalls() {
    const calls = info.mock.calls as ReadonlyArray<readonly [unknown, ...unknown[]]>
    return calls.filter((call) => typeof call[0] === 'string' && (call[0] as string).startsWith('perf.'))
  }

  function searchDb() {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'task', taskRecordFixture({
      id: 'task_perf',
      name: 'Perf row',
      updatedAt: '2026-06-27T11:00:00.000Z',
    }), 'task/task_perf.toml')
    return db
  }

  /** First tick is the start; every later tick is the duration, so an inner read cannot shrink it. */
  function withSearchClock<T>(durationMs: number, run: () => T): T {
    let started = false
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      if (!started) {
        started = true
        return 0
      }
      return durationMs
    })
    try {
      return run()
    } finally {
      clock.mockRestore()
    }
  }

  it('logs nothing for a search that is not past 250 ms', () => {
    const db = searchDb()
    try {
      const file = electronLogFilePath()
      const before = existsSync(file) ? readFileSync(file, 'utf8').length : 0
      withSearchClock(250, () => runWithIpcOp('op-search-fast', () => {
        queryGlobalSearchRowsFromDb(db, 'needlephrase', { kinds: ['task'], limit: 5 })
      }))
      expect(perfCalls()).toEqual([])
      const added = existsSync(file) ? readFileSync(file, 'utf8').slice(before) : ''
      expect(added).not.toContain('perf.search')
      expect(added).not.toContain('needlephrase')
    } finally {
      db.close()
    }
  })

  it('logs perf.search with durationMs and op when a search is past 250 ms', () => {
    const db = searchDb()
    try {
      const file = electronLogFilePath()
      const before = existsSync(file) ? readFileSync(file, 'utf8').length : 0
      const rows = withSearchClock(251, () => runWithIpcOp('op-search', () => queryGlobalSearchRowsFromDb(db, 'needlephrase', { kinds: ['task'], limit: 5 })))
      expect(perfCalls()).toEqual([['perf.search', { durationMs: 251, count: rows.length, op: 'op-search' }]])
      const details = perfCalls()[0]?.[1] as Record<string, unknown>
      expect(Object.keys(details).sort()).toEqual(['count', 'durationMs', 'op'])
      expect(Object.values(details).filter((value) => typeof value === 'string')).toEqual(['op-search'])
      const added = readFileSync(file, 'utf8').slice(before)
      expect(added).toContain('perf.search')
      expect(added).toContain('op-search')
      expect(added).toContain('durationMs')
      expect(added).not.toContain('needlephrase')
      expect(added).not.toContain('task_perf')
      expect(added).not.toContain('task/task_perf')
    } finally {
      db.close()
    }
  })

  it('drops a service perf note\'s query text and keeps the count', () => {
    runWithIpcOp('op-service', () => {
      expect(logServicePerf('perf.search', { durationMs: 300, count: 4, query: 'needlephrase', path: '/tmp/vault/secret.md' })).toBe(true)
    })
    expect(perfCalls()).toEqual([['perf.search', { durationMs: 300, count: 4, op: 'op-service' }]])
    expect(logServicePerf('index_service.ready', { durationMs: 300 })).toBe(false)
  })

  it('logs perf.git_sync only past 5 s', () => {
    logPerfEvent('perf.git_sync', { durationMs: slowGitSyncMs, counts: { changedCount: 9 } })
    expect(perfCalls()).toEqual([])
    runWithIpcOp('op-git', () => logPerfEvent('perf.git_sync', { durationMs: slowGitSyncMs + 1, counts: { changedCount: 2 } }))
    expect(perfCalls()).toEqual([['perf.git_sync', { durationMs: slowGitSyncMs + 1, changedCount: 2, op: 'op-git' }]])
  })

  it('logs perf.startup_ready once', () => {
    logPerfEvent('perf.startup_ready', { durationMs: 12 })
    logPerfEvent('perf.startup_ready', { durationMs: 40 })
    expect(perfCalls()).toEqual([['perf.startup_ready', { durationMs: 12 }]])
  })
})
