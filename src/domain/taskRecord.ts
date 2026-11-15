// Task field rules beyond the schema (KIND-2, the task kind's `recordNormalize`).
import type { RecordHooks } from './recordHooks'

/**
 * `statusBeforeCheck` is the status a linked checkbox checked the task from
 * (src/app/noteCheckboxProjection.ts). It holds only while the task stays done: a task
 * reopened another way (its panel, another device, a hand edit) drops it, so a later
 * uncheck of a task finished another way reopens it as `open`, not as a stale status.
 */
export function normalizeTaskStatusBeforeCheck<T extends { status?: unknown; statusBeforeCheck?: unknown }>(record: T): T {
  if (record.statusBeforeCheck === undefined || record.status === 'done') return record
  const { statusBeforeCheck: _dropped, ...output } = record
  return output as T
}

export const taskRecordHooks = { recordNormalize: normalizeTaskStatusBeforeCheck } satisfies RecordHooks
