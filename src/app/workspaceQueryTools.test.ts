import { recordWithDefaults } from '../domain/newRecord'
import { describe, expect, it } from 'vitest'
import { createWorkspaceQueryTools } from './workspaceQueryTools'
import type { PersonRecord } from '../domain/types'
import type { ChatListRow, NoteListRow, PersonListRow, ProjectListRow, ReadModelListRow, TaskListRow, TranscriptListRow } from '../services/readModel'
import { readModelListResult, readModelQueryListRowsSpy, testVaultReadModelOf } from '../test/readModelTestUtils'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { at } from '../test/at';

const people: PersonRecord[] = [
  recordWithDefaults('person', {
    id: 'person_current',
    firstName: 'Riley',
    lastName: 'Example',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    pinned: false,
  }),
  recordWithDefaults('person', {
    id: 'person_taylor',
    firstName: 'Taylor',
    lastName: 'Example',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    pinned: false,
  }),
]

const queryPeopleDescription = 'People mentioned in the input (matched by name or email, as whole words) plus the current user; an empty query lists everyone. Assign tasks with items[].id only.'

/** query_people over a real person index: the bounded mention and page queries answer it. */
async function peopleTools(rows: Array<{ id: string; firstName: string; lastName: string; emails?: string[]; favorite?: boolean; archived?: boolean; createdAt?: string; updatedAt?: string }>) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects: rows.map((row) => personRecordFixture(row)) })
  return createWorkspaceQueryTools({
    readModel: testReadModelReader(index),
    taskListToday: '2026-06-01',
    projectNameFor: () => '',
    personReferenceLabel: (id) => id,
    currentUserId: 'person_current',
  })
}

function testTools() {
  const queryListRows = readModelQueryListRowsSpy((input) => {
    if (input.kind === 'person') {
      return readModelListResult(input, people.map((person) => personListRow({
          id: person.id,
          firstName: person.firstName,
          lastName: person.lastName,
          name: [person.firstName, person.lastName].filter(Boolean).join(' '),
        })) as unknown as ReadModelListRow<typeof input.kind>[], { totalCount: people.length })
    }
    return readModelListResult(input)
  })
  return createWorkspaceQueryTools({
    // No person-index answer: query_people falls back to the person list rows.
    readModel: fakeReadModelReader({ listRows: ({ input }) => queryListRows(input) as never }),
    taskListToday: '2026-06-01',
    projectNameFor: () => '',
    personReferenceLabel: (id) => id,
    currentUserId: 'person_current',
  })
}

