import { objectSchemas, validateObjectFields, type ObjectFieldSchema } from '../domain/objectSchemas'
import { routineReads, routineReadsSummary, type RoutineReadScope } from '../domain/routineReads'
import { cronNeverRuns, cronWhenLabel, nextCronRun, parseCronExpression, validateCronExpression, type CronSchedule } from '../domain/cron'
import { chatToolRoutineOffMessage } from '../domain/chatToolApproval'
import { nowDate } from '../domain/dateKeys'
import { formatLocalDate } from '../domain/dateDisplay'
import { deviceTimeZone, formatZonedClock, isKnownTimeZone, timeZonePlaceName } from '../domain/dateKeys'
import { deviceAssignmentChoice, deviceAssignmentField, deviceAssignmentRunsHere, type DeviceAssignmentOption } from '../domain/deviceAssignment'
import { routineRunRowTitle } from '../domain/liveObjectLabel'
import { routineRunStatusChip, routineRunTriggerChip } from '../domain/routineRunChips'
import { routineRunDiffLabel, routineRunErrorLine } from '../domain/routineRunDiff'
import { routineBaselineProblem } from '../domain/routineDue'
import { resolveRoutineModel, routineModelLabel } from '../domain/routineModel'
import { missingProviderKeyMessage } from '../domain/providerApiKeys'
import type { ModelConfig, ProviderKind, RoutineRecord } from '../domain/types'
import { remotePickerModels } from '../config/appConfig'
import { listRowItem } from '../components/dockItem'
import type { DockListItem, DockListMore, WorkspaceOpenMode } from './types'
import { readModelListAvailabilityLabel } from './readModelListRows'
import { routineRunHistoryLimit, type RoutineRunHistory, type RoutineRunHistoryRow } from './routineReadModel'
import type { RoutineRunNowResult } from './routineRunNow'
import type { RoutineDeviceDirectory } from './routineDevices'

const routineModelProviders: readonly string[] = objectSchemas.routine.fields.find((field) => field.key === 'modelProvider')?.enumValues ?? []
/** The models the routine's Model picker offers: the remote ones whose provider the routine schema allows. */
export const routineModelOptions = remotePickerModels.filter((model) => routineModelProviders.includes(model.provider))

export type RoutinePanelModel = {
  draft: Record<string, string | boolean>
  title: string
  fieldErrors: Record<string, string>
  nextRunLabel: string
  lastRunLabel: string
  /** The model the routine runs with, from the runner's own resolver (RD-3), with a missing key inline. */
  modelLabel: string
  /** The Reads checkboxes' scopes (the draft's) and their one-line summary. */
  reads: RoutineReadScope[]
  readsSummary: string
}

