import { describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => [] as string[])
vi.mock('../services/logger', async () => {
  const actual = await vi.importActual<typeof import('../services/logger')>('../services/logger')
  return { ...actual, logRuntimeError: (event: string) => { logged.push(event) } }
})
import { installReadModelSchema, upsertReadModelRows } from '../services/readModel/index'
import { createRoutineService } from '../services/routineService'
import { noRecurringChains } from '../test/routineVaultHarness'
import type { ReportRecord, RoutineRecord, TaskRecord } from '../domain/types'
import { ReadModelUnavailableError } from '../services/readModel/client/types'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { readModelListAvailabilityLabel, readModelListLoadingLabel } from './readModelListRows'
import { loadRoutineLastRunOccurrence, loadRoutineRunHistory, loadRoutineRunsToPrune, loadRoutineRecurringChainHeads, loadRoutineRoutines, routineRunRetention, routineRecurringOccurrenceTaken } from './routineReadModel'
import { testVaultReadModel } from '../test/readModelTestUtils'
import { nodeTestIndex, testReadModelDb } from '../test/readModelTestDb'
import { fakeReadModelView, testReadModelReader, testReadModelView } from '../test/readModelTestClient'
import { noteRecordFixture, routineRecord } from '../test/recordFixtures'
import { recordWithDefaults } from '../domain/newRecord'



async function readModelWith(records: RoutineRecord[]) {
  const index = nodeTestIndex()
  installReadModelSchema(testReadModelDb(index))
  for (const record of records) upsertReadModelRows(testReadModelDb(index), 'routine', record, `routine/${record.id}.toml`)
  return testReadModelReader(index)
}

describe('routine read-model loaders', () => {
  it('hydrates the per-routine model fields from real read-model rows', async () => {
    const [loaded] = await loadRoutineRoutines(await readModelWith([routineRecord({ id: 'routine_briefing1', name: 'Daily briefing', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'Summarize my day.', modelProvider: 'openai', model: 'gpt-routine', modelBaseUrl: 'http://models.local/v1', runsOnDeviceId: 'device_test', createdAt: new Date(2026, 6, 1, 8, 0).toISOString(), updatedAt: new Date(2026, 6, 1, 8, 0).toISOString(), pinned: false, archived: false })]))

    expect(loaded).toMatchObject({ modelProvider: 'openai', model: 'gpt-routine', modelBaseUrl: 'http://models.local/v1' })
  })

  it('runs a routine loaded from real read-model rows with its own model, not the app default', async () => {
    const index = await readModelWith([routineRecord({ id: 'routine_briefing1', name: 'Daily briefing', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'Summarize my day.', modelProvider: 'openai', model: 'gpt-routine', modelBaseUrl: 'http://models.local/v1', runsOnDeviceId: 'device_test', createdAt: new Date(2026, 6, 1, 8, 0).toISOString(), updatedAt: new Date(2026, 6, 1, 8, 0).toISOString(), pinned: false, archived: false })])
    const runModel = vi.fn(async () => ({ content: 'ok' }))
    await createRoutineService({
      acquireRunLease: async () => true,
      localDeviceId: () => 'device_test',
      loadRoutines: () => loadRoutineRoutines(index),
      readRoutine: async () => null,
      lastRunOccurrence: () => new Date(2026, 6, 5, 5, 0).toISOString(),
      ...noRecurringChains,
      saveObject: async () => undefined,
      patchObject: async () => undefined,
      runModel,
      defaultModel: () => ({ provider: 'ollama', model: 'app-default' }),
      publishJobs: () => undefined,
      now: () => new Date(2026, 6, 6, 9, 0),
    }).tick()

    expect(runModel).toHaveBeenCalledTimes(1)
    expect((runModel.mock.calls[0] as unknown[])[0]).toEqual({ provider: 'openai', model: 'gpt-routine', baseUrl: 'http://models.local/v1' })
  })

})