describe('workspace query tools', () => {
  it('answers query_day from the day itself: a busy vault (over 200 undated tasks) never hides today (the scheduled briefing)', async () => {
    const undated = Array.from({ length: 230 }, (_, n) => taskRecordFixture({ id: `task_undated${String(n).padStart(4, '0')}`, name: `Someday ${n}` }))
    const today = taskRecordFixture({ id: 'task_today01', name: 'Ship the release', dueDate: '2026-06-01' })
    const tools = createWorkspaceQueryTools({
      readModel: testReadModelReader(await testVaultReadModelOf([...undated, today])),
      taskListToday: '2026-06-01',
      projectNameFor: () => '',
      personReferenceLabel: (id) => id,
    })

    await expect(tools.queryDayTool('2026-06-01')).resolves.toMatchObject({ totalCount: 1, items: [{ id: 'task_today01', title: 'Ship the release' }] })
  })

  it('hydrates query_day from read-model rows instead of full object maps', async () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      if (input.kind === 'task') {
        return readModelListResult(input, [taskListRow({
            id: 'task_day',
            name: 'Day task',
            status: 'done',
            dueDate: '2026-06-01',
            project: { id: 'project_day', name: 'Day Project', exists: true },
            assignees: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }],
          })] as unknown as ReadModelListRow<typeof input.kind>[])
      }
      if (input.kind === 'transcript') {
        return readModelListResult(input, [transcriptListRow({
            id: 'transcript_day',
            name: 'Day transcript',
            excerpt: 'Short day transcript.',
            participants: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }],
          })] as unknown as ReadModelListRow<typeof input.kind>[])
      }
      if (input.kind === 'paper') {
        return readModelListResult(input, [{
          kind: 'paper',
          id: 'paper_day',
          title: 'Day paper',
          name: 'Day paper',
          date: '2026-06-01',
          projectId: undefined,
          taskId: undefined,
          participants: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }],
          createdAt: '2026-06-01T00:00:00.000Z',
          updatedAt: '2026-06-01T00:00:00.000Z',
          path: 'paper/paper_day.toml',
          pinned: false,
          archived: false,
          fields: {},
        }] as unknown as ReadModelListRow<typeof input.kind>[])
      }
      return readModelListResult(input, [noteListRow({
          id: 'note_day',
          title: 'Day note',
          excerpt: 'Day note',
          taskId: 'task_day',
          task: { id: 'task_day', name: 'Day task', exists: true },
          people: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }],
        })] as unknown as ReadModelListRow<typeof input.kind>[])
    })
    const tools = createWorkspaceQueryTools({
      readModel: fakeReadModelReader({
        listRows: ({ input }) => queryListRows(input) as never,
        // The day's calendar rows (the bounded calendarRows read of a one-day range).
        calendarRows: ({ from, to }) => (from === '2026-06-01' && to === '2026-06-01'
          ? { rows: [{ kind: 'task', id: 'task_day', value: '2026-06-01' }, { kind: 'transcript', id: 'transcript_day', value: '2026-06-01' }, { kind: 'note', id: 'note_day', value: '2026-06-01T15:00:00.000Z' }, { kind: 'paper', id: 'paper_day', value: '2026-06-01' }], truncatedKinds: [] }
          : { rows: [], truncatedKinds: [] }),
      }),
      taskListToday: '2026-06-02',
    projectNameFor: () => '',
    personReferenceLabel: (id) => id,
    currentUserId: 'person_current',
  })

    await expect(tools.queryDayTool('2026-06-01')).resolves.toMatchObject({
      date: '2026-06-01',
      truncatedKinds: [],
      totalCount: 4,
      items: [
        { id: 'note_day', kind: 'note', title: 'Day note', meta: expect.stringContaining('Task: Day task') },
        { id: 'paper_day', kind: 'paper', title: 'Day paper' },
        { id: 'task_day', kind: 'task', title: 'Day task', meta: expect.stringContaining('Day Project'), status: 'done' },
        { id: 'transcript_day', kind: 'transcript', title: 'Day transcript', meta: expect.stringContaining('Taylor Example') },
      ],
    })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      filters: expect.objectContaining({ id: 'task_day', status: 'all', archive: 'withArchived' }),
    }))
  })

  it('queries tasks through the read model without fallback rows', async () => {
    const queryListRows = readModelQueryListRowsSpy((input) => (
      readModelListResult(input, input.search
        ? [taskListRow({ id: 'task_launch', name: 'Launch checklist', project: { id: 'project_launch', name: 'Launch', exists: true }, assignees: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }] })] as unknown as ReadModelListRow<typeof input.kind>[]
        : [], { totalCount: input.search ? 1 : 3 })
    ))
    const tools = createWorkspaceQueryTools({
      readModel: fakeReadModelReader({ listRows: ({ input }) => queryListRows(input) as never }),
      taskListToday: '2026-06-01',
    projectNameFor: () => '',
    personReferenceLabel: (id) => id,
    currentUserId: 'person_current',
  })

    await expect(tools.queryTaskTool('launch')).resolves.toMatchObject({
      totalCount: 3,
      matchedCount: 1,
      fallbackUsed: false,
      items: [{
        id: 'task_launch',
        title: 'Launch checklist',
        // References are ids with their current names (KIND-3).
        project: { id: 'project_launch', name: 'Launch' },
        assignees: [{ id: 'person_taylor', name: 'Taylor Example' }],
      }],
    })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      search: 'launch',
      filters: expect.objectContaining({ archive: 'withArchived', status: 'all' }),
      page: { limit: 12, offset: 0 },
    }))
    queryListRows.mockClear()
    await tools.queryTaskTool({ query: 'inbox' })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      search: 'inbox',
      filters: expect.objectContaining({ archive: 'active', status: 'notDone' }),
    }))
  })

  it('queries notes and transcripts through the read model without fallback rows', async () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      if (input.kind === 'note') {
        return readModelListResult(input, input.search ? [noteListRow({
            id: 'note_launch',
            title: 'Launch note',
            excerpt: 'Launch note',
            people: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }],
            project: { id: 'project_launch', name: 'Launch', exists: true },
            transcriptId: 'transcript_launch',
            transcript: { id: 'transcript_launch', name: 'Launch call', exists: true },
          })] as unknown as ReadModelListRow<typeof input.kind>[] : [], { totalCount: input.search ? 1 : 2 })
      }
      return readModelListResult(input, input.search
        ? [transcriptListRow({ id: 'transcript_launch', name: 'Launch call', excerpt: 'Discussed launch timing.', participants: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }] })] as unknown as ReadModelListRow<typeof input.kind>[]
        : [], { totalCount: input.search ? 1 : 4 })
    })
    const tools = createWorkspaceQueryTools({
      readModel: fakeReadModelReader({ listRows: ({ input }) => queryListRows(input) as never }),
      taskListToday: '2026-06-01',
    projectNameFor: () => '',
    personReferenceLabel: (id) => id,
    currentUserId: 'person_current',
  })

    await expect(tools.queryNoteTool('launch')).resolves.toMatchObject({
      totalCount: 2,
      matchedCount: 1,
      fallbackUsed: false,
      items: [{ id: 'note_launch', body: 'Launch note', people: [{ id: 'person_taylor', name: 'Taylor Example' }], project: { id: 'project_launch', name: 'Launch' }, transcript: { id: 'transcript_launch', name: 'Launch call' } }],
    })
    await expect(tools.queryTranscriptTool('launch')).resolves.toMatchObject({
      totalCount: 4,
      matchedCount: 1,
      fallbackUsed: false,
      items: [{ id: 'transcript_launch', name: 'Launch call', participants: [{ id: 'person_taylor', name: 'Taylor Example' }], transcriptPreview: 'Discussed launch timing.' }],
    })
    queryListRows.mockClear()
    await tools.queryTranscriptTool({ query: 'launch', participantId: 'person_riley', from: '2026-06-01', to: '2026-06-30' })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'transcript',
      search: 'launch',
      filters: expect.objectContaining({ participantId: 'person_riley', dateFrom: '2026-06-01', dateTo: '2026-06-30' }),
    }))
  })

  it('queries people projects and chats through the read model without fallback rows', async () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      if (input.kind === 'person') {
        return readModelListResult(input, [personListRow({ id: 'person_taylor', firstName: 'Taylor', lastName: 'Example', name: 'Taylor Example' })] as unknown as ReadModelListRow<typeof input.kind>[])
      }
      if (input.kind === 'project') {
        return readModelListResult(input, input.search
          ? [projectListRow({ id: 'project_launch', name: 'Launch', owner: { id: 'person_taylor', name: 'Taylor Example', exists: true }, members: [{ id: 'person_taylor', name: 'Taylor Example', exists: true }], parentProject: { id: 'project_root', name: 'Design', exists: true }, ancestorPath: ['Design'], taskCount: 4, subtreeTaskCount: 9 })] as unknown as ReadModelListRow<typeof input.kind>[]
          : [], { totalCount: input.search ? 1 : 2 })
      }
      if (input.kind === 'task') {
        return readModelListResult(input, [taskListRow({ id: 'task_launch', name: 'Launch task' })] as unknown as ReadModelListRow<typeof input.kind>[], { totalCount: 3 })
      }
      return readModelListResult(input, input.search ? [chatListRow({ id: 'chat_launch', title: 'Launch chat' })] as unknown as ReadModelListRow<typeof input.kind>[] : [], { totalCount: input.search ? 1 : 5 })
    })
    const tools = createWorkspaceQueryTools({
      readModel: fakeReadModelReader({ listRows: ({ input }) => queryListRows(input) as never }),
      taskListToday: '2026-06-01',
    projectNameFor: () => '',
    personReferenceLabel: (id) => id,
    currentUserId: 'person_current',
  })

    await expect(tools.queryPersonTool('taylor')).resolves.toMatchObject({
      fallbackUsed: true,
      items: [{ id: 'person_taylor', firstName: 'Taylor' }],
    })
    await expect(tools.queryProjectTool('launch')).resolves.toMatchObject({
      totalCount: 2,
      matchedCount: 1,
      fallbackUsed: false,
      items: [{ id: 'project_launch', name: 'Launch', owner: { id: 'person_taylor', name: 'Taylor Example' }, members: [{ id: 'person_taylor', name: 'Taylor Example' }], parentName: 'Design', ancestorPath: ['Design'], directTaskCount: 4, subtreeTaskCount: 9, taskCount: 3, tasks: [{ id: 'task_launch', title: 'Launch task' }] }],
    })
    await expect(tools.queryChatTool('launch')).resolves.toMatchObject({
      totalCount: 5,
      matchedCount: 1,
      fallbackUsed: false,
      items: [{ id: 'chat_launch', title: 'Launch chat' }],
    })
  })

  it('resolves me and i in query_people to the current person', async () => {
    const tools = testTools()

    await expect(tools.queryPersonTool('me')).resolves.toMatchObject({
      fallbackUsed: true,
      items: [{ id: 'person_current', firstName: 'Riley' }],
    })
    await expect(tools.queryPersonTool(' I ')).resolves.toMatchObject({
      fallbackUsed: true,
      items: [{ id: 'person_current', firstName: 'Riley' }],
    })
  })

  it('does not fallback to all people when the text mentions nobody — only the current user is listed', async () => {
    const tools = testTools()

    await expect(tools.queryPersonTool('review the vendor plan')).resolves.toEqual({
      ok: true,
      description: queryPeopleDescription,
      fallbackUsed: true,
      provenance: { tool: 'query_people', at: expect.any(String) },
      items: [{
        id: 'person_current',
        firstName: 'Riley',
        name: 'Riley Example',
        isCurrentUser: true,
        kind: 'person',
        path: 'person/person_1.toml',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-06-01T00:00:00.000Z',
        url: 'poutine://object/person_current',
        provenance: { tool: 'query_people', at: expect.any(String) },
      }],
    })
  })

  it('finds people mentioned anywhere in a long transcript by name (any script) or email, as whole words (H1)', async () => {
    const tools = await peopleTools([
      { id: 'person_current', firstName: 'Riley', lastName: 'Example', emails: ['riley@example.com'] },
      { id: 'person_jose0001', firstName: 'José', lastName: 'Núñez', emails: ['jose@example.com'] },
      { id: 'person_kim00001', firstName: 'Kim', lastName: 'Morgan', emails: ['kim.morgan@example.com'] },
      { id: 'person_al000001', firstName: 'Al', lastName: 'Green' },
      { id: 'person_mei00001', firstName: '美玲', lastName: '王' },
    ])
    const transcript = [
      'Okay so also the vendor plan is late.',
      'Jose will chase legal by Friday, and please copy kim.morgan@example.com on the thread.',
      '美玲 owns the launch checklist.',
    ].join(' ')

    const result = await tools.queryPersonTool(transcript) as { items: Array<{ id: string; email?: string }> }
    expect(result.items.map((item) => item.id)).toEqual(['person_current', 'person_jose0001', 'person_kim00001', 'person_mei00001'])
    expect(result.items.find((item) => item.id === 'person_kim00001')?.email).toBe('kim.morgan@example.com')
  })

  it('lists everyone (current user and favorites first) for an empty query, e.g. a scheduled prompt\'s people context', async () => {
    const tools = await peopleTools([
      { id: 'person_current', firstName: 'Riley', lastName: 'Example' },
      { id: 'person_b0000001', firstName: 'Bo', lastName: 'Zed' },
      { id: 'person_a0000001', firstName: 'Ann', lastName: 'Young', favorite: true },
    ])
    const result = await tools.queryPersonTool('') as { items: Array<{ id: string; name: string }> }
    expect(result.items.map((item) => item.id)).toEqual(['person_current', 'person_a0000001', 'person_b0000001'])
    expect(at(result.items, 1).name).toBe('Ann Young')
  })

  it('uses the person row updatedAt and the requested archive', async () => {
    const tools = await peopleTools([
      { id: 'person_current', firstName: 'Riley', lastName: 'Example', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-02T00:00:00.000Z' },
      { id: 'person_alex', firstName: 'Alex', lastName: 'Example', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z', archived: true },
    ])
    const mentioned = await tools.queryPersonTool('Alex') as { items: Array<{ id: string; updatedAt: string }> }
    expect(mentioned.items.find((item) => item.id === 'person_alex')?.updatedAt).toBe('2026-08-01T00:00:00.000Z')
    const active = await tools.queryPersonTool({ query: 'Alex' }) as { items: Array<{ id: string }> }
    expect(active.items.map((item) => item.id)).not.toContain('person_alex')
    const archived = await tools.queryPersonTool({ query: '', archive: 'archived' }) as { items: Array<{ id: string }> }
    expect(archived.items.map((item) => item.id)).toEqual(['person_alex'])
  })
})