export function routinePanelModel(record: RoutineRecord, deps: {
  draftField: <T>(id: string, field: string, fallback: T) => T
  now?: Date
  /** The newest run record ("Last run" is derived from it, RD-8). */
  lastRun?: RoutineRunHistoryRow
  /** The model a routine with none pinned runs with. */
  defaultModel: ModelConfig
  /** Which providers have a key saved on this device (null: not known). Checked only when the routine runs here. */
  providerKeyStatus?: Partial<Record<ProviderKind, boolean>> | null
  runsHere?: boolean
  /** The runner's IANA zone. Omit when it runs here. `null` or an unknown id stays unknown. */
  runnerTimeZone?: string | null
  /** The name of the Mac that runs it: "Next run" says where ("… on the Studio Mac", B14). */
  runnerName?: string
}): RoutinePanelModel {
  const name = deps.draftField(record.id, 'name', record.name)
  const cron = deps.draftField(record.id, 'cron', record.cron)
  const enabled = deps.draftField(record.id, 'enabled', record.enabled) === true
  const actionType = deps.draftField(record.id, 'actionType', record.actionType) as string
  const prompt = deps.draftField(record.id, 'prompt', record.prompt)
  const modelProvider = deps.draftField(record.id, 'modelProvider', record.modelProvider ?? '') as string
  const model = deps.draftField(record.id, 'model', record.model ?? '')
  const modelBaseUrl = deps.draftField(record.id, 'modelBaseUrl', record.modelBaseUrl ?? '')
  const assigned = deviceAssignmentField(String(deps.draftField(record.id, 'runsOnDeviceId', record.runsOnDeviceId ?? '') ?? ''))
  const writeApproval = deps.draftField(record.id, 'writeApproval', record.writeApproval ?? 'queue') as string
  const missedRun = deps.draftField(record.id, 'missedRun', record.missedRun ?? 'run') as string
  const draft: Record<string, string | boolean> = { name, cron, enabled, actionType, prompt, modelProvider, model, modelBaseUrl, writeApproval, missedRun }
  draft.runsOnDeviceId = assigned.runsOnDeviceId ?? ''
  const fieldErrors = validateObjectFields(objectSchemas.routine, { ...record, ...draft })
  const cronError = validateCronExpression(cron)
  if (cronError && !fieldErrors.cron) fieldErrors.cron = cronError
  if (!assigned.runsOnDeviceId) fieldErrors.runsOnDeviceId = 'Choose the device that runs this routine.'
  const baselineProblem = routineBaselineProblem(record)
  const nextRunAt = routineNextRunLabel(cron, enabled, deps.now ?? nowDate(), { runnerTimeZone: deps.runnerTimeZone })
  const nextRunLabel = deps.runnerName && enabled && routineNextRunHasTime(nextRunAt) ? `${nextRunAt} on ${deps.runnerName}` : nextRunAt
  const reads = routineReads({ reads: deps.draftField<unknown>(record.id, 'reads', record.reads) as string[] | undefined })
  return {
    draft,
    title: name.trim() || 'New routine',
    fieldErrors,
    nextRunLabel: baselineProblem && enabled ? `${nextRunLabel} · ⚠ ${baselineProblem}` : nextRunLabel,
    lastRunLabel: deps.lastRun?.generatedAt ? formatLocalDate(deps.lastRun.generatedAt, 'dateTime') : 'Never',
    modelLabel: routineModelLineLabel({
      actionType: actionType as RoutineRecord['actionType'],
      modelProvider: (modelProvider || undefined) as RoutineRecord['modelProvider'],
      model,
      modelBaseUrl,
    }, deps),
    reads,
    readsSummary: routineReadsSummary(reads),
  }
}

/** The next-run labels that are not a time (nothing to say "on <Mac>" after). */
const routineNextRunStates: ReadonlySet<string> = new Set(['Disabled', 'Invalid cron expression', 'Unknown time zone', 'This never runs'])

function routineNextRunHasTime(label: string): boolean {
  return !routineNextRunStates.has(label)
}

/**
 * The Model line: the resolver's label (RD-3), and when the routine runs on this device and
 * the provider it resolves to needs a key this device has not saved, that refusal inline
 * ("Default — Anthropic · claude · ⚠ Anthropic API key is not set. …"), before a run fails.
 */
function routineModelLineLabel(fields: Parameters<typeof routineModelLabel>[0], deps: { defaultModel: ModelConfig; providerKeyStatus?: Partial<Record<ProviderKind, boolean>> | null; runsHere?: boolean }): string {
  const label = routineModelLabel(fields, deps.defaultModel)
  if (!deps.runsHere || !deps.providerKeyStatus) return label
  const { provider } = resolveRoutineModel(fields, deps.defaultModel).model
  const missing = deps.providerKeyStatus[provider] === false ? missingProviderKeyMessage(provider) : null
  return missing ? `${label} · ⚠ ${missing}` : label
}

/** "Run on Mac now" is offered where the routine does not run (K4): the phone asks its Mac. */
export function routineCanRequestRun(record: Pick<RoutineRecord, 'runsOnDeviceId'>, localDeviceId: string): boolean {
  return Boolean(record.runsOnDeviceId?.trim()) && !deviceAssignmentRunsHere(record.runsOnDeviceId, localDeviceId)
}

/** The request's status line: asked, until a run record newer than the request lands. */
export function routineRunRequestLabel(record: Pick<RoutineRecord, 'runRequestedAt'>, lastRun: RoutineRunHistoryRow | undefined, runnerName: string): string {
  const requestedAt = record.runRequestedAt
  if (!requestedAt || (lastRun?.generatedAt && lastRun.generatedAt >= requestedAt)) return ''
  return `Asked ${runnerName || 'its Mac'} to run it at ${formatLocalDate(requestedAt, 'time')}. The report appears here when it runs.`
}

