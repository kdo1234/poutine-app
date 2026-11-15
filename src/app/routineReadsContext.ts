import { queryTaskReadModelRows } from './taskReadModelRows'
import { queryProjectReadModelRows } from './projectReadModelRows'
import { queryObjectReadModelListRows } from './readModelListRows'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import { addDaysToDateKey } from '../domain/dateKeys'
import type { RoutineReadScope } from '../domain/routineReads'

/** A task as a run reads it: names, never ids (R22b), with its assignees. */
type RoutineReadsTask = {
  title: string
  dueDate: string
  urgent: boolean
  project: string
  assignees: string[]
}

type RoutineReadsNote = { title: string; edited: string; project: string; people: string[] }

/** Only the scopes the routine reads are present. `people` is the people those items name. */
export type RoutineReadsContext = {
  today: string
  overdue?: RoutineReadsTask[]
  dueToday?: RoutineReadsTask[]
  urgent?: RoutineReadsTask[]
  thisWeek?: RoutineReadsTask[]
  notesSinceLastRun?: RoutineReadsNote[]
  projects?: string[]
  people?: string[]
}

export type RoutineReadsInput = {
  scopes: readonly RoutineReadScope[]
  today: string
  /** The newest run's time: notes edited after it are read. No run yet: the last day. */
  since?: string
}

/** Rows per scope a run reads (a bounded read, READ-1). */
const routineReadsLimit = 25

type NamedRef = { name: string; exists: boolean }

function names(refs: readonly NamedRef[] | undefined): string[] {
  return (refs ?? []).filter((ref) => ref.exists && ref.name).map((ref) => ref.name)
}

function readsTask(row: { name: string; dueDate?: string; urgent: boolean; project?: NamedRef | null; assignees: readonly NamedRef[] }): RoutineReadsTask {
  return { title: row.name, dueDate: row.dueDate ?? '', urgent: row.urgent, project: row.project?.exists ? row.project.name : '', assignees: names(row.assignees) }
}

/**
 * SQL-backed routine run context from the routine's Reads scopes only: overdue (oldest due date
 * first), due today, urgent, due this week, notes edited since the last run, projects, and the
 * people the read items name — active (not done, not archived) work only. Never the whole
 * people roster or a fixed briefing, and never an id.
 */
export function buildRoutineReadsContext(readModel: ReadModelReader | null | undefined, input: RoutineReadsInput): Promise<RoutineReadsContext> {
  return readModel
    ? resolveReadModelView(readModel, (view) => routineReadsContextFromView(view, input))
    : Promise.resolve(routineReadsContextFromView(null, input))
}

function routineReadsContextFromView(view: ReadModelView | null, { scopes, today, since }: RoutineReadsInput): RoutineReadsContext {
  const reads = new Set(scopes)
  const tasks = (filters: Parameters<typeof queryTaskReadModelRows>[1]['filters']) => queryTaskReadModelRows(view, {
    today,
    filters: { archive: 'active', status: 'notDone', sort: 'due', direction: 'asc', ...filters },
    limit: routineReadsLimit,
  }).rows.map(readsTask)
  const context: RoutineReadsContext = { today }
  if (reads.has('overdue')) context.overdue = tasks({ due: 'overdue' })
  if (reads.has('dueToday')) context.dueToday = tasks({ due: 'today' })
  if (reads.has('urgent')) context.urgent = tasks({ priority: 'urgent' })
  if (reads.has('thisWeek')) {
    const weekEnd = addDaysToDateKey(today, 6)
    context.thisWeek = tasks({ due: 'upcoming' }).filter((task) => task.dueDate && task.dueDate <= weekEnd)
  }
  const notePeople: string[] = []
  if (reads.has('notesSinceLastRun')) {
    const after = since ?? `${addDaysToDateKey(today, -1)}T00:00:00.000Z`
    const rows = queryObjectReadModelListRows(view, {
      filters: { archive: 'active', sort: 'updated', direction: 'desc' },
      limit: routineReadsLimit,
    }, { kind: 'note' }).rows.filter((row) => row.updatedAt > after)
    context.notesSinceLastRun = rows.map((row) => {
      const people = names(row.people)
      notePeople.push(...people)
      return { title: row.title || 'Untitled note', edited: row.updatedAt, project: row.project?.exists ? row.project.name : '', people }
    })
  }
  if (reads.has('projects')) {
    context.projects = queryProjectReadModelRows(view, { today, filters: { archive: 'active' }, limit: routineReadsLimit }).rows.map((row) => row.name)
  }
  if (reads.has('people')) {
    const taskPeople = [context.overdue, context.dueToday, context.urgent, context.thisWeek].flatMap((list) => list ?? []).flatMap((task) => task.assignees)
    context.people = [...new Set([...taskPeople, ...notePeople])].sort((left, right) => left.localeCompare(right))
  }
  return context
}