function taskListRow(overrides: Partial<TaskListRow> = {}): TaskListRow {
  return {
    kind: 'task',
    id: 'task_1',
    title: 'Task',
    name: 'Task',
    status: 'open',
    dueDate: '',
    assignees: [],
    urgent: false,
    projectId: undefined,
    parentTaskId: undefined,
    sequence: 1,
    transcriptId: undefined,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    path: 'task/task_1.toml',
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function noteListRow(overrides: Partial<NoteListRow> = {}): NoteListRow {
  return {
    kind: 'note',
    id: 'note_1',
    title: 'Note',
    excerpt: 'Note',
    bodyLength: 4,
    people: [],
    taskId: undefined,
    projectId: undefined,
    transcriptId: undefined,
    sequence: 1,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    path: 'note/note_1.toml',
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function transcriptListRow(overrides: Partial<TranscriptListRow> = {}): TranscriptListRow {
  return {
    kind: 'transcript',
    id: 'transcript_1',
    title: 'Transcript',
    name: 'Transcript',
    date: '2026-06-01',
    projectId: undefined,
    taskId: undefined,
    participants: [],
    excerpt: '',
    bodyLength: 0,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    path: 'transcript/transcript_1.toml',
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function personListRow(overrides: Partial<PersonListRow> = {}): PersonListRow {
  return {
    kind: 'person',
    id: 'person_1',
    title: 'Person',
    firstName: 'Person',
    lastName: '',
    name: 'Person',
    favorite: false,
    activityCount: 0,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    path: 'person/person_1.toml',
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function projectListRow(overrides: Partial<ProjectListRow> = {}): ProjectListRow {
  return {
    kind: 'project',
    id: 'project_1',
    title: 'Project',
    name: 'Project',
    description: '',
    favorite: false,
    ownerId: undefined,
    members: [],
    parentProjectId: undefined,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    path: 'project/project_1.toml',
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function chatListRow(overrides: Partial<ChatListRow> = {}): ChatListRow {
  return {
    id: 'chat_1',
    title: 'Chat',
    name: 'Chat',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    path: 'chat/chat_1.json',
    pinned: false,
    archived: false,
    projectId: undefined,
    messageText: '',
    messageCount: 0,
    ...overrides,
  }
}

describe('query filters and nested index errors', () => {
  it('loads the requested day archive', async () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const filters = input.filters as { id?: unknown } | undefined
      const id = typeof filters?.id === 'string' ? filters.id : ''
      return readModelListResult(input, id ? [taskListRow({ id, name: id })] as unknown as ReadModelListRow<typeof input.kind>[] : [])
    })
    const tools = createWorkspaceQueryTools({
      readModel: fakeReadModelReader({
        listRows: ({ input }) => queryListRows(input) as never,
        calendarRows: (args) => {
          const archive = args.kinds[0]?.filters?.archive
          const id = archive === 'archived' ? 'task_old' : 'task_live'
          return { rows: [{ kind: 'task', id, value: '2026-06-01' }], truncatedKinds: [] }
        },
      }),
      taskListToday: '2026-06-01',
      projectNameFor: () => '',
      personReferenceLabel: (id) => id,
    })
    const archived = await tools.queryDayTool({ date: '2026-06-01', archive: 'archived' }) as { archive: string; items: Array<{ id: string }> }
    expect(archived.archive).toBe('archived')
    expect(archived.items.map((item) => item.id)).toEqual(['task_old'])
    const active = await tools.queryDayTool({ date: '2026-06-01' }) as { archive: string; items: Array<{ id: string }> }
    expect(active).toMatchObject({ archive: 'active', items: [{ id: 'task_live' }] })
  })

  it('fails query_projects when the nested task count errors, and keeps a real zero', async () => {
    let failTasks = true
    const queryListRows = readModelQueryListRowsSpy((input) => {
      if (input.kind === 'task') return readModelListResult(input, [], failTasks ? { error: 'task index down', totalCount: 0 } : { totalCount: 0 })
      return readModelListResult(input, input.search ? [projectListRow({ id: 'project_alpha', name: 'Harbor' })] as unknown as ReadModelListRow<typeof input.kind>[] : [], { totalCount: 1 })
    })
    const tools = createWorkspaceQueryTools({
      readModel: fakeReadModelReader({ listRows: ({ input }) => queryListRows(input) as never }),
      taskListToday: '2026-06-01',
      projectNameFor: () => '',
      personReferenceLabel: (id) => id,
    })
    await expect(tools.queryProjectTool({ query: 'Harbor' })).resolves.toMatchObject({ ok: false, error: 'task index down', items: [] })
    failTasks = false
    await expect(tools.queryProjectTool({ query: 'Harbor' })).resolves.toMatchObject({ ok: true, items: [{ id: 'project_alpha', parentName: '', ancestorPath: [], directTaskCount: 0, subtreeTaskCount: 0, taskCount: 0, tasks: [] }] })
  })
})

describe('null read model', () => {
  it('returns the unavailable string instead of a zero-count search', async () => {
    const tools = createWorkspaceQueryTools({
      readModel: null,
      taskListToday: '2026-06-01',
      projectNameFor: () => '',
      personReferenceLabel: (id) => id,
    })
    const calls = [
      tools.queryTaskTool('harbor'),
      tools.queryNoteTool('harbor'),
      tools.queryPersonTool('Alex'),
      tools.queryProjectTool('harbor'),
      tools.queryTranscriptTool('harbor'),
      tools.queryChatTool('harbor'),
      tools.queryDayTool('2026-06-01'),
    ]
    const results = await Promise.all(calls)
    for (const result of results) {
      expect(result).toMatchObject({ ok: false })
      expect((result as { error?: string }).error).toMatch(/^The vault index (?:can't list|couldn't answer)/u)
      expect(result).not.toHaveProperty('totalCount')
    }
  })
})

describe('query_browser_history tool', () => {
  it('reports unavailability when the platform has no browser history', async () => {
    const tools = testTools()
    await expect(tools.queryBrowserHistoryTool('example')).resolves.toEqual({
      ok: false,
      available: false,
      error: 'Browser history is not available on this device.',
      reason: 'Browser history is not available on this device.',
      items: [],
      provenance: { tool: 'query_browser_history', at: expect.any(String) },
    })
  })

  it('returns recency-ranked history rows through the injected search, once consent is granted', async () => {
    const calls: Array<{ query: string; limit?: number }> = []
    const tools = createWorkspaceQueryTools({
      readModel: null,
      taskListToday: '2026-06-01',
      projectNameFor: () => '',
      personReferenceLabel: (id) => id,
      browserHistoryConsentGranted: true,
      searchBrowserHistory: (query, limit) => {
        calls.push({ query, limit })
        return Promise.resolve({ ok: true as const, rows: [
          { url: 'https://example.com/', title: 'Example', visitedAt: '2026-06-01T10:00:00.000Z' },
        ] })
      },
    })
    const result = await tools.queryBrowserHistoryTool('example')
    expect(calls).toEqual([{ query: 'example', limit: 20 }])
    expect(result).toMatchObject({
      available: true,
      items: [{ url: 'https://example.com/', title: 'Example', visitedAt: '2026-06-01T10:00:00.000Z' }],
    })
  })

  it('refuses without consent even when history search is available (B7 — never sent to a model without opt-in)', async () => {
    const calls: Array<{ query: string; limit?: number }> = []
    const tools = createWorkspaceQueryTools({
      readModel: null,
      taskListToday: '2026-06-01',
      projectNameFor: () => '',
      personReferenceLabel: (id) => id,
      // browserHistoryConsentGranted omitted — must default to refused, not "available".
      searchBrowserHistory: (query, limit) => {
        calls.push({ query, limit })
        return Promise.resolve({ ok: true as const, rows: [{ url: 'https://example.com/', title: 'Example', visitedAt: '2026-06-01T10:00:00.000Z' }] })
      },
    })
    const result = await tools.queryBrowserHistoryTool('example')
    expect(calls).toEqual([])
    expect(result).toEqual({
      ok: false,
      available: false,
      error: 'Browser history access requires consent in Settings.',
      reason: 'Browser history access requires consent in Settings.',
      items: [],
      provenance: { tool: 'query_browser_history', at: expect.any(String) },
    })
  })
})
