import { queryChatReadModelRows } from './chatReadModelRows'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { queryPersonReadModelRows } from './personReadModelRows'
import { queryProjectReadModelRows } from './projectReadModelRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { queryTranscriptReadModelRows } from './transcriptReadModelRows'
import { READ_MODEL_MAIN_LIST_LIMIT } from './readModelListRows'
import { chatSearchReadModelQueryPair, searchReadModelQueryPair } from './readModelQueryInputs'
import { calendarRowsForDate } from './calendarIndexRows'
import { calendarEntriesFromRows } from './calendarEntries'
import { formatLocalDate } from '../domain/dateDisplay'
import { enumOptionLabel } from '../domain/enumLabels'
import { excerptMayBeCut, noteDisplayTitle } from '../domain/references'
import { consentWords } from '../domain/consents'
import { chatToolArchive, chatToolLoadingError, chatToolPageLimit, chatToolPageOffset, chatToolProvenance, chatToolReadFailure, chatToolRowFields, chatToolUnavailableError, type ChatToolArchive } from '../domain/chatToolResults'
import { peopleContextDescription, peopleContextEveryoneLimit, peopleContextForText, peopleContextMentionedLimit, type PeopleContextPerson } from '../domain/peopleContext'
import { candidateFullName } from '../domain/personResolver'
import { defaultTaskListFilters, type TaskListFilters } from '../domain/taskListFilters'
import { vaultPathForObject } from '../domain/objectSchemas'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import { searchResultPayload } from '../services/searchRows'
import type { WorkspaceQueryTools, WorkspaceToolInput } from '../domain/workspaceQueryTools'

export type { WorkspaceQueryTools }

export type WorkspaceQueryToolsDeps = {
  /** The vault's read model (READ-7); null while none is open (the tools then answer unavailable). */
  readModel: ReadModelReader | null
  taskListToday: string
  /** A project's name, whole vault (the read model's reference resolution; READ-1). */
  projectNameFor: (value: string | undefined) => string
  personReferenceLabel: (value: string) => string
  currentUserId?: string
  /**
   * Device-local browser-history search (docs/in-app-browser-design.md).
   * Absent on platforms without the in-app browser (iOS / web).
   */
  searchBrowserHistory?: (query: string, limit?: number) => Promise<{ ok: true; rows: Array<{ url: string; title: string; visitedAt: string }> } | { ok: false; reason: 'consent-required' }>
  /**
   * Consent for sending browsing history to a model (B7,
   * docs/in-app-browser-design.md — browserHistoryConsented in consents.ts).
   * Off by default: without it, the tool refuses before ever calling
   * `searchBrowserHistory`.
   */
  browserHistoryConsentGranted?: boolean
}

/**
 * The people `query_people` answers `query` from: the current user and the people the
 * query mentions (`peopleMentionedIn`), or for an empty query the first page of everyone
 * (`personContextPage`) — bounded read-model queries in the order `peopleContextForText`
 * lists them, one more than it shows, so its answer over these people is its answer over
 * the whole vault. The person list rows when they cannot answer. Written against a view,
 * so the async tools and the extraction prompt (resolved over a reader) share it.
 */
export function workspacePeopleCandidates(view: ReadModelView | null | undefined, query: string, currentUserId: string, today: string): PeopleContextPerson[] {
  const text = String(query ?? '').trim()
  const alias = text.toLowerCase()
  const states = [
    ...(currentUserId ? [view?.state('personCandidatesByIds', { ids: [currentUserId] })] : []),
    ...(alias === 'me' || alias === 'i' ? [] : [text
      ? view?.state('peopleMentionedIn', { text, limit: peopleContextMentionedLimit + 1 })
      : view?.state('personContextPage', { limit: peopleContextEveryoneLimit + 1 })]),
  ]
  if (states.every((state) => state?.status === 'success' && state.data)) {
    const seen = new Set<string>()
    return states.flatMap((state) => state?.data ?? []).filter((person) => !seen.has(person.id) && Boolean(seen.add(person.id)))
  }
  // Not answered yet: the next pass (async) or render has it.
  if (states.some((state) => state?.status === 'loading')) return []
  return queryPersonReadModelRows(view, {
    search: '',
    filters: { archive: 'withArchived', sort: 'name', direction: 'asc' },
    today,
    limit: READ_MODEL_MAIN_LIST_LIMIT,
  }).rows.map((row) => ({ id: row.id, firstName: row.firstName, lastName: row.lastName ?? '', emails: [], favorite: row.favorite === true }))
}

