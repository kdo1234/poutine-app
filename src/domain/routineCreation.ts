import { localDateKey, nowDate, pad2 } from './dateKeys'
import { createBlankObjectRecord } from './objectCreation'
import { dailyBriefingPrompt } from './routinePrompts'
import { formatLocalDate } from './dateDisplay'
import type { ReportRecord, ReportStatus, ReportTrigger, RoutineRecord } from './types'

export type CreateBlankRoutineRecordInput = {
  id?: string
  now?: string
  /** Cmd-K typed name. A blank sidebar create keeps the default name. */
  name?: string
  /** The device that creates the routine — it runs it by default (owner
   *  decision: every routine names the device that runs it). */
  runsOnDeviceId?: string
}

export function createBlankRoutineRecord(input: CreateBlankRoutineRecordInput = {}): RoutineRecord {
  const typedName = input.name?.trim()
  return createBlankObjectRecord('routine', {
    ...(input.id ? { id: input.id } : {}),
    ...(typedName ? { name: typedName } : {}),
    ...(input.runsOnDeviceId ? { runsOnDeviceId: input.runsOnDeviceId } : {}),
  }, input.now ? new Date(input.now) : nowDate())
}

/** The 5 AM daily briefing preset: pre-filled cron and prompt. */
export function createDailyBriefingRoutineRecord(input: CreateBlankRoutineRecordInput = {}): RoutineRecord {
  return {
    ...createBlankRoutineRecord(input),
    name: 'Daily briefing',
    cron: '0 5 * * *',
    prompt: dailyBriefingPrompt(),
  }
}

export type CreateBlankReportRecordInput = {
  id?: string
  now?: string
}

export function createBlankReportRecord(input: CreateBlankReportRecordInput = {}): ReportRecord {
  return createBlankObjectRecord('report', input.id ? { id: input.id } : {}, input.now ? new Date(input.now) : nowDate())
}

export type CreateRoutineRunReportInput = {
  id?: string
  now?: string
  routineId: string
  routineName: string
  body: string
  status: ReportStatus
  trigger: ReportTrigger
  /** The slot this run is for (routineDue.ts `routineRunDecision`); a test run has none and
   *  is titled by `startedAt`. Titles use its local date (not the UTC date of `now`), and it
   *  seeds the deterministic id — see `routineRunReportId`. */
  occurrence?: Date
  startedAt: Date
  /** Writes the run queued instead of making (status `needs-approval`). */
  approvalNote?: string
  /** The model that answered (provider/model) and the run's length in milliseconds. */
  model?: string
  durationMs?: number
  /** The scopes the run read. */
  reads?: readonly string[]
}

/** UTC `YYYYMMDDTHHmmZ` slot key. A manual run adds seconds (`YYYYMMDDTHHmmssZ`). */
function occurrenceSlotKey(occurrence: Date, withSeconds = false): string {
  const date = `${occurrence.getUTCFullYear()}${pad2(occurrence.getUTCMonth() + 1)}${pad2(occurrence.getUTCDate())}`
  const time = `${pad2(occurrence.getUTCHours())}${pad2(occurrence.getUTCMinutes())}${withSeconds ? pad2(occurrence.getUTCSeconds()) : ''}`
  return `${date}T${time}Z`
}

/**
 * A deterministic report id from the routine and the occurrence that
 * triggered the run (not from a random id or "now"): two windows or devices
 * that both catch up the same missed occurrence compute the same id, and the
 * report is saved create-only, so the second run finds the slot taken instead
 * of creating a duplicate report or writing over the first.
 */
export function routineRunReportId(routineId: string, occurrence: Date): string {
  const routineSuffix = routineId.replace(/^routine_/, '')
  return `report_${routineSuffix}_${occurrenceSlotKey(occurrence)}`
}

/**
 * The report id of a manual "Run now" started at `startedAt`: to the second and marked
 * `manual`, so it never equals a scheduled slot's id (a slot's report is never taken or
 * replaced by a manual run in the same minute).
 */
export function routineManualRunReportId(routineId: string, startedAt: Date): string {
  const routineSuffix = routineId.replace(/^routine_/, '')
  return `report_${routineSuffix}_${occurrenceSlotKey(startedAt, true)}_manual`
}

/**
 * The report id of a Run on Mac now request made at `requestedAt` (K4): one per request, so
 * the runner that finds it written never runs the request again.
 */
export function routineRequestRunReportId(routineId: string, requestedAt: Date): string {
  const routineSuffix = routineId.replace(/^routine_/, '')
  return `report_${routineSuffix}_${occurrenceSlotKey(requestedAt, true)}_request`
}

/** What a run with no slot is called in its title. */
const unslottedRunLabels: Partial<Record<ReportTrigger, string>> = { 'phone-request': 'Run on Mac now', chat: 'Chat run' }

/** The run record's title: the routine and the slot's day, and for a catch-up or a skipped slot
 *  which slot it was and when it ran (F7: "Missed 5:00 AM run (ran 7:24 PM)"). */
function routineRunReportTitle(input: CreateRoutineRunReportInput): string {
  const name = input.routineName || 'Routine'
  if (!input.occurrence) return `${name} · ${unslottedRunLabels[input.trigger] ?? 'Test run'} ${formatLocalDate(input.startedAt, 'dateTime')}`
  const day = localDateKey(input.occurrence)
  const slot = formatLocalDate(input.occurrence, 'time')
  if (input.status === 'skipped') return `${name} · ${day} · Skipped missed ${slot} run (next run soon)`
  if (input.trigger === 'catch-up') return `${name} · ${day} · Missed ${slot} run (ran ${formatLocalDate(input.startedAt, 'time')})`
  return `${name} · ${day}`
}

/** A run record of a routine (a report), linked back to its routine. */
export function createRoutineRunReportRecord(input: CreateRoutineRunReportInput): ReportRecord {
  const now = input.now ?? nowDate().toISOString()
  const id = input.id ?? (input.occurrence ? routineRunReportId(input.routineId, input.occurrence) : routineManualRunReportId(input.routineId, input.startedAt))
  return {
    ...createBlankReportRecord({ id, now }),
    title: routineRunReportTitle(input),
    body: input.body,
    routineId: input.routineId,
    generatedAt: now,
    status: input.status,
    trigger: input.trigger,
    ...(input.occurrence ? { occurrence: input.occurrence.toISOString() } : {}),
    ...(input.approvalNote ? { approvalNote: input.approvalNote } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    ...(input.reads?.length ? { reads: [...input.reads] } : {}),
  }
}
