import { formatLocalDate } from '../domain/dateDisplay'
import { routineRunRoutineLabel } from '../domain/routineDelete'
import { routineReads, routineReadsSummary } from '../domain/routineReads'
import { routineRunDurationLabel, routineRunTriggerName } from '../domain/routineRunChips'
import type { ReportRecord } from '../domain/types'
import { queryReadModelListRows, type ReadModelListQuerySource } from './readModelListRows'

export type ReportPanelModel = {
  title: string
  body: string
}

export function reportPanelModel(record: ReportRecord, deps: {
  draftField: <T>(id: string, field: string, fallback: T) => T
}): ReportPanelModel {
  return {
    title: deps.draftField(record.id, 'title', record.title).trim() || 'New report',
    body: deps.draftField(record.id, 'body', record.body),
  }
}

/** The routine name on a run. A read that has not answered uses `knownName`; a miss is "(deleted routine)". */
export function reportRoutineLabel(
  view: ReadModelListQuerySource | null | undefined,
  routineId: string | undefined,
  knownName?: string,
): string {
  const id = routineId?.trim() ?? ''
  if (!id) return ''
  const result = queryReadModelListRows(view, {
    kind: 'routine',
    filters: { id, archive: 'withArchived' },
    limit: 1,
  })
  const pending = Boolean(result.loading || result.error)
  const row = result.rows.at(0)
  return routineRunRoutineLabel({
    routineId: id,
    pending,
    resolvedName: pending ? null : row ? row.name : null,
    knownName,
  })
}

/** The run's header: the routine, what started it, the model, how long it took, what it read, and when. */
export function reportMetadataRows(record: ReportRecord, scheduleLabel: string, readsSummary: string): Array<[string, string | undefined]> {
  // No ID row: the header IdButton owns ID exposure (ui-component-strategy).
  // An unanswered label stays blank: never the raw routine id (F9).
  return [
    ['Routine', record.routineId && scheduleLabel ? scheduleLabel : undefined],
    ['Trigger', routineRunTriggerName(record.trigger) || undefined],
    ['Model', record.model || undefined],
    ['Duration', routineRunDurationLabel(record.durationMs) || undefined],
    ['Reads', readsSummary || undefined],
    ['Generated', record.generatedAt ? formatLocalDate(record.generatedAt, 'dateTime') : undefined],
  ]
}

/** The reads line of the header: the scopes this run read, as the runner recorded them. '' for a run that recorded none (a skipped run). */
export function reportReadsSummary(report: Pick<ReportRecord, 'reads'>): string {
  return report.reads ? routineReadsSummary(routineReads({ reads: report.reads })) : ''
}

/** The run to compare a report with: the newest earlier run that produced a report body (status ok), from newest-first history rows. */
export function reportCompareTargetId(rows: readonly { id: string; status: string }[], reportId: string): string | undefined {
  const index = rows.findIndex((row) => row.id === reportId)
  return index < 0 ? undefined : rows.slice(index + 1).find((row) => row.status === 'ok')?.id
}