/** `query_people`'s answer over a list of people. */
export function workspacePeopleContext(people: readonly PeopleContextPerson[], query: string, currentUserId = '') {
  return peopleContextForText(people, query, currentUserId)
}

/**
 * The read-only workspace query tools (AI chat context, Anthropic native
 * tools, the sandbox bridge, the scheduler). Each read-model tool is async: its
 * body is written against a read-model view and resolved over the reader
 * (`resolveReadModelView`), so the same row helpers serve render and tools.
 */
/** A referenced object in a tool answer (KIND-3): its id, with its current name for reading; null when there is none. */
type QueryToolReference = { id: string; name: string } | null

function toolReference(id: string | undefined, name: string): QueryToolReference {
  return id ? { id, name: name || id } : null
}

function isToolReference(reference: QueryToolReference): reference is { id: string; name: string } {
  return reference !== null
}

export function createWorkspaceQueryTools(deps: WorkspaceQueryToolsDeps): WorkspaceQueryTools {
  const {
    readModel,
    taskListToday,
    projectNameFor, personReferenceLabel, currentUserId = '',
    searchBrowserHistory, browserHistoryConsentGranted = false,
  } = deps

  /** Runs a view-based tool body over the reader; without a read model every read answers unavailable. */
  function overReadModel<T>(compute: (view: ReadModelView | null) => T): Promise<T> {
    return readModel ? resolveReadModelView(readModel, compute) : Promise.resolve(compute(null))
  }

  function listed<T>(tool: string, totalCount: number, matchedCount: number, fallbackUsed: boolean, items: T[], limit: number, offset: number) {
    return {
      ok: true as const,
      ...searchResultPayload(totalCount, matchedCount, fallbackUsed, items),
      limit,
      offset,
      provenance: chatToolProvenance(tool),
    }
  }

  function dayTool(view: ReadModelView | null, date: string, archive: 'active' | 'withArchived' | 'archived') {
    if (!view) return chatToolReadFailure('query_day', chatToolUnavailableError('calendar'))
    const calendar = calendarRowsForDate(view, date, archive)
    if (calendar.availability === 'loading') return chatToolReadFailure('query_day', chatToolLoadingError())
    if (calendar.availability !== 'ready') return chatToolReadFailure('query_day', chatToolUnavailableError('calendar'))
    const { rows: entriesForDate, truncatedKinds } = calendar
    const entries = calendarEntriesFromRows(view, entriesForDate, taskListToday, () => undefined)
    return {
      ok: true as const,
      date,
      label: formatLocalDate(date, 'weekdayDate'),
      archive,
      totalCount: entries.length,
      truncatedKinds,
      provenance: chatToolProvenance('query_day'),
      items: entries.map((entry) => ({
        id: entry.id,
        title: entry.title,
        meta: entry.meta || null,
        overdue: Boolean(entry.overdue),
        status: entry.taskStatus || null,
        ...chatToolRowFields('query_day', { id: entry.id, kind: entry.kind }),
      })),
    }
  }

  function taskTool(view: ReadModelView | null, input: WorkspaceToolInput) {
    const record = asRecord(input)
    const query = queryText(input)
    const filters = {
      archive: chatToolArchive(record?.archive, record ? defaultTaskListFilters.archive : 'withArchived'),
      status: (typeof record?.status === 'string' ? record.status : record ? defaultTaskListFilters.status : 'all') as TaskListFilters['status'],
      due: (typeof record?.due === 'string' ? record.due : 'all') as TaskListFilters['due'],
      priority: (typeof record?.priority === 'string' ? record.priority : 'all') as TaskListFilters['priority'],
      projectId: typeof record?.projectId === 'string' ? record.projectId : '',
      assigneeId: typeof record?.assigneeId === 'string' ? record.assigneeId : '',
      mode: 'list' as const,
      sort: (typeof record?.sort === 'string' ? record.sort : 'updated') as TaskListFilters['sort'],
      direction: (typeof record?.direction === 'string' ? record.direction : 'desc') as TaskListFilters['direction'],
    }
    const limit = chatToolPageLimit(record?.limit, 12)
    const offset = chatToolPageOffset(record?.offset)
    const queryPair = searchReadModelQueryPair<'task'>({
      search: query,
      filters,
      today: taskListToday,
      matchedLimit: limit,
    })
    queryPair.matched.offset = offset
    const allRows = queryTaskReadModelRows(view, queryPair.all)
    const matchedRows = queryTaskReadModelRows(view, queryPair.matched)
    const problem = listProblem(allRows) ?? listProblem(matchedRows)
    if (problem) return chatToolReadFailure('query_tasks', problem)
    return listed('query_tasks', allRows.totalCount, matchedRows.totalCount, false, matchedRows.rows.map((task) => {
      const completedAt = task.status === 'done' && typeof task.fields.completedAt === 'string' ? task.fields.completedAt : ''
      return {
        id: task.id,
        title: task.name,
        status: enumOptionLabel(task.status),
        urgent: task.urgent,
        project: toolReference(task.project?.id ?? task.projectId, task.project?.name ?? projectNameFor(task.projectId)),
        dueDate: task.dueDate ?? '',
        ...(task.dueDate ? { dueLabel: formatLocalDate(task.dueDate) } : {}),
        completedAt,
        ...(completedAt ? { completedLabel: formatLocalDate(completedAt) } : {}),
        assignees: task.assignees.map((assignee) => toolReference(assignee.id, assignee.name)).filter(isToolReference),
        ...chatToolRowFields('query_tasks', task),
      }
    }), limit, offset)
  }

  function noteTool(view: ReadModelView | null, input: WorkspaceToolInput) {
    const record = asRecord(input)
    const query = queryText(input)
    const filters = { archive: chatToolArchive(record?.archive, record ? 'active' : 'withArchived'), sort: 'updated' as const, direction: 'desc' as const }
    const limit = chatToolPageLimit(record?.limit, Math.min(12, READ_MODEL_MAIN_LIST_LIMIT))
    const offset = chatToolPageOffset(record?.offset)
    const queryPair = searchReadModelQueryPair<'note'>({
      search: query,
      filters,
      matchedLimit: limit,
    })
    queryPair.matched.offset = offset
    const allRows = queryNoteReadModelRows(view, queryPair.all)
    const matchedRows = queryNoteReadModelRows(view, queryPair.matched)
    const problem = listProblem(allRows) ?? listProblem(matchedRows)
    if (problem) return chatToolReadFailure('query_notes', problem)
    return listed('query_notes', allRows.totalCount, matchedRows.totalCount, false, matchedRows.rows.map((note) => {
      // A note row carries the body's stored excerpt, never the body (PF2): read_object has the rest.
      /** @notObjectKind a note row names its project and transcript references */
      const row = {
        id: note.id,
        title: noteDisplayTitle(note.title),
        body: note.excerpt,
        truncated: excerptMayBeCut(note.excerpt),
        people: note.people.map((person) => toolReference(person.id, person.name)).filter(isToolReference),
        project: toolReference(note.project?.id ?? note.projectId, note.project?.name ?? (note.projectId ? projectNameFor(note.projectId) : '')),
        transcript: toolReference(note.transcript?.id, note.transcript?.name ?? ''),
        ...chatToolRowFields('query_notes', note),
      }
      return row
    }), limit, offset)
  }

  function personTool(view: ReadModelView | null, input: WorkspaceToolInput) {
    if (!view) return chatToolReadFailure('query_people', chatToolUnavailableError('person'))
    const record = asRecord(input)
    const query = queryText(input)
    const archive = chatToolArchive(record?.archive, record ? 'active' : 'withArchived')
    const page = peoplePage(record)
    if (record && !query.trim() && archive !== 'withArchived') {
      const rows = queryPersonReadModelRows(view, {
        search: '',
        filters: { archive, sort: 'name', direction: 'asc' },
        today: taskListToday,
        limit: page.limit ?? peopleContextEveryoneLimit,
        offset: page.offset,
      })
      const problem = listProblem(rows)
      if (problem) return chatToolReadFailure('query_people', problem)
      const { meta, people } = peopleFromListRows(rows.rows)
      return decoratePeople(listedPeople(people, currentUserId), false, meta)
    }
    const text = query.trim()
    const alias = text.toLowerCase()
    const states = [
      ...(currentUserId ? [view.state('personCandidatesByIds', { ids: [currentUserId] })] : []),
      ...(alias === 'me' || alias === 'i' ? [] : [text
        ? view.state('peopleMentionedIn', { text, limit: peopleContextMentionedLimit + 1 })
        : view.state('personContextPage', { limit: peopleContextEveryoneLimit + 1 })]),
    ]
    if (states.some((state) => state?.status === 'loading')) return chatToolReadFailure('query_people', chatToolLoadingError())
    if (states.every((state) => state?.status === 'success' && state.data)) {
      const meta = new Map<string, { createdAt: string; path: string; updatedAt: string }>()
      const seen = new Set<string>()
      const people = states.flatMap((state) => state?.data ?? []).filter((person) => personMatchesArchive(person, archive) && !seen.has(person.id) && Boolean(seen.add(person.id))).map((person) => {
        meta.set(person.id, { createdAt: person.createdAt, updatedAt: person.updatedAt, path: vaultPathForObject('person', person.id) })
        return { id: person.id, firstName: person.firstName, lastName: person.lastName ?? '', emails: person.emails ?? [], favorite: person.favorite === true }
      })
      return decoratePeople(applyPeoplePage(workspacePeopleContext(people, query, currentUserId), page), false, meta)
    }
    const rows = queryPersonReadModelRows(view, {
      search: '',
      filters: { archive, sort: 'name', direction: 'asc' },
      today: taskListToday,
      limit: READ_MODEL_MAIN_LIST_LIMIT,
    })
    const problem = listProblem(rows)
    if (problem) return chatToolReadFailure('query_people', problem)
    const { meta, people } = peopleFromListRows(rows.rows)
    return decoratePeople(applyPeoplePage(workspacePeopleContext(people, query, currentUserId), page), true, meta)
  }

  function decoratePeople(
    context: ReturnType<typeof workspacePeopleContext>,
    fallbackUsed: boolean,
    meta: Map<string, { createdAt: string; path: string; updatedAt: string }>,
  ) {
    return {
      ...context,
      ok: true as const,
      fallbackUsed,
      provenance: chatToolProvenance('query_people'),
      items: context.items.map((item) => ({
        ...item,
        ...chatToolRowFields('query_people', {
          id: item.id,
          kind: 'person',
          path: meta.get(item.id)?.path,
          createdAt: meta.get(item.id)?.createdAt,
          updatedAt: meta.get(item.id)?.updatedAt,
        }),
      })),
    }
  }

  function projectTool(view: ReadModelView | null, input: WorkspaceToolInput) {
    const record = asRecord(input)
    const query = queryText(input)
    const filters = { archive: chatToolArchive(record?.archive, record ? 'active' : 'withArchived'), sort: 'updated' as const, direction: 'desc' as const }
    const limit = chatToolPageLimit(record?.limit, Math.min(12, READ_MODEL_MAIN_LIST_LIMIT))
    const offset = chatToolPageOffset(record?.offset)
    const queryPair = searchReadModelQueryPair<'project'>({
      search: query,
      filters,
      today: taskListToday,
      matchedLimit: limit,
    })
    queryPair.matched.offset = offset
    const allRows = queryProjectReadModelRows(view, queryPair.all)
    const matchedRows = queryProjectReadModelRows(view, queryPair.matched)
    const problem = listProblem(allRows) ?? listProblem(matchedRows)
    if (problem) return chatToolReadFailure('query_projects', problem)
    const items = []
    for (const project of matchedRows.rows) {
      const ownedTasks = queryTaskReadModelRows(view, {
        search: '',
        filters: { archive: 'withArchived', status: 'all', mode: 'list', sort: 'updated', direction: 'desc' },
        extraFilters: { projectId: project.id },
        today: taskListToday,
        limit: 5,
      })
      const taskProblem = listProblem(ownedTasks)
      if (taskProblem) return chatToolReadFailure('query_projects', taskProblem)
      items.push({
        id: project.id,
        name: project.name,
        description: project.description,
        parentProjectId: project.parentProjectId ?? '',
        owner: toolReference(project.owner?.id ?? project.ownerId, project.owner?.name ?? (project.ownerId ? personReferenceLabel(project.ownerId) : '')),
        members: project.members.map((member) => toolReference(member.id, member.name)).filter(isToolReference),
        parentName: project.parentProject?.name ?? '',
        ancestorPath: project.ancestorPath ?? [],
        directTaskCount: project.taskCount ?? 0,
        subtreeTaskCount: project.subtreeTaskCount ?? 0,
        taskCount: ownedTasks.totalCount,
        tasks: ownedTasks.rows.map((taskRow) => ({ id: taskRow.id, title: taskRow.name })),
        ...chatToolRowFields('query_projects', project),
      })
    }
    return listed('query_projects', allRows.totalCount, matchedRows.totalCount, false, items, limit, offset)
  }

  function transcriptTool(view: ReadModelView | null, input: WorkspaceToolInput) {
    const record = asRecord(input)
    const query = queryText(input)
    const filters = {
      archive: chatToolArchive(record?.archive, record ? 'active' : 'withArchived'),
      ...(typeof record?.participantId === 'string' && record.participantId ? { participantId: record.participantId } : {}),
      ...(typeof record?.from === 'string' && record.from ? { dateFrom: record.from } : {}),
      ...(typeof record?.to === 'string' && record.to ? { dateTo: record.to } : {}),
      sort: 'updated' as const,
      direction: 'desc' as const,
    }
    const limit = chatToolPageLimit(record?.limit, Math.min(8, READ_MODEL_MAIN_LIST_LIMIT))
    const offset = chatToolPageOffset(record?.offset)
    const queryPair = searchReadModelQueryPair<'transcript'>({
      search: query,
      filters,
      today: taskListToday,
      matchedLimit: limit,
    })
    queryPair.matched.offset = offset
    const allRows = queryTranscriptReadModelRows(view, queryPair.all)
    const matchedRows = queryTranscriptReadModelRows(view, queryPair.matched)
    const problem = listProblem(allRows) ?? listProblem(matchedRows)
    if (problem) return chatToolReadFailure('query_transcripts', problem)
    return listed('query_transcripts', allRows.totalCount, matchedRows.totalCount, false, matchedRows.rows.map((record) => {
      // A transcript row carries the text's stored excerpt, never the text (PF2): read_object has the rest.
      return {
        id: record.id,
        name: record.name || record.title,
        date: record.date,
        ...(record.date ? { dateLabel: formatLocalDate(record.date, 'compactWeekdayDate') } : {}),
        participants: record.participants.map((participant) => toolReference(participant.id, participant.name)).filter(isToolReference),
        transcriptPreview: record.excerpt,
        truncated: excerptMayBeCut(record.excerpt),
        ...chatToolRowFields('query_transcripts', record),
      }
    }), limit, offset)
  }

  function chatTool(view: ReadModelView | null, input: WorkspaceToolInput) {
    const record = asRecord(input)
    const query = queryText(input)
    const limit = chatToolPageLimit(record?.limit, Math.min(8, READ_MODEL_MAIN_LIST_LIMIT))
    const offset = chatToolPageOffset(record?.offset)
    const queryPair = chatSearchReadModelQueryPair({
      search: query,
      filters: { archive: 'withArchived' },
      matchedLimit: limit,
    })
    queryPair.matched.offset = offset
    const allRows = queryChatReadModelRows(view, queryPair.all)
    const matchedRows = queryChatReadModelRows(view, queryPair.matched)
    const problem = listProblem(allRows) ?? listProblem(matchedRows)
    if (problem) return chatToolReadFailure('query_chats', problem)
    return listed('query_chats', allRows.totalCount, matchedRows.totalCount, false, matchedRows.rows.map((row) => ({
      id: row.id,
      title: row.title,
      ...chatToolRowFields('query_chats', { id: row.id, kind: 'chat', path: row.path, createdAt: row.createdAt, updatedAt: row.updatedAt }),
    })), limit, offset)
  }

  async function queryBrowserHistoryTool(input: WorkspaceToolInput) {
    const query = queryText(input)
    const limit = typeof input === 'string' ? 20 : chatToolPageLimit(asRecord(input)?.limit, 20)
    const provenance = chatToolProvenance('query_browser_history')
    const refused = (error: string) => ({
      ok: false as const,
      available: false,
      error,
      reason: error,
      items: [] as Array<{ url: string; title: string; visitedAt: string }>,
      provenance,
    })
    if (!searchBrowserHistory) return refused('Browser history is not available on this device.')
    if (!browserHistoryConsentGranted) return refused(consentWords['browser-history'].refusal)
    const result = await searchBrowserHistory(query, limit)
    if (!result.ok) return refused(consentWords['browser-history'].refusal)
    const rows = result.rows
    return {
      ok: true as const,
      available: true,
      description: 'Device-local in-app browser history (most recent visit per page).',
      provenance,
      items: rows.map((row) => ({
        url: row.url,
        title: row.title,
        visitedAt: row.visitedAt ?? '',
        ...(row.visitedAt ? { visitedLabel: formatLocalDate(row.visitedAt, 'dateTime') } : {}),
      })),
    }
  }

  const tools: WorkspaceQueryTools = {
    queryDayTool: (input: WorkspaceToolInput) => {
      const date = typeof input === 'string' ? input : (typeof input.date === 'string' ? input.date : '')
      const archive = chatToolArchive(typeof input === 'string' ? undefined : input.archive, 'active')
      return date ? overReadModel((view) => dayTool(view, date, archive)) : Promise.resolve(null)
    },
    queryTaskTool: (input: WorkspaceToolInput) => overReadModel((view) => taskTool(view, input)),
    queryNoteTool: (input: WorkspaceToolInput) => overReadModel((view) => noteTool(view, input)),
    queryPersonTool: (input: WorkspaceToolInput) => overReadModel((view) => personTool(view, input)),
    queryProjectTool: (input: WorkspaceToolInput) => overReadModel((view) => projectTool(view, input)),
    queryTranscriptTool: (input: WorkspaceToolInput) => overReadModel((view) => transcriptTool(view, input)),
    queryChatTool: (input: WorkspaceToolInput) => overReadModel((view) => chatTool(view, input)),
    queryBrowserHistoryTool,
    browserHistoryConsentGranted,
  }
  return tools
}

