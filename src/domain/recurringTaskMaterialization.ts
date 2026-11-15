import { isCalendarDateKey, nowDate } from './dateKeys'
import { idSafePartOrEmpty } from './ids'
import { nextRecurrenceDate, parseTaskRecurrence } from './taskRecurrence'
import type { TaskRecord } from './types'
import { pushToMapList } from './mapList'
import { recordWithDefaults } from './newRecord'

/**
 * Recurring-task successor materialization (pure).
 *
 * A chain is every task whose `recurrenceSourceId` names its root, plus the root (the first
 * occurrence, whose own id is the root). Membership does not depend on the recurrence rule:
 * only the newest non-archived member of a chain can spawn a successor, and only while it
 * still has a rule and is finished ('done') or past its due date. Clearing the rule on the
 * newest occurrence therefore stops the series, and re-running the step is idempotent: once a
 * successor exists it is the newest member and is itself not yet finished. Archived members
 * still count as existing occurrences, so archiving an instance skips that occurrence instead
 * of recreating it.
 *
 * Deleted instances leave no file behind, so each generating task records the due date it
 * generated (`recurrenceSuccessorDate`, written by the scheduler after the successor is
 * saved). That date also counts as an existing occurrence: deleting an instance skips it for
 * good, and the series resumes with the first occurrence after it once its date has passed.
 *
 * An unfinished head whose due date lapsed is archived as `skipped` when its successor is
 * created (decision D2, J10-1): an ignored series keeps one open occurrence, never a new open
 * copy every day. Only the known open statuses (`new`, `open`) and `done` recur: a status from
 * another tool (`cancelled`) or a skipped occurrence never spawns one (FR23), and neither does
 * a rule or due date that cannot be read (FR24: `2026-02-30` and `weekly:monkey` are invalid,
 * never rolled or guessed).
 *
 * A successor's id is derived from the chain root and its due date
 * (`recurringSuccessorId`), never random: two devices that both generate the same occurrence
 * create the same file (create-only), so they converge on one task instead of two. Membership is
 * by `recurrenceSourceId`. A chain whose root file is absent is a deleted series: it spawns
 * nothing (the service checks), and old vaults have no claim (Product Rules).
 */
export type RecurringTaskGeneration = {
  successor: TaskRecord
  /** The chain member that generated it — stamp its `recurrenceSuccessorDate`. */
  predecessorId: string
  /** The chain root (`successor.recurrenceSourceId`). */
  rootId: string
  /** The predecessor lapsed unfinished: it is archived with status `skipped` when it is stamped (D2). */
  skipsPredecessor: boolean
}

const recurringStatuses: ReadonlySet<string> = new Set(['new', 'open', 'done'])

/** The chain root of a task: its `recurrenceSourceId`, or its own id for the first occurrence. */
export function recurringChainRootId(task: Pick<TaskRecord, 'id' | 'recurrenceSourceId'>): string {
  return task.recurrenceSourceId?.trim() || task.id
}

/** Chain roots whose whole-series delete is running in this window: the materializer spawns nothing from them. Device-local memory. */
export const seriesBeingDeleted = new Set<string>()

/** What Delete offers on a task in a series. The root with later occurrences can't go alone. */
export function taskDeleteChoice(task: { id: string; recurrenceSourceId?: string }, memberCount: number): 'plain' | 'occurrenceOrSeries' | 'seriesOnly' {
  if (memberCount <= 1) return 'plain'
  return task.recurrenceSourceId ? 'occurrenceOrSeries' : 'seriesOnly'
}

/** The deterministic id of the chain's occurrence due on `dueDate` (`task_<root>_<yyyymmdd>`). */
export function recurringSuccessorId(rootId: string, dueDate: string): string {
  const root = idSafePartOrEmpty(rootId.replace(/^task_/u, '')) || 'recurring'
  return `task_${root}_${dueDate.replaceAll('-', '')}`
}

/**
 * The successor `head` (the newest active member of the chain rooted at `rootId`) is due
 * today, or null: no rule (the series was stopped), not finished and not lapsed. The caller
 * still checks that the chain has no occurrence on `successor.dueDate` yet.
 */
