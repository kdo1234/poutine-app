import type { ReportStatus, ReportTrigger, RoutineRecord } from '../domain/types'
import { recurringChainHeadPageLimit, type RecurringChainHead } from '../services/readModel/recurringChains'
import { isReadModelUnavailableError, type ReadModelReader, type ReadModelView } from '../services/readModel/client/types'
import { readListRows } from '../services/readModel/client/typedReads'
import type { ListQueryInput, ListQueryResult, ReadModelListRow } from '../services/readModel/types'
import { objectRecordsFromConfiguredReadModelRows, queryReadModelRows } from './readModelListRows'
import { compareCodePoints } from '../domain/compareCodePoints'
import { logRuntimeError } from '../services/logger'

/**
 * Read-model loaders for the routine. Routines are hydrated from SQLite list
 * rows, so every field the routine reads must be a `list` field in
 * `src/services/readModel/config.ts`; recurring chains come from the bounded
 * `recurringChainHeads` / `recurringOccurrenceTaken` operations (READ-1). The
 * routine tick reads through the vault's `ReadModelReader`; an unavailable read
 * model (no index loaded) answers nothing, and a failed query fails the tick.
 */
const routineListLimit = 200

/** The most chain-head pages one tick reads (a runaway guard: 200 heads a page). */
const recurringChainHeadMaxPages = 50

/** A list read, or null when the read model is unavailable (no index loaded). */
async function listRowsOrNull<K extends 'routine' | 'task' | 'report'>(reader: ReadModelReader | null | undefined, input: ListQueryInput<K>): Promise<ListQueryResult<ReadModelListRow<K>> | null> {
  if (!reader) return null
  try {
    return await readListRows(reader, input)
  } catch (error) {
    if (isReadModelUnavailableError(error)) return null
    throw error
  }
}

async function loadActiveRoutines(reader: ReadModelReader | null | undefined, enabled: 'yes' | 'all'): Promise<RoutineRecord[]> {
  const result = await listRowsOrNull(reader, {
    kind: 'routine',
    filters: { archive: 'active', enabled },
    page: { limit: routineListLimit, offset: 0 },
  })
  if (!result || result.error) return []
  return objectRecordsFromConfiguredReadModelRows('routine', result.rows)
}

export function loadRoutineRoutines(reader: ReadModelReader | null | undefined): Promise<RoutineRecord[]> {
  return loadActiveRoutines(reader, 'yes')
}

/** The routines with a Run on Mac now request (K4), on or off: a request runs an Off routine too. */
export async function loadRoutineRunRequests(reader: ReadModelReader | null | undefined): Promise<RoutineRecord[]> {
  return (await loadActiveRoutines(reader, 'all')).filter((routine) => Boolean(routine.runRequestedAt))
}

/** When the routine's newest run record was written (notes edited after it are "since the last run"); undefined when it has none or the read model can't answer. */
export async function loadRoutineLastRunAt(reader: ReadModelReader | null | undefined, routineId: string): Promise<string | undefined> {
  const result = await listRowsOrNull(reader, {
    kind: 'report',
    filters: { archive: 'withArchived', routineId },
    sort: [{ field: 'generatedAt', direction: 'desc' }],
    page: { limit: routineRunHistoryLimit, offset: 0 },
  })
  if (!result || result.error) return undefined
  // A list orders pinned rows first, so the newest is the largest of the read.
  return result.rows.map((row) => row.generatedAt ?? '').filter(Boolean).sort(compareCodePoints).at(-1)
}

/**
 * The occurrence of the routine's newest run record (its scheduled, catch-up or skipped
 * reports; a test run has no slot) that is not after `notAfter` (a record from a clock that was
 * ahead is passed over, routineFutureBaselineToleranceMs): undefined when it has none, null
 * when the read model can't answer (the routine then waits, READ-2).
 */
export async function loadRoutineLastRunOccurrence(reader: ReadModelReader | null | undefined, routineId: string, notAfter: Date): Promise<string | undefined | null> {
  // A list orders pinned rows first, so the newest occurrence is the largest of a bounded read.
  const result = await listRowsOrNull(reader, {
    kind: 'report',
    filters: { archive: 'withArchived', routineId },
    sort: [{ field: 'occurrence', direction: 'desc' }],
    page: { limit: routineRunPruneReadLimit, offset: 0 },
  })
  if (!result || result.error) return null
  return result.rows.map((row) => row.occurrence ?? '')
    .filter((occurrence) => occurrence && Date.parse(occurrence) <= notAfter.getTime())
    .sort(compareCodePoints).at(-1)
}

/** Runs kept per routine (K3); pinned runs are never pruned and do not count. */
export const routineRunRetention = 30
/** The most runs one prune reads (a bound, READ-1; a later run prunes the rest). */
const routineRunPruneReadLimit = 500

/**
 * The routine's runs past the retention count, oldest last: unpinned ones something doesn't link
 * to. Pinned and linked runs are never pruned and don't count toward the 30. Null when the read
 * model can't answer, so nothing is pruned (READ-2).
 */