describe('run records in the read model (RD-8 last run, K3 retention)', () => {
  const run = (index: number, overrides: Partial<ReportRecord> = {}): ReportRecord => {
    const at = new Date(Date.UTC(2026, 5, 1 + index, 5, 0)).toISOString()
    return { id: `report_briefing1_${String(index).padStart(3, '0')}`, title: 'Daily briefing', body: '', status: 'ok', routineId: 'routine_briefing1', trigger: 'scheduled', occurrence: at, generatedAt: at, createdAt: at, updatedAt: at, pinned: false, archived: false, ...overrides }
  }
  async function reportsReader(reports: ReportRecord[]) {
    const index = nodeTestIndex()
    installReadModelSchema(testReadModelDb(index))
    for (const report of reports) upsertReadModelRows(testReadModelDb(index), 'report', report, `report/${report.id}.md`)
    return testReadModelReader(index)
  }

  it('the baseline is the newest occurrence, a pinned older run and a test run (no slot) aside', async () => {
    const reader = await reportsReader([run(1, { pinned: true }), run(3), run(2), run(9, { trigger: 'test', occurrence: undefined }), run(5, { routineId: 'routine_other001' })])
    const later = new Date(2026, 11, 1)
    await expect(loadRoutineLastRunOccurrence(reader, 'routine_briefing1', later)).resolves.toBe(run(3).occurrence)
    // A run stamped by a clock that was ahead is passed over.
    await expect(loadRoutineLastRunOccurrence(reader, 'routine_briefing1', new Date(run(2).occurrence as string))).resolves.toBe(run(2).occurrence)
    await expect(loadRoutineLastRunOccurrence(await reportsReader([]), 'routine_briefing1', later)).resolves.toBeUndefined()
    await expect(loadRoutineLastRunOccurrence(null, 'routine_briefing1', later)).resolves.toBeNull()
  })

  it('prunes the oldest unpinned runs past the retention count, never a pinned one', async () => {
    const runs = Array.from({ length: routineRunRetention + 3 }, (_, index) => run(index, { pinned: index === 0 }))
    const pruned = await loadRoutineRunsToPrune(await reportsReader(runs), 'routine_briefing1')
    expect(pruned).toEqual([run(2).id, run(1).id])
  })

  it("prune skips linked reports and they don't count toward the 30", async () => {
    const runs = Array.from({ length: 35 }, (_, index) => run(index))
    const links = [runs[0], runs[10]].map((report, index) => noteRecordFixture({ id: `note_link${index}`, body: `see [r](poutine://object/${report?.id})` }))
    const index = nodeTestIndex()
    installReadModelSchema(testReadModelDb(index))
    for (const report of runs) upsertReadModelRows(testReadModelDb(index), 'report', report, `report/${report.id}.md`)
    for (const note of links) upsertReadModelRows(testReadModelDb(index), 'note', note, `note/${note.id}.md`)
    const pruned = await loadRoutineRunsToPrune(testReadModelReader(index), 'routine_briefing1')
    expect(pruned).toHaveLength(3)
    expect(pruned).not.toContain(run(0).id)
    expect(pruned).not.toContain(run(10).id)
  })

  it('prune returns null when deleteBlockingRefs is unavailable', async () => {
    const reader = await reportsReader(Array.from({ length: 35 }, (_, index) => run(index)))
    const unavailable = new ReadModelUnavailableError([])
    const failing = { ...reader, query: async (op: string, args: never) => {
      if (op === 'deleteBlockingRefs') throw unavailable
      return (reader.query as (op: string, args: never) => Promise<unknown>)(op, args)
    } } as unknown as typeof reader
    await expect(loadRoutineRunsToPrune(failing, 'routine_briefing1')).resolves.toBeNull()
  })
})

