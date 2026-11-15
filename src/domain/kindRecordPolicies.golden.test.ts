import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }
import { localDateKey } from './dateKeys'
import { createShortId } from './ids'
import { learnDayKey } from './learnDayStart'
import { appendUniqueNonEmpty, firstNonEmptyString, mergeIdArrays, recordsWithSurvivorFirst, sortedById } from './mergeHelpers'
import { mergeNotes } from './mergeNotes'
import { mergePeople } from './mergePeople'
import { mergeTasks } from './mergeTasks'
import { recordWithDefaults } from './newRecord'
import { objectBaseFieldKeys, objectSchemas, type ObjectFieldSchema } from './objectSchemas'
import { serializeWorkspaceObject } from './objectYaml'
import { normalizedTags, tagsPatch } from './taskNoteTags'
import { createTask } from './markdown'
import { createNote } from './markdown'
import { createBlankObjectRecord } from './objectCreation'
import { createBlankCardRecord } from './cards'
import { createBlankReportRecord, createBlankRoutineRecord } from './routineCreation'
import { createBlankSourceRecord } from './sourceCreation'
import type { CardRecord, NoteRecord, ObjectKind, PersonRecord, ReportRecord, RoutineRecord, SourceRecord, TaskRecord, WorkspaceObject } from './types'

const clock = new Date('2026-06-06T12:00:00.000Z')
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(clock) })
afterEach(() => { vi.useRealTimers() })

// ---- frozen: the factories and merge rules as they were before D2 (D2 compares the TOML-driven code with them by bytes)
function oldCreateTask(name: string, patch: Partial<TaskRecord> = {}): TaskRecord {
  const time = new Date().toISOString()
  return recordWithDefaults('task', {
    id: patch.id ?? createShortId('task'),
    name,
    createdAt: patch.createdAt ?? time,
    updatedAt: patch.updatedAt ?? time,
    pinned: patch.pinned ?? false,
    archived: patch.archived ?? false,
    status: patch.status ?? 'new',
    assignees: patch.assignees ?? [],
    ...(patch.assigneeTeams?.length ? { assigneeTeams: [...patch.assigneeTeams] } : {}),
    ...tagsPatch(patch.tags),
    sequence: patch.sequence,
    dueDate: patch.dueDate,
    urgent: patch.urgent ?? false,
    projectId: patch.projectId,
    parentTaskId: patch.parentTaskId,
    transcriptId: patch.transcriptId,
    sourceId: patch.sourceId,
    sourceQuoteText: patch.sourceQuoteText,
    sourceChatId: patch.sourceChatId,
    sourceChatMessageId: patch.sourceChatMessageId,
    sourcePaperId: patch.sourcePaperId,
    sourcePaperRowId: patch.sourcePaperRowId,
    completedAt: patch.completedAt,
  })
}

function oldCreateNote(): NoteRecord {
  const time = new Date().toISOString()
  return recordWithDefaults('note', { id: createShortId('note'), body: '', people: [], createdAt: time, updatedAt: time, pinned: false, archived: false })
}

function oldCreateBlankCardRecord(patch: Partial<CardRecord> = {}, now = new Date()): CardRecord {
  const iso = now.toISOString()
  return recordWithDefaults('card', {
    id: createShortId('card'),
    front: '',
    back: '',
    intervalDays: 0,
    repetitions: 0,
    dueDate: learnDayKey(now),
    lastReviewedAt: undefined,
    suspended: false,
    lapses: 0,
    fsrsStability: 0,
    fsrsDifficulty: 0,
    fsrsLastReview: undefined,
    reviewLog: '[]',
    tags: undefined,
    buriedUntil: '',
    createdAt: iso,
    updatedAt: iso,
    pinned: false,
    archived: false,
    ...patch,
  })
}

function oldCreateBlankRoutineRecord(input: { id?: string; now?: string; name?: string; runsOnDeviceId?: string } = {}): RoutineRecord {
  const now = input.now ?? new Date().toISOString()
  const typedName = input.name?.trim()
  return recordWithDefaults('routine', {
    id: input.id ?? createShortId('routine'),
    name: typedName || 'New routine',
    cron: '0 5 * * *',
    enabled: false,
    actionType: 'prompt',
    writeApproval: 'queue',
    missedRun: 'run',
    prompt: '',
    createdAt: now,
    updatedAt: now,
    pinned: false,
    archived: false,
    ...(input.runsOnDeviceId ? { runsOnDeviceId: input.runsOnDeviceId } : {}),
  })
}