function asRecord(input: WorkspaceToolInput): Record<string, unknown> | null {
  return typeof input === 'string' ? null : input
}

function queryText(input: WorkspaceToolInput): string {
  if (typeof input === 'string') return input
  return typeof input.query === 'string' ? input.query : ''
}

function listProblem(result: { error?: string; loading?: boolean } | null | undefined): string | null {
  if (!result) return chatToolUnavailableError('vault')
  if (result.loading) return chatToolLoadingError()
  if (result.error) return result.error
  return null
}

function peopleFromListRows(rows: ReadonlyArray<{ id: string; firstName: string; lastName?: string; createdAt: string; updatedAt: string; path: string; favorite?: boolean; emails?: unknown; fields?: Record<string, unknown> }>) {
  const meta = new Map<string, { createdAt: string; path: string; updatedAt: string }>()
  const people = rows.map((row) => {
    meta.set(row.id, { createdAt: row.createdAt, updatedAt: row.updatedAt, path: row.path })
    return { id: row.id, firstName: row.firstName, lastName: row.lastName ?? '', emails: emailsFromRow(row), favorite: row.favorite === true }
  })
  return { meta, people }
}

function emailsFromRow(row: { fields?: Record<string, unknown>; emails?: unknown }): string[] {
  const value = row.emails ?? row.fields?.emails
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function peoplePage(record: Record<string, unknown> | null): { limit?: number; offset: number } {
  if (!record) return { offset: 0 }
  return {
    limit: typeof record.limit === 'number' ? chatToolPageLimit(record.limit, peopleContextEveryoneLimit) : undefined,
    offset: typeof record.offset === 'number' ? chatToolPageOffset(record.offset) : 0,
  }
}

function personMatchesArchive(person: { archived: boolean }, archive: ChatToolArchive): boolean {
  if (archive === 'withArchived') return true
  return archive === 'archived' ? person.archived : !person.archived
}

function applyPeoplePage<T extends { items: unknown[] }>(context: T, page: { limit?: number; offset: number }): T {
  if (page.limit === undefined && page.offset === 0) return context
  const start = page.offset
  const items = page.limit === undefined ? context.items.slice(start) : context.items.slice(start, start + page.limit)
  return { ...context, items }
}

/** SQL already paged this archive, so the context slicer must not run again. */
function listedPeople(people: readonly PeopleContextPerson[], currentUserId: string) {
  return {
    description: peopleContextDescription,
    fallbackUsed: false,
    items: people.map((person) => {
      const email = person.emails?.[0]
      return {
        id: person.id,
        firstName: person.firstName,
        name: candidateFullName(person) || person.id,
        ...(email ? { email } : {}),
        ...(person.id === currentUserId ? { isCurrentUser: true as const } : {}),
      }
    }),
  }
}