describe('recurring chains in the read model (READ-1: bounded, by chain)', () => {
  const base = { name: 'Water plants', assignees: [], urgent: false, recurrence: 'daily', createdAt: '2026-07-01T08:00:00.000Z', updatedAt: '2026-07-01T08:00:00.000Z' }
  const tasks = (records: TaskRecord[]) => testVaultReadModel(records.map((object) => ({ kind: 'task' as const, object })))

  it('answers the newest active member of each chain due a successor, whatever its rule', async () => {
    const index = await tasks([
      // Chain A: the newest member (random legacy id) is done.
      recordWithDefaults('task', { ...base, id: 'task_roota001', status: 'done', dueDate: '2026-07-04' }),
      recordWithDefaults('task', { ...base, id: 'task_x9k2m7q1', status: 'done', dueDate: '2026-07-05', recurrenceSourceId: 'task_roota001' }),
      // Chain B: stopped — the rule was cleared on the newest member.
      recordWithDefaults('task', { ...base, id: 'task_rootb001', status: 'done', dueDate: '2026-07-04' }),
      recordWithDefaults('task', { ...base, id: 'task_rootb001_20260705', status: 'done', dueDate: '2026-07-05', recurrence: '', recurrenceSourceId: 'task_rootb001' }),
      // Chain C: its newest member is still open and not due yet.
      recordWithDefaults('task', { ...base, id: 'task_rootc001', status: 'done', dueDate: '2026-07-05' }),
      recordWithDefaults('task', { ...base, id: 'task_rootc001_20260707', status: 'new', dueDate: '2026-07-07', recurrenceSourceId: 'task_rootc001' }),
      // Chain D: the newest member is archived (skipped), the one before it is the head.
      recordWithDefaults('task', { ...base, id: 'task_rootd001', status: 'done', dueDate: '2026-07-04' }),
      recordWithDefaults('task', { ...base, id: 'task_rootd001_20260705', status: 'new', dueDate: '2026-07-05', recurrenceSourceId: 'task_rootd001', archived: true }),
      // Lapsed, never finished.
      recordWithDefaults('task', { ...base, id: 'task_roote001', status: 'open', dueDate: '2026-07-01' }),
    ])
    expect(await loadRoutineRecurringChainHeads(testReadModelReader(index), '2026-07-06')).toEqual([
      { headId: 'task_rootd001', rootId: 'task_rootd001' },
      { headId: 'task_roote001', rootId: 'task_roote001' },
      { headId: 'task_x9k2m7q1', rootId: 'task_roota001' },
    ])
    expect(await loadRoutineRecurringChainHeads(testReadModelReader(null), '2026-07-06')).toBeNull()
  })

  it('pages past the 200-row bound', async () => {
    const index = await tasks(Array.from({ length: 450 }, (_, n) => recordWithDefaults('task', { ...base, id: `task_chain${String(n).padStart(4, '0')}`, status: 'done' as const, dueDate: '2026-07-05' })))
    const heads = await loadRoutineRecurringChainHeads(testReadModelReader(index), '2026-07-06')
    expect(heads).toHaveLength(450)
    expect(new Set(heads?.map((head) => head.headId)).size).toBe(450)
  })

  it('knows the occurrences a chain already has: members due then (archived too) and recorded generated dates', async () => {
    const index = await tasks([
      recordWithDefaults('task', { ...base, id: 'task_roota001', status: 'done', dueDate: '2026-07-04', recurrenceSuccessorDate: '2026-07-05' }),
      recordWithDefaults('task', { ...base, id: 'task_x9k2m7q1', status: 'new', dueDate: '2026-07-06', recurrenceSourceId: 'task_roota001', archived: true }),
      recordWithDefaults('task', { ...base, id: 'task_other001', status: 'new', dueDate: '2026-07-07' }),
    ])
    const reader = testReadModelReader(index)
    expect(await routineRecurringOccurrenceTaken(reader, 'task_roota001', '2026-07-04')).toBe(true)
    expect(await routineRecurringOccurrenceTaken(reader, 'task_roota001', '2026-07-05')).toBe(true)
    expect(await routineRecurringOccurrenceTaken(reader, 'task_roota001', '2026-07-06')).toBe(true)
    expect(await routineRecurringOccurrenceTaken(reader, 'task_roota001', '2026-07-07')).toBe(false)
    expect(await routineRecurringOccurrenceTaken(testReadModelReader(null), 'task_roota001', '2026-07-07')).toBeNull()
  })
})