export function recurringTaskGeneration(head: TaskRecord, rootId: string, today: string, nowIso = nowDate().toISOString()): RecurringTaskGeneration | null {
  if (head.archived || !recurringStatuses.has(head.status)) return null
  const rule = parseTaskRecurrence(head.recurrence ?? '')
  if (!rule) return null
  if (head.dueDate && !isCalendarDateKey(head.dueDate)) return null
  const finished = head.status === 'done'
  const lapsed = Boolean(head.dueDate && head.dueDate < today)
  if (!finished && !lapsed) return null
  const baseDate = head.dueDate || today
  let nextDueDate = nextRecurrenceDate(rule, baseDate)
  // Catch-up: collapse missed occurrences into one upcoming due date.
  while (nextDueDate < today) nextDueDate = nextRecurrenceDate(rule, nextDueDate)
  return { predecessorId: head.id, rootId, skipsPredecessor: !finished, successor: recordWithDefaults('task', {
    id: recurringSuccessorId(rootId, nextDueDate),
    name: head.name,
    status: 'new',
    assignees: [...head.assignees],
    // A team-owned series stays the team's.
    ...(head.assigneeTeams?.length ? { assigneeTeams: [...head.assigneeTeams] } : {}),
    ...(head.tags?.length ? { tags: [...head.tags] } : {}),
    dueDate: nextDueDate,
    urgent: head.urgent,
    projectId: head.projectId,
    parentTaskId: head.parentTaskId,
    recurrence: head.recurrence,
    recurrenceSourceId: rootId,
    createdAt: nowIso,
    updatedAt: nowIso,
    pinned: false,
    archived: false,
  }) }
}

/**
 * The predecessor's stamp once its successor exists, from the predecessor as its file holds it
 * when the stamp is written: `recurrenceSuccessorDate`, plus status `skipped` and archived (D2)
 * only while the file still holds the lapsed occurrence unfinished. A completion, archive or
 * other status change made after the generation was decided stands (S27).
 */
export function recurrencePredecessorStamp(
  current: Pick<TaskRecord, 'status' | 'archived'>,
  generation: Pick<RecurringTaskGeneration, 'skipsPredecessor'>,
  dueDate: string,
): Partial<TaskRecord> {
  const stillUnfinished = !current.archived && recurringStatuses.has(current.status) && current.status !== 'done'
  return { recurrenceSuccessorDate: dueDate, ...(generation.skipsPredecessor && stillUnfinished ? { status: 'skipped', archived: true } : {}) }
}

/** Whether `chain` already holds the occurrence of `date`: a member due then, or one that recorded generating it. */
function recurringChainHasOccurrence(chain: readonly TaskRecord[], date: string): boolean {
  return chain.some((task) => task.dueDate === date || task.recurrenceSuccessorDate === date)
}

/** The in-memory form of the step over whole chains (every member, archived and rule-less ones included). */
export function materializeRecurringTaskGenerations(
  chainMembers: readonly TaskRecord[],
  today: string,
  nowIso = nowDate().toISOString(),
): RecurringTaskGeneration[] {
  const chains = new Map<string, TaskRecord[]>()
  for (const task of chainMembers) {
    const root = recurringChainRootId(task)
    pushToMapList(chains, root, task)
  }
  const generations: RecurringTaskGeneration[] = []
  for (const [root, chain] of chains) {
    const active = chain.filter((task) => !task.archived)
    if (active.length === 0) continue
    const generation = recurringTaskGeneration(latestChainTask(active), root, today, nowIso)
    if (!generation || recurringChainHasOccurrence(chain, generation.successor.dueDate ?? '')) continue
    generations.push(generation)
  }
  return generations
}

export function materializeRecurringTaskSuccessors(chainMembers: readonly TaskRecord[], today: string, nowIso = nowDate().toISOString()): TaskRecord[] {
  return materializeRecurringTaskGenerations(chainMembers, today, nowIso).map((generation) => generation.successor)
}

/** The newest occurrence of a chain: due date, then creation time, then id (the read model's `recurringChainHeads` order). */
function latestChainTask(chain: readonly TaskRecord[]): TaskRecord {
  return [...chain].sort((left, right) => {
    const leftDue = left.dueDate ?? ''
    const rightDue = right.dueDate ?? ''
    if (leftDue !== rightDue) return leftDue < rightDue ? -1 : 1
    if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? -1 : 1
    return left.id < right.id ? -1 : 1
  }).at(-1) as TaskRecord
}