export function routineNextRunLabel(cron: string, enabled: boolean, now: Date, zones?: { runnerTimeZone?: string | null }): string {
  if (!enabled) return 'Disabled'
  let routine: CronSchedule
  try {
    routine = parseCronExpression(cron)
  } catch {
    // best-effort: an unparseable cron is labeled invalid
    return 'Invalid cron expression'
  }
  if (cronNeverRuns(routine)) return 'This never runs'
  const runner = zones?.runnerTimeZone
  const deviceZone = deviceTimeZone()
  if (runner === null || (typeof runner === 'string' && !isKnownTimeZone(runner))) return 'Unknown time zone'
  if (runner && runner !== deviceZone) {
    const next = nextCronRun(routine, now, runner)
    if (!next) return 'This never runs'
    const clock = formatZonedClock(next, runner)
    return clock ? `${clock} (${timeZonePlaceName(runner)} time)` : 'Unknown time zone'
  }
  const next = nextCronRun(routine, now)
  return next ? formatLocalDate(next.toISOString(), 'dateTime') : 'This never runs'
}

/** "Test run" is offered on the device that runs the routine, On or Off (RD-1). */
export function routineCanRunNow(record: Pick<RoutineRecord, 'runsOnDeviceId'>, localDeviceId: string): boolean {
  return deviceAssignmentRunsHere(record.runsOnDeviceId, localDeviceId)
}

/**
 * Zone for the next-run label. Omitted when the draft runs on this device;
 * otherwise the paired device's IANA zone, or null when that device has none.
 */
export function routineRunnerTimeZone(
  runsOnDeviceId: string | undefined,
  localDeviceId: string,
  directory: { paired: readonly { id: string; timeZone?: string }[] } | null,
): string | null | undefined {
  if (deviceAssignmentRunsHere(runsOnDeviceId, localDeviceId)) return undefined
  const owner = runsOnDeviceId?.trim() ?? ''
  const zone = directory?.paired.find((device) => device.id === owner)?.timeZone
  return zone || null
}

/** The recent-runs empty label. A read that has not succeeded replaces "No runs yet" (READ-5). */
export function routineRunHistoryEmptyLabel(history: RoutineRunHistory | undefined, runNowMessage: string): string {
  return readModelListAvailabilityLabel(history) ?? (runNowMessage || 'No runs yet')
}

/**
 * The run history lists the newest 10 runs; "Show all" lists every run kept (K3: the 30 newest
 * plus the pinned ones). The panel reads with this row limit.
 */
export function routineRunHistoryReadLimit(showAll: boolean, history: RoutineRunHistory | undefined): number {
  return showAll ? Math.max(routineRunHistoryLimit, history?.totalCount ?? 0) : routineRunHistoryLimit
}

/** The "Show all" button under the run history, while runs beyond the listed ones exist. */
export function routineRunHistoryMore(routineId: string, history: RoutineRunHistory | undefined, onShowAll: () => void): DockListMore | undefined {
  const total = history?.totalCount ?? 0
  if (!history || total <= history.rows.length) return undefined
  return { key: `routine-runs:${routineId}`, totalCount: total, label: 'Show all', onLoadMore: onShowAll }
}

/** What the history rows need beyond the read model: the loaded report bodies (diff, error line) and the row actions. */
export type RoutineRunHistoryRowDetails = {
  /** Report bodies by report id; a run whose body is not loaded yet shows no diff or error line. */
  bodies?: ReadonlyMap<string, string>
  /** Retry on a failed run's row: runs the routine again (Test run here, a request to its Mac elsewhere). Absent: no Retry. */
  retry?: () => void
  /** Compare on a row: the older run and this one side by side (the report compare panel). Absent: no Compare. */
  compare?: (olderReportId: string, reportId: string) => void
}

/**
 * Recent-runs rows for the routine panel (one per report, B14): a status chip, the trigger, the time, one muted
 * line (the failed run's first error line, else the diff against the previous run), Open (the row), and one row
 * action: Retry on a failed run, Compare (this run beside the previous one) on the rest. `routine` replaces a baked routine id in the title.
 */