describe('loadRoutineRunHistory — recent runs of one routine (U3)', () => {
  function report(id: string, routineId: string, generatedAt: string, overrides: Partial<ReportRecord> = {}): ReportRecord {
    return { id, title: `Briefing ${id}`, body: 'b', status: 'ok', routineId, generatedAt, createdAt: generatedAt, updatedAt: generatedAt, pinned: false, archived: false, ...overrides }
  }

  it('lists this routine\'s reports newest first, with status, and nothing from other routines', async () => {
    const index = nodeTestIndex()
    installReadModelSchema(testReadModelDb(index))
    const reports = [
      report('report_a', 'routine_briefing1', '2026-07-04T05:00:00.000Z'),
      report('report_b', 'routine_briefing1', '2026-07-06T05:00:00.000Z', { status: 'error' }),
      report('report_c', 'routine_briefing1', '2026-07-05T05:00:00.000Z', { archived: true }),
      report('report_other', 'routine_other', '2026-07-07T05:00:00.000Z'),
    ]
    for (const item of reports) upsertReadModelRows(testReadModelDb(index), 'report', item, `report/${item.id}.md`)
    const history = loadRoutineRunHistory(testReadModelView(index), 'routine_briefing1')

    expect(history.rows.map((row) => [row.id, row.status])).toEqual([['report_b', 'error'], ['report_c', 'ok'], ['report_a', 'ok']])
  })

  it('caps the list, and a missing view or a failed read is unavailable rather than an empty history (READ-5)', async () => {
    const index = nodeTestIndex()
    installReadModelSchema(testReadModelDb(index))
    for (let day = 1; day <= 12; day += 1) {
      const item = report(`report_${day}`, 'routine_briefing1', `2026-07-${String(day).padStart(2, '0')}T05:00:00.000Z`)
      upsertReadModelRows(testReadModelDb(index), 'report', item, `report/${item.id}.md`)
    }
    const history = loadRoutineRunHistory(testReadModelView(index), 'routine_briefing1', 5)
    expect(history.rows.map((row) => row.id)).toEqual(['report_12', 'report_11', 'report_10', 'report_9', 'report_8'])
    // K3: the total behind the cap is what the panel's "Show all" reads.
    expect(history.totalCount).toBe(12)
    const missing = loadRoutineRunHistory(null, 'routine_briefing1')
    expect(missing.rows).toEqual([])
    expect(readModelListAvailabilityLabel(missing)).toBe(readModelUnavailableMessage)
    expect(loadRoutineRunHistory(null, '')).toEqual({ rows: [] })
    expect(readModelListAvailabilityLabel(loadRoutineRunHistory(fakeReadModelView({}), 'routine_briefing1'))).toBe(readModelListLoadingLabel)
    expect(readModelListAvailabilityLabel(loadRoutineRunHistory(fakeReadModelView({ listRows: () => { throw new Error('closed') } }), 'routine_briefing1'))).toBe(readModelUnavailableMessage)
    expect(loadRoutineRunHistory(testReadModelView(index), 'routine_none')).toEqual({ rows: [], totalCount: 0 })
  })

  it('logs a failed occurrence read and answers unknown', async () => {
    const reader = { query: async () => { throw new Error('down') } }
    await expect(routineRecurringOccurrenceTaken(reader as never, 'routine_a', '2026-01-01')).resolves.toBeNull()
    expect(logged).toContain('index.recurring_occurrence_failed')
  })
})
