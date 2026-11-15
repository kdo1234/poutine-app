import { isTaskEvalNavTab } from '../domain/taskEvalNavTabs'

export { isTaskEvalNavTab }

const syncConflictNavViews = new Set(['sync', 'lan-sync'])

/** A sync nav row's conflict count, or null when the row is not sync or the count is zero. */
export function syncConflictBadgeCount(view: string, count: number | undefined): number | null {
  if (!syncConflictNavViews.has(view)) return null
  const value = count ?? 0
  return value > 0 ? value : null
}

/** The one accessible name for a sync conflict badge (sidebar and phone). */
export function syncConflictBadgeAccessibleText(count: number): string {
  const noun = count === 1 ? 'conflict needs' : 'conflicts need'
  return `${count} sync ${noun} attention`
}