export function routineRunHistoryItems(
  rows: readonly RoutineRunHistoryRow[],
  openReport: (id: string, mode?: WorkspaceOpenMode) => void,
  routine?: { id: string; label: string },
  details: RoutineRunHistoryRowDetails = {},
): DockListItem[] {
  return rows.map((row, index) => {
    // The run to compare with is the newest earlier run that produced a report body, not a failed one.
    const previous = rows.slice(index + 1).find((earlier) => earlier.status === 'ok')
    const body = details.bodies?.get(row.id)
    const previousBody = previous ? details.bodies?.get(previous.id) : undefined
    const line = body === undefined ? '' : row.status === 'error' ? routineRunErrorLine(body) : row.status === 'ok' ? routineRunDiffLabel(body, previousBody) : ''
    const trigger = routineRunTriggerChip(row.trigger)
    const rowAction = row.status === 'error'
      ? (details.retry ? { id: 'retry', label: 'Retry', onClick: details.retry } : undefined)
      : previous && details.compare ? { id: 'compare', label: 'Compare', onClick: () => details.compare?.(previous.id, row.id) } : undefined
    return listRowItem({
        id: row.id,
        kind: 'report',
        title: routine ? routineRunRowTitle(row.title || row.id, routine.id, routine.label) : (row.title || row.id),
        metaItems: [
          routineRunStatusChip(row.status),
          ...(row.approvalNote ? [{ id: 'approvals', label: row.approvalNote, tone: 'muted' as const }] : []),
          ...(trigger ? [trigger] : []),
          ...(row.generatedAt ? [{ id: 'generatedAt', label: formatLocalDate(row.generatedAt, 'dateTime'), tone: 'muted' as const }] : []),
        ],
        open: openReport,
        ...(line ? { excerpt: line } : {}),
        ...(rowAction ? { action: rowAction } : {}),
    })
  })
}

/** User-facing note for a "Run now" that did not produce a report ('' = none). */
export function routineRunNowMessage(result: RoutineRunNowResult): string {
  switch (result.status) {
    case 'ran': return ''
    case 'busy': return 'The routine is already running — try again in a moment.'
    case 'not-runner': return 'This routine runs on another device.'
    case 'lease-held': return 'Another window on this device runs routines for this vault.'
    case 'not-found': return 'Save the routine before test-running it.'
    case 'no-prompt': return 'Write a prompt before running this routine.'
    case 'failed': return 'The run could not write its report — see the Jobs panel.'
    case 'unavailable': return 'The routine is not running for this vault.'
    case 'disabled': return chatToolRoutineOffMessage
  }
}

const pairedDevicesUnreadableWarning = "Can't read your paired devices right now."

export type RoutineRunsOnChoice =
  | { editable: true; value: string; options: DeviceAssignmentOption[]; warning?: string }
  | { editable: false; label: string }

/**
 * The "Runs on" picker, from the DeviceAssignment owner (RD-5/6/15): this device plus every
 * paired device, empty and required when unassigned, an unknown owner as a warned option.
 * Read-only only until the device list has loaded.
 */
export function routineRunsOnChoice(runsOnDeviceId: string | undefined, directory: RoutineDeviceDirectory | null): RoutineRunsOnChoice {
  if (!directory) return { editable: false, label: runsOnDeviceId?.trim() ? 'Loading devices…' : 'Not assigned' }
  const choice = deviceAssignmentChoice(runsOnDeviceId, directory)
  // An unreadable paired list says so; it must not read as "that device was unpaired" or "no other Mac".
  return { editable: true, ...choice, ...(directory.pairedUnknown ? { warning: pairedDevicesUnreadableWarning } : {}) }
}

/** The schema's runsOnDeviceId field as a select over the given device ids. */
export function routineRunsOnSelectField(deviceIds: readonly string[]): ObjectFieldSchema {
  const field = objectSchemas.routine.fields.find((item) => item.key === 'runsOnDeviceId') as ObjectFieldSchema
  return { ...field, label: 'Runs on', type: 'enum', required: true, enumValues: [...deviceIds], ui: { ...field.ui, control: 'select' } }
}

/** A select field's shown text, from the kind's TOML. */
export function routineOptionLabel(fieldKey: 'writeApproval' | 'missedRun', value: string): string {
  return objectSchemas.routine.fields.find((field) => field.key === fieldKey)?.ui.optionLabels?.[value] ?? ''
}

/**
 * The iPhone routine page's read-only rows (B14, UI-2): the phone shows the routine and never
 * edits it; editing stays on the Mac. When, Reads, Model, Writes, On/Off and the Mac that runs it.
 */
export function routinePhoneSummaryRows(model: RoutinePanelModel, runsOnLabel: string): Array<[string, string]> {
  const writes = routineOptionLabel('writeApproval', String(model.draft.writeApproval))
  return [
    ['State', model.draft.enabled === true ? 'On' : 'Off'],
    ['When', cronWhenLabel(String(model.draft.cron))],
    ['Next run', model.nextRunLabel],
    ['Reads', model.readsSummary],
    ['Model', model.modelLabel],
    ['Writes', writes],
    ['Runs on', runsOnLabel || 'No Mac chosen'],
  ]
}
