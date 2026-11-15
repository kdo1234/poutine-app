import type { RoutineRecord } from './types'

/**
 * What a routine run reads (the routine panel's Reads checkboxes, R22b): explicit context
 * scopes, never a fixed briefing context or the whole people roster. The run's context is built
 * from these scopes only (src/app/routineReadsContext.ts), by name, never by id.
 */
export const routineReadScopes = [
  { id: 'overdue', label: 'Overdue tasks' },
  { id: 'dueToday', label: 'Tasks due today' },
  { id: 'urgent', label: 'Urgent tasks' },
  { id: 'thisWeek', label: 'Tasks due this week' },
  { id: 'notesSinceLastRun', label: 'Notes edited since the last run' },
  { id: 'people', label: 'People referenced' },
  { id: 'projects', label: 'Projects' },
] as const

export type RoutineReadScope = (typeof routineReadScopes)[number]['id']

/** The daily briefing's scopes, and what a routine file without a `reads` field reads. */
export const routineBriefingReads: readonly RoutineReadScope[] = ['overdue', 'dueToday', 'urgent']

/** The routine's scopes in table order. An id the app does not know is not read. */
export function routineReads(routine: Pick<RoutineRecord, 'reads'>): RoutineReadScope[] {
  const chosen: ReadonlySet<string> = new Set(routine.reads ?? routineBriefingReads)
  return routineReadScopes.map((scope) => scope.id).filter((id) => chosen.has(id))
}

/** The `reads` value after one checkbox change, in table order. */
export function toggledRoutineReads(current: readonly RoutineReadScope[], scope: RoutineReadScope, checked: boolean): RoutineReadScope[] {
  const next = new Set(current)
  if (checked) next.add(scope)
  else next.delete(scope)
  return routineReadScopes.map((item) => item.id).filter((id) => next.has(id))
}

/** "Overdue tasks, tasks due today" (the panel's and the report header's Reads summary). */
export function routineReadsSummary(scopes: readonly RoutineReadScope[]): string {
  if (scopes.length === 0) return 'Nothing from the vault'
  const labels = routineReadScopes.filter((scope) => scopes.includes(scope.id)).map((scope) => scope.label)
  return labels.map((label, index) => (index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1))).join(', ')
}