export async function loadRoutineRunsToPrune(reader: ReadModelReader | null | undefined, routineId: string): Promise<string[] | null> {
  const result = await listRowsOrNull(reader, {
    kind: 'report',
    filters: { archive: 'withArchived', routineId },
    sort: [{ field: 'generatedAt', direction: 'desc' }],
    page: { limit: routineRunPruneReadLimit, offset: 0 },
  })
  if (!result || result.error || !reader) return null
  const unpinned = result.rows.filter((row) => !row.pinned)
  let linked: Set<string>
  try {
    linked = new Set((await reader.query('deleteBlockingRefs', { ids: unpinned.map((row) => row.id) })).map((ref) => ref.toId))
  } catch (error) {
    if (isReadModelUnavailableError(error)) return null
    throw error
  }
  return unpinned.filter((row) => !linked.has(row.id)).slice(routineRunRetention).map((row) => row.id)
}

/**
 * Every recurring chain due a successor today (its newest active member still has a rule
 * and is done or past due), read page by page (`pageLimit` rows a page; a test passes a small one); null when the read model can't answer.
 */
export async function loadRoutineRecurringChainHeads(reader: ReadModelReader | null | undefined, today: string, pageLimit = recurringChainHeadPageLimit): Promise<RecurringChainHead[] | null> {
  if (!reader) return null
  const heads: RecurringChainHead[] = []
  try {
    for (let page = 0; page < recurringChainHeadMaxPages; page += 1) {
      const rows = await reader.query('recurringChainHeads', { today, afterId: heads.at(-1)?.headId ?? '', limit: pageLimit })
      heads.push(...rows)
      if (rows.length < pageLimit) break
    }
  } catch (error) {
    if (isReadModelUnavailableError(error)) return null
    throw error
  }
  return heads
}

/** Whether the chain rooted at `rootId` already has the occurrence of `date`; null when the read model can't answer. */
export async function routineRecurringOccurrenceTaken(reader: ReadModelReader | null | undefined, rootId: string, date: string): Promise<boolean | null> {
  if (!reader) return null
  try {
    return await reader.query('recurringOccurrenceTaken', { rootId, date })
  } catch (error) {
    logRuntimeError('index.recurring_occurrence_failed', error)
    return null
  }
}

/** One past run of a routine, for the routine panel's run history. */
export type RoutineRunHistoryRow = {
  id: string
  title: string
  status: ReportStatus
  trigger?: ReportTrigger
  generatedAt?: string
  /** Writes the run queued, when status is needs-approval. */
  approvalNote?: string
}

export const routineRunHistoryLimit = 10

/** A routine's reports (archived ones too: they are still past runs), newest first. */
function routineRunHistoryInput(routineId: string, limit: number): ListQueryInput<'report'> {
  return {
    kind: 'report',
    filters: { archive: 'withArchived', routineId },
    sort: [{ field: 'generatedAt', direction: 'desc' }],
    page: { limit, offset: 0 },
  }
}

export type RoutineRunHistory = {
  rows: RoutineRunHistoryRow[]
  /** Every run the read model holds for the routine (the panel lists the newest `routineRunHistoryLimit`). */
  totalCount?: number
  /** Set until the read answers (READ-5). Empty rows are then not "no runs yet". */
  loading?: boolean
  /** Set when the read model can't answer (READ-5). Empty rows are then not "no runs yet". */
  error?: string
}

const reportTriggers: ReadonlySet<string> = new Set<ReportTrigger>(['scheduled', 'catch-up', 'test', 'chat', 'phone-request'])

function isReportTrigger(value: unknown): value is ReportTrigger {
  return typeof value === 'string' && reportTriggers.has(value)
}

function routineRunHistoryRows(rows: readonly ReadModelListRow<'report'>[]): RoutineRunHistoryRow[] {
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status === 'error' || row.status === 'skipped' || row.status === 'needs-approval' ? row.status : 'ok',
    ...(isReportTrigger(row.trigger) ? { trigger: row.trigger } : {}),
    ...(row.generatedAt ? { generatedAt: row.generatedAt } : {}),
    ...(row.approvalNote ? { approvalNote: row.approvalNote } : {}),
  }))
}

/**
 * The most recent runs of one routine (the routine panel's run history), via the
 * report read model's `routineId` filter. A missing view or a failed read is
 * unavailable, not an empty history (READ-5). No routine id is not an index failure.
 */
export function loadRoutineRunHistory(view: ReadModelView | null | undefined, routineId: string, limit = routineRunHistoryLimit): RoutineRunHistory {
  if (!routineId) return { rows: [] }
  const result = queryReadModelRows(view, routineRunHistoryInput(routineId, limit))
  if (result.loading) return { rows: [], loading: true }
  if (result.error) return { rows: [], error: result.error }
  return { rows: routineRunHistoryRows(result.rows), totalCount: result.totalCount }
}
