import type { ReportStatus, ReportTrigger } from './types'

export type RoutineRunChip = { id: string; label: string; tone: 'success' | 'urgent' | 'muted' }

const statusChips: Record<ReportStatus, { label: string; tone: RoutineRunChip['tone'] }> = {
  ok: { label: 'Done', tone: 'success' },
  error: { label: 'Error', tone: 'urgent' },
  'needs-approval': { label: 'Needs approval', tone: 'urgent' },
  skipped: { label: 'Skipped', tone: 'muted' },
}

const triggerNames: Record<ReportTrigger, string> = { scheduled: 'Scheduled', test: 'Test run', 'catch-up': 'Catch-up', 'phone-request': 'Requested', chat: 'Chat run' }

/** What started a run, in words ('' when the record has no trigger). */
export function routineRunTriggerName(trigger: ReportTrigger | undefined): string {
  return trigger ? triggerNames[trigger] : ''
}

/** The status chip of a run: the routine's history rows and the report panel's header draw the same one. */
export function routineRunStatusChip(status: ReportStatus): RoutineRunChip {
  return { id: 'status', ...statusChips[status] }
}

/** The chip for what started a run; a scheduled run (the usual case) has none. */
export function routineRunTriggerChip(trigger: ReportTrigger | undefined): RoutineRunChip | undefined {
  return trigger && trigger !== 'scheduled' ? { id: 'trigger', label: triggerNames[trigger], tone: 'muted' } : undefined
}

/** "850 ms", "12 s", "2 min 5 s": how long a run took. '' when unknown. */
export function routineRunDurationLabel(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return ''
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`
  const seconds = Math.round(durationMs / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`
}