function oldCreateBlankReportRecord(input: { id?: string; now?: string } = {}): ReportRecord {
  const now = input.now ?? new Date().toISOString()
  return { id: input.id ?? createShortId('report'), title: '', body: '', status: 'ok', createdAt: now, updatedAt: now, pinned: false, archived: false }
}

function oldCreateBlankSourceRecord(input: { id?: string; now?: string } = {}): SourceRecord {
  const now = input.now ?? new Date().toISOString()
  return recordWithDefaults('source', { id: input.id ?? createShortId('source'), name: '', mediaType: 'web', uri: '', createdAt: now, updatedAt: now, pinned: false, archived: false })
}

function oldBlankFieldValue(field: ObjectFieldSchema): unknown {
  if (field.default !== undefined) return field.default
  if (field.type === 'boolean') return false
  if (field.type === 'number') return 0
  if (field.type === 'string[]' || field.type === 'id[]') return []
  if (field.type === 'id') return undefined
  return ''
}

function oldCreateBlankObjectRecord(kind: ObjectKind): Record<string, unknown> {
  const iso = new Date().toISOString()
  const record: Record<string, unknown> = { id: createShortId(kind), createdAt: iso, updatedAt: iso, pinned: false, archived: false }
  for (const field of objectSchemas[kind].fields) {
    if (objectBaseFieldKeys.has(field.key)) continue
    record[field.key] = oldBlankFieldValue(field)
  }
  return record
}

/** The fields the merge rules of D2 replaced, as the code decided them before (the other fields stay code). */
function oldNoteFields(ordered: readonly NoteRecord[], notes: readonly NoteRecord[], survivor: NoteRecord) {
  const pair = (a: 'sourceChatId' | 'sourcePaperId', b: 'sourceChatMessageId' | 'sourcePaperRowId') => {
    const source = ordered.find((note) => note[a] || note[b])
    return { [a]: source ? source[a] || undefined : undefined, [b]: source ? source[b] || undefined : undefined }
  }
  return {
    people: mergeIdArrays(sortedById(notes).map((note) => note.people)),
    taskId: firstNonEmptyString(ordered.map((note) => note.taskId)),
    projectId: firstNonEmptyString(ordered.map((note) => note.projectId)),
    transcriptId: firstNonEmptyString(ordered.map((note) => note.transcriptId)),
    sourceId: firstNonEmptyString(ordered.map((note) => note.sourceId)),
    sourceQuoteText: appendUniqueNonEmpty(ordered.map((note) => note.sourceQuoteText)) ?? survivor.sourceQuoteText,
    ...pair('sourceChatId', 'sourceChatMessageId'),
    ...pair('sourcePaperId', 'sourcePaperRowId'),
    tags: normalizedTags(ordered.flatMap((note) => note.tags ?? [])),
  }
}

function oldTaskFields(ordered: readonly TaskRecord[], survivor: TaskRecord) {
  return {
    urgent: ordered.some((task) => task.urgent),
    assignees: mergeIdArrays(ordered.map((task) => task.assignees)),
    assigneeTeams: mergeIdArrays(ordered.map((task) => task.assigneeTeams ?? [])),
    dueDate: firstNonEmptyString(ordered.map((task) => task.dueDate)),
    projectId: firstNonEmptyString(ordered.map((task) => task.projectId)),
    transcriptId: firstNonEmptyString(ordered.map((task) => task.transcriptId)),
    sourceId: firstNonEmptyString(ordered.map((task) => task.sourceId)),
    sourceQuoteText: appendUniqueNonEmpty(ordered.map((task) => task.sourceQuoteText)) ?? survivor.sourceQuoteText,
    tags: normalizedTags(ordered.flatMap((task) => task.tags ?? [])),
  }
}

function oldPersonFields(people: readonly PersonRecord[], survivor: PersonRecord) {
  const others = sortedById(people).filter((person) => person.id !== survivor.id)
  return {
    favorite: people.some((person) => person.favorite),
    firstName: survivor.firstName || (others.find((person) => person.firstName)?.firstName ?? ''),
    lastName: survivor.lastName || (others.find((person) => person.lastName)?.lastName ?? ''),
  }
}
// ---- end frozen

// The id is random and `isolate: false` shares an already loaded createShortId across files, so a module mock does not hold: compare with the id replaced.
const bytes = (kind: ObjectKind, record: unknown) => {
  try { return serializeWorkspaceObject(kind, record as WorkspaceObject, { preserveUnknownFrom: null }).replace(/^id = .*$/m, 'id = "fixed"') } catch (error) { return `throws: ${error instanceof Error ? error.message : String(error)}` }
}
const at = '2026-06-06T12:00:00.000Z'

describe('new records match the old factories', () => {
  const taskPatches: Array<[string, Partial<TaskRecord>]> = [
    ['bare', {}],
    ['id', { id: 'task_abc12345' }],
    ['status', { status: 'done' }],
    ['assignees', { assignees: ['person_a'] }],
    ['teams', { assigneeTeams: ['team_a'] }],
    ['tags', { tags: ['b', 'a', 'B'] }],
    ['sequence', { sequence: 4 }],
    ['dueDate', { dueDate: '2026-07-01' }],
    ['dueDate undefined', { dueDate: undefined }],
    ['urgent', { urgent: true }],
    ['pinned', { pinned: true }],
    ['project', { projectId: 'project_a' }],
    ['parent', { parentTaskId: 'task_p' }],
    ['transcript', { transcriptId: 'transcript_a' }],
    ['source', { sourceId: 'source_a', sourceQuoteText: 'q' }],
    ['chat', { sourceChatId: 'chat_a', sourceChatMessageId: 'msg_a' }],
    ['paper', { sourcePaperId: 'paper_a', sourcePaperRowId: 'row_a' }],
    ['completedAt', { completedAt: at }],
    ['createdAt', { createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-02T00:00:00.000Z' }],
  ]
  it.each(taskPatches)('task, %s', (_name, patch) => {
    expect(bytes('task', createTask('Name', patch))).toBe(bytes('task', oldCreateTask('Name', patch)))
  })
  it('note, card, routine, report and source', () => {
    expect(bytes('note', createNote('ignored'))).toBe(bytes('note', oldCreateNote()))
    expect(bytes('card', createBlankCardRecord())).toBe(bytes('card', oldCreateBlankCardRecord()))
    expect(bytes('card', createBlankCardRecord({ front: 'f', tags: ['x'] }))).toBe(bytes('card', oldCreateBlankCardRecord({ front: 'f', tags: ['x'] })))
    expect(bytes('routine', createBlankRoutineRecord())).toBe(bytes('routine', oldCreateBlankRoutineRecord()))
    expect(bytes('routine', createBlankRoutineRecord({ name: '  Weekly  ', id: 'routine_x', now: at, runsOnDeviceId: 'device_a' }))).toBe(bytes('routine', oldCreateBlankRoutineRecord({ name: '  Weekly  ', id: 'routine_x', now: at, runsOnDeviceId: 'device_a' })))
    expect(bytes('report', createBlankReportRecord())).toBe(bytes('report', oldCreateBlankReportRecord()))
    expect(bytes('report', createBlankReportRecord({ id: 'report_x', now: at }))).toBe(bytes('report', oldCreateBlankReportRecord({ id: 'report_x', now: at })))
    expect(bytes('source', createBlankSourceRecord())).toBe(bytes('source', oldCreateBlankSourceRecord()))
    expect(bytes('source', createBlankSourceRecord({ id: 'source_x', now: at }))).toBe(bytes('source', oldCreateBlankSourceRecord({ id: 'source_x', now: at })))
  })
})

describe('a plain kind\'s blank leaves out empty optional fields', () => {
  it.each([['team', 'name'], ['study', 'slug'], ['learnday', 'date'], ['learnpack', 'packId']] as const)('%s', (kind, requiredKey) => {
    const blank: Record<string, unknown> = Object.fromEntries(Object.entries(createBlankObjectRecord(kind)))
    const required = objectSchemas[kind].fields.filter((field) => field.required || field.default !== undefined).map((field) => field.key)
    for (const key of Object.keys(blank)) {
      if (objectBaseFieldKeys.has(key)) continue
      if (blank[key] !== false) expect(required, `${kind}.${key} is optional and empty`).toContain(key)
    }
    expect(blank[requiredKey]).toBe('')
    expect(bytes(kind, blank)).toBe(`throws: Missing required field: ${kind}.${requiredKey}`)
    expect(Object.keys(oldCreateBlankObjectRecord(kind)).length).toBeGreaterThanOrEqual(Object.keys(blank).length)
  })
})

describe('createTask keeps recurrence', () => {
  it('keeps the recurrence fields and statusBeforeCheck', () => {
    const task = createTask('Weekly', { recurrence: 'weekly', recurrenceSourceId: 'task_a', recurrenceSuccessorDate: '2026-07-01', statusBeforeCheck: 'new' })
    expect(task).toMatchObject({ recurrence: 'weekly', recurrenceSourceId: 'task_a', recurrenceSuccessorDate: '2026-07-01', statusBeforeCheck: 'new' })
    expect(oldCreateTask('Weekly', { recurrence: 'weekly' })).not.toHaveProperty('recurrence', 'weekly')
  })
})

const mk = (name: string, id: string, patch: Partial<TaskRecord> = {}) => oldCreateTask(name, { id, ...patch })
const baseNote = (id: string, patch: Partial<NoteRecord> = {}): NoteRecord => ({ ...oldCreateNote(), id, ...patch })
const basePerson = (id: string, patch: Partial<PersonRecord> = {}): PersonRecord => recordWithDefaults('person', { id, firstName: '', lastName: '', createdAt: at, updatedAt: at, pinned: false, archived: false, ...patch })

describe('notes merge as before', () => {
  it('bodies, people, references, quotes, tags and the chat pair', () => {
    const notes = [
      baseNote('note_b', { body: 'B', people: ['person_z', 'person_a'], taskId: 'task_1', quote: undefined, sourceQuoteText: 'one', tags: ['x', 'Y'], sourceChatId: 'chat_a', sourceChatMessageId: 'msg_a' } as Partial<NoteRecord>),
      baseNote('note_a', { body: 'A', people: ['person_a', 'person_c'], projectId: 'project_1', transcriptId: 'transcript_1', sourceId: 'source_1', sourceQuoteText: 'two', tags: ['y', 'z'] }),
      baseNote('note_c', { body: 'C', taskId: 'task_2', sourceQuoteText: 'one', sourceChatId: 'chat_c', sourceChatMessageId: 'msg_c' }),
    ]
    for (const chosenId of ['note_a', 'note_b', 'note_c']) {
      const merged = mergeNotes({ notes, allObjects: [], now: at, chosenId }).survivor
      const ordered = recordsWithSurvivorFirst(notes, chosenId)
      const expected = oldNoteFields(ordered, notes, ordered[0] as NoteRecord)
      const { tags, ...rest } = expected
      expect(merged, chosenId).toMatchObject(rest)
      expect(merged.tags ?? [], chosenId).toEqual(tags)
      expect(merged.body, chosenId).toContain('A')
    }
  })
  it('without tags or references, none appear', () => {
    const merged = mergeNotes({ notes: [baseNote('note_a'), baseNote('note_b')], allObjects: [], now: at }).survivor
    expect(merged).not.toHaveProperty('tags')
    expect(bytes('note', merged)).not.toContain('tags')
    expect(merged.people).toEqual([])
  })
})

describe('tasks merge as before', () => {
  it('assignees, teams, tags, urgent, due date, project, source and quotes', () => {
    const tasks = [
      mk('B', 'task_b', { assignees: ['person_b'], assigneeTeams: ['team_b'], tags: ['x'], urgent: true, dueDate: '2026-07-02', sourceQuoteText: 'one' }),
      mk('A', 'task_a', { assignees: ['person_a', 'person_b'], tags: ['y', 'X'], projectId: 'project_1', transcriptId: 'transcript_1', sourceId: 'source_1', sourceQuoteText: 'two' }),
      mk('C', 'task_c', { dueDate: '2026-07-01', projectId: 'project_2', assigneeTeams: ['team_a'], sourceQuoteText: 'one' }),
    ]
    for (const chosenId of ['task_a', 'task_b', 'task_c']) {
      const merged = mergeTasks({ tasks, allObjects: [], now: at, chosenId }).survivor
      const expected = oldTaskFields(recordsWithSurvivorFirst(tasks, chosenId), tasks.find((task) => task.id === chosenId) as TaskRecord)
      const { tags, assigneeTeams, ...rest } = expected
      expect(merged, chosenId).toMatchObject(rest)
      expect(merged.tags ?? [], chosenId).toEqual(tags)
      expect(merged.assigneeTeams ?? [], chosenId).toEqual(assigneeTeams)
    }
  })
  it('without teams or tags, none appear', () => {
    const merged = mergeTasks({ tasks: [mk('A', 'task_a'), mk('B', 'task_b')], allObjects: [], now: at }).survivor
    expect(merged).not.toHaveProperty('tags')
    expect(merged).not.toHaveProperty('assigneeTeams')
    expect(merged.assignees ?? []).toEqual([])
  })
})

describe('people merge as before', () => {
  it('favorite and names', () => {
    const people = [
      basePerson('person_b', { firstName: 'Bea', favorite: true }),
      basePerson('person_a', { lastName: 'Ann' }),
      basePerson('person_c', { firstName: 'Amy', lastName: 'Ana' }),
    ]
    for (const chosenId of ['person_a', 'person_b', 'person_c']) {
      const merged = mergePeople({ people, allObjects: [], vaultSettings: { currentUserId: '' }, now: at, chosenId }).survivor
      expect(merged, chosenId).toMatchObject(oldPersonFields(people, people.find((person) => person.id === chosenId) as PersonRecord))
    }
    const bare = mergePeople({ people: [basePerson('person_a'), basePerson('person_b')], allObjects: [], vaultSettings: { currentUserId: '' }, now: at }).survivor
    expect(bare).toMatchObject({ firstName: '', lastName: '', favorite: false })
  })
})

describe('a paper id and row id stay one pair', () => {
  it('for notes and tasks: the first record holding either half is taken whole, as the old code did', () => {
    const notes = [baseNote('note_a', { sourcePaperRowId: 'row_x' }), baseNote('note_b', { sourcePaperId: 'paper_b', sourcePaperRowId: 'row_b' })]
    const note = mergeNotes({ notes, allObjects: [], now: at, chosenId: 'note_a' }).survivor
    expect([note.sourcePaperId, note.sourcePaperRowId]).toEqual([undefined, 'row_x'])
    const tasks = [mk('A', 'task_a', { sourcePaperRowId: 'row_x' }), mk('B', 'task_b', { sourcePaperId: 'paper_b', sourcePaperRowId: 'row_b' })]
    const task = mergeTasks({ tasks, allObjects: [], now: at, chosenId: 'task_a' }).survivor
    expect([task.sourcePaperId, task.sourcePaperRowId]).toEqual([undefined, 'row_x'])
  })
})

describe('every kind starts as the old factory started it', () => {
  const kinds = Object.keys(objectSchemas) as ObjectKind[]
  it('no key the old blank set is lost or changed, unless empty', () => {
    const lost: string[] = []
    for (const kind of kinds) {
      const old = oldCreateBlankObjectRecord(kind)
      const fresh = createBlankObjectRecord(kind) as unknown as Record<string, unknown>
      for (const [key, value] of Object.entries(old)) {
        if (fresh[key] !== undefined && JSON.stringify(fresh[key]) !== JSON.stringify(value) && key !== 'id' && !key.endsWith('At')) lost.push(`${kind}.${key} old ${JSON.stringify(value)} new ${JSON.stringify(fresh[key])}`)
        if (value === undefined || fresh[key] !== undefined) continue
        const empty = value === '' || value === null || value === 0 || (Array.isArray(value) && value.length === 0)
        if (!empty) lost.push(`${kind}.${key}=${JSON.stringify(value)}`)
      }
    }
    // A difference is allowed only when the descriptor's blank or defaultFrom says the new record starts that way.
    const policies = kindsJson.kinds as Record<string, { fieldPolicy?: Record<string, { blank?: unknown; defaultFrom?: 'today' | 'learnDay' | 'now' }> }>
    const now = new Date()
    const expected: string[] = []
    for (const kind of kinds) {
      for (const field of objectSchemas[kind].fields) {
        if (objectBaseFieldKeys.has(field.key)) continue
        const policy = policies[kind]?.fieldPolicy?.[field.key] ?? {}
        const declared = policy.defaultFrom === 'learnDay' ? learnDayKey(now)
          : policy.defaultFrom === 'today' || policy.blank === 'today' ? localDateKey(now)
            : policy.defaultFrom === 'now' ? now.toISOString()
              : policy.blank !== undefined ? policy.blank
                : field.default
        if (declared === undefined) continue
        const oldValue = oldBlankFieldValue(field)
        if (JSON.stringify(declared) !== JSON.stringify(oldValue) && field.key !== 'id' && !field.key.endsWith('At')) {
          expected.push(`${kind}.${field.key} old ${JSON.stringify(oldValue)} new ${JSON.stringify(declared)}`)
        }
      }
    }
    expect(lost).toEqual(expected)
  })
})

describe('every kind writes the same file bytes for a new record', () => {
  it('the empty optional keys the new blank leaves out change no file', () => {
    const differing: string[] = []
    for (const kind of Object.keys(objectSchemas) as ObjectKind[]) {
      const old = { ...oldCreateBlankObjectRecord(kind), id: 'x_1', createdAt: at, updatedAt: at }
      const fresh = { ...createBlankObjectRecord(kind), id: 'x_1', createdAt: at, updatedAt: at }
      if (bytes(kind, old) !== bytes(kind, fresh)) differing.push(kind)
    }
    expect(differing).toEqual([])
  })
})
