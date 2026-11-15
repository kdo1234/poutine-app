import { describe, expect, it } from 'vitest'
import { sourceRecordFixture as sourceRecord, noteRecordFixture, paperRecordFixture as paperRecord, personRecordFixture as personRecord, projectRecordFixture as projectRecord, taskRecordFixture, transcriptRecordFixture as transcriptRecord } from '../../test/recordFixtures'
import { deleteReadModelRows, queryFileLinkers, installReadModelSchema, queryListRows, upsertReadModelRows, validateConfiguredReadModelRows, validateKindReadModelRows } from './index'
import { nodeTestIndex, sqlRows, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'

describe('task read-model indexing', () => {
  it('rebuilds task read-model rows through the active workspace index', async () => {
    const index = nodeTestIndex()

    index.indexWorkspace([], [], [taskRecordFixture({ urgent: true, id: 'task_00000001', name: 'Rebuild task', assignees: ['person_riley'] })], '/vault')

    expect(validateConfiguredReadModelRows(testReadModelDb(index)).ok).toBe(true)
    expect(queryListRows(testReadModelDb(index), { kind: 'task', search: 'rebuild', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000001'])
  })

  it('indexes a task\'s tags as lower-case value-join rows, and replaces them on reindex', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [taskRecordFixture({ id: 'task_00000001', name: 'Tagged', tags: ['Home', 'home', 'garden'] })], '/vault')
    expect(rows(testReadModelDb(index), 'SELECT "taskId", "tag" FROM "task_tags" ORDER BY "tag"')).toEqual([
      { taskId: 'task_00000001', tag: 'garden' },
      { taskId: 'task_00000001', tag: 'home' },
    ])
    index.indexWorkspaceDelta({ root: '/vault', objects: [taskRecordFixture({ id: 'task_00000001', name: 'Tagged', tags: ['work'] })] })
    expect(rows(testReadModelDb(index), 'SELECT "taskId", "tag" FROM "task_tags" ORDER BY "tag"')).toEqual([{ taskId: 'task_00000001', tag: 'work' }])
  })

  it('scoped reindex updates and deletes only changed task read-model rows', async () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [
      taskRecordFixture({ urgent: true, id: 'task_00000001', name: 'Original task', assignees: ['person_a'] }),
      taskRecordFixture({ urgent: true, id: 'task_00000002', name: 'Untouched task', assignees: ['person_b'] }),
    ], '/vault')

    index.indexWorkspaceDelta({ root: '/vault', objects: [taskRecordFixture({ urgent: true, id: 'task_00000001', name: 'Updated task', assignees: ['person_c'] })] })

    expect(queryListRows(testReadModelDb(index), { kind: 'task', search: 'updated', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000001'])
    expect(queryListRows(testReadModelDb(index), { kind: 'task', search: 'untouched', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000002'])
    expect(rows(testReadModelDb(index), 'SELECT "taskId", "personId" FROM "task_assignees" ORDER BY "taskId", "personId"')).toEqual([
      { taskId: 'task_00000001', personId: 'person_c' },
      { taskId: 'task_00000002', personId: 'person_b' },
    ])

    // An absolute path under the root is converted to the vault-relative row path.
    index.indexWorkspaceDelta({ root: '/vault', objects: [], deletedPaths: ['/vault/task/task_00000001.toml'] })

    expect(queryListRows(testReadModelDb(index), { kind: 'task', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000002'])
    expect(rows(testReadModelDb(index), 'SELECT "taskId", "personId" FROM "task_assignees" ORDER BY "taskId", "personId"')).toEqual([
      { taskId: 'task_00000002', personId: 'person_b' },
    ])
  })

  it('inserts task owner, assignee join, and FTS rows with canonical fields', async () => {
    const db = await dbWithReadModel()
    const task = taskRecordFixture({ name: 'Ship read model', urgent: true, assignees: ['person_riley', 'person_riley', 'person_mira'], projectId: 'project_alpha' })

    upsertReadModelRows(db, 'task', task, 'task/task_1.toml')

    expect(rows(db, 'SELECT "id", "path", "name", "status", "dueDate", "urgent", "projectId", "createdAt", "updatedAt" FROM "task"')).toEqual([
      {
        id: 'task_1',
        path: 'task/task_1.toml',
        name: 'Ship read model',
        status: 'open',
        dueDate: '2026-07-01',
        urgent: 1,
        projectId: 'project_alpha',
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:05:00.000Z',
      },
    ])
    expect(rows(db, 'SELECT "taskId", "personId" FROM "task_assignees" ORDER BY "personId"')).toEqual([
      { taskId: 'task_1', personId: 'person_mira' },
      { taskId: 'task_1', personId: 'person_riley' },
    ])
    expect(rows(db, 'SELECT "id", "name" FROM "task_fts"')).toEqual([{ id: 'task_1', name: 'Ship read model' }])
  })

  it('queries linked task rows by source chat fields', async () => {
    const db = await dbWithReadModel()

    upsertReadModelRows(db, 'task', taskRecordFixture({ urgent: true, id: 'task_linked', name: 'Linked task', sourceChatId: 'chat_current', sourceChatMessageId: 'msg_current' }), 'task/task_linked.toml')
    upsertReadModelRows(db, 'task', taskRecordFixture({ urgent: true, id: 'task_other', name: 'Other task', sourceChatId: 'chat_other', sourceChatMessageId: 'msg_current' }), 'task/task_other.toml')

    const result = queryListRows(db, {
      kind: 'task',
      filters: { sourceChatId: 'chat_current', sourceChatMessageId: 'msg_current' },
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.map((row) => row.id)).toEqual(['task_linked'])
    expect(result.rows[0]?.fields).toMatchObject({
      sourceChatId: 'chat_current',
      sourceChatMessageId: 'msg_current',
    })
  })

  it('replaces only the changed task assignee joins', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, id: 'task_1', assignees: ['person_a', 'person_b'] }), 'task/task_1.toml')
    upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, id: 'task_2', assignees: ['person_c'] }), 'task/task_2.toml')

    upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, id: 'task_1', assignees: ['person_d'] }), 'task/task_1.toml')

    expect(rows(db, 'SELECT "taskId", "personId" FROM "task_assignees" ORDER BY "taskId", "personId"')).toEqual([
      { taskId: 'task_1', personId: 'person_d' },
      { taskId: 'task_2', personId: 'person_c' },
    ])
  })

  it('deletes task owner, assignee join, and FTS rows by path', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, assignees: ['person_a'] }), 'task/task_1.toml')

    deleteReadModelRows(db, 'task', { path: 'task/task_1.toml' })

    expect(rows(db, 'SELECT "id" FROM "task"')).toEqual([])
    expect(rows(db, 'SELECT "taskId", "personId" FROM "task_assignees"')).toEqual([])
    expect(rows(db, 'SELECT "id" FROM "task_fts"')).toEqual([])
  })

  it('inserts note owner, people join, and FTS rows with canonical fields', async () => {
    const db = await dbWithReadModel()
    const note = noteRecordFixture({ body: 'Ship read model note', people: ['person_riley', 'person_riley', 'person_mira'], projectId: 'project_alpha', taskId: 'task_1' })

    upsertReadModelRows(db, 'note', note, 'note/note_1.md')

    expect(rows(db, 'SELECT "id", "path", "body", "sequence", "taskId", "projectId", "createdAt", "updatedAt" FROM "note"')).toEqual([
      {
        id: 'note_1',
        path: 'note/note_1.md',
        body: 'Ship read model note',
        sequence: 0,
        taskId: 'task_1',
        projectId: 'project_alpha',
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:05:00.000Z',
      },
    ])
    expect(rows(db, 'SELECT "noteId", "personId" FROM "note_people" ORDER BY "personId"')).toEqual([
      { noteId: 'note_1', personId: 'person_mira' },
      { noteId: 'note_1', personId: 'person_riley' },
    ])
    expect(rows(db, 'SELECT "id", "body" FROM "note_fts"')).toEqual([{ id: 'note_1', body: 'Ship read model note' }])
  })

  it('replaces only the changed note people joins and deletes note read-model rows by path', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'note', noteRecordFixture({ body: 'Ship read model note', id: 'note_1', people: ['person_a', 'person_b'] }), 'note/note_1.md')
    upsertReadModelRows(db, 'note', noteRecordFixture({ body: 'Ship read model note', id: 'note_2', people: ['person_c'] }), 'note/note_2.md')

    upsertReadModelRows(db, 'note', noteRecordFixture({ body: 'Ship read model note', id: 'note_1', people: ['person_d'] }), 'note/note_1.md')

    expect(rows(db, 'SELECT "noteId", "personId" FROM "note_people" ORDER BY "noteId", "personId"')).toEqual([
      { noteId: 'note_1', personId: 'person_d' },
      { noteId: 'note_2', personId: 'person_c' },
    ])

    deleteReadModelRows(db, 'note', { path: 'note/note_1.md' })

    expect(rows(db, 'SELECT "id" FROM "note" ORDER BY "id"')).toEqual([{ id: 'note_2' }])
    expect(rows(db, 'SELECT "noteId", "personId" FROM "note_people" ORDER BY "noteId", "personId"')).toEqual([
      { noteId: 'note_2', personId: 'person_c' },
    ])
    expect(rows(db, 'SELECT "id" FROM "note_fts" ORDER BY "id"')).toEqual([{ id: 'note_2' }])
  })

  it('updates note read-model rows through the active workspace index', async () => {
    const index = nodeTestIndex()

    index.indexWorkspace([], [], [noteRecordFixture({ id: 'note_00000001', body: 'Workspace note', people: ['person_riley'] })], '/vault')

    expect(rows(testReadModelDb(index), 'SELECT "id", "body" FROM "note"')).toEqual([{ id: 'note_00000001', body: 'Workspace note' }])
    expect(rows(testReadModelDb(index), 'SELECT "noteId", "personId" FROM "note_people"')).toEqual([{ noteId: 'note_00000001', personId: 'person_riley' }])

    index.indexWorkspaceDelta({ root: '/vault', deletedPaths: ['/vault/note/note_00000001.md'] })

    expect(rows(testReadModelDb(index), 'SELECT "id" FROM "note"')).toEqual([])
    expect(rows(testReadModelDb(index), 'SELECT "noteId", "personId" FROM "note_people"')).toEqual([])
    expect(rows(testReadModelDb(index), 'SELECT "id" FROM "note_fts"')).toEqual([])
  })

  it('queries linked note rows by source chat fields', async () => {
    const db = await dbWithReadModel()

    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_linked', body: 'Linked note', sourceChatId: 'chat_current', sourceChatMessageId: 'msg_current' }), 'note/note_linked.md')
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_other', body: 'Other note', sourceChatId: 'chat_other', sourceChatMessageId: 'msg_current' }), 'note/note_other.md')

    const result = queryListRows(db, {
      kind: 'note',
      filters: { sourceChatId: 'chat_current', sourceChatMessageId: 'msg_current' },
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.map((row) => row.id)).toEqual(['note_linked'])
    expect(result.rows[0]?.fields).toMatchObject({
      sourceChatId: 'chat_current',
      sourceChatMessageId: 'msg_current',
    })
  })

  it('inserts, updates, deletes, and queries project read-model rows', async () => {
    const db = await dbWithReadModel()
    const project = projectRecord({
      id: 'project_alpha',
      name: 'Alpha Project',
      description: 'Launch work',
      ownerId: 'person_owner',
      members: ['person_member', 'person_member', 'person_other'],
    })

    upsertReadModelRows(db, 'project', project, 'project/project_alpha.toml')

    expect(rows(db, 'SELECT "id", "path", "name", "description", "ownerId", "parentProjectId", "createdAt", "updatedAt" FROM "project"')).toEqual([
      {
        id: 'project_alpha',
        path: 'project/project_alpha.toml',
        name: 'Alpha Project',
        description: 'Launch work',
        ownerId: 'person_owner',
        parentProjectId: null,
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:05:00.000Z',
      },
    ])
    expect(rows(db, 'SELECT "projectId", "personId" FROM "project_members" ORDER BY "personId"')).toEqual([
      { projectId: 'project_alpha', personId: 'person_member' },
      { projectId: 'project_alpha', personId: 'person_other' },
    ])
    expect(rows(db, 'SELECT "id", "name", "description" FROM "project_fts"')).toEqual([{ id: 'project_alpha', name: 'Alpha Project', description: 'Launch work' }])

    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha', name: 'Beta Project', members: ['person_new'] }), 'project/project_alpha.toml')
    expect(rows(db, 'SELECT "projectId", "personId" FROM "project_members"')).toEqual([{ projectId: 'project_alpha', personId: 'person_new' }])
    expect(queryListRows(db, { kind: 'project', search: 'beta', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['project_alpha'])

    deleteReadModelRows(db, 'project', { path: 'project/project_alpha.toml' })
    expect(rows(db, 'SELECT "id" FROM "project"')).toEqual([])
    expect(rows(db, 'SELECT "projectId", "personId" FROM "project_members"')).toEqual([])
    expect(rows(db, 'SELECT "id" FROM "project_fts"')).toEqual([])
  })

  it('inserts, updates, deletes, and validates person read-model rows', async () => {
    const db = await dbWithReadModel()
    const person = personRecord({
      id: 'person_riley',
      firstName: 'Riley',
      lastName: 'Tan',
      favorite: true,
    })

    upsertReadModelRows(db, 'person', person, 'person/person_riley.toml')

    expect(rows(db, 'SELECT "id", "path", "firstName", "lastName", "favorite", "createdAt", "updatedAt" FROM "person"')).toEqual([
      {
        id: 'person_riley',
        path: 'person/person_riley.toml',
        firstName: 'Riley',
        lastName: 'Tan',
        favorite: 1,
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:05:00.000Z',
      },
    ])
    expect(rows(db, 'SELECT "id", "firstName", "lastName" FROM "person_fts"')).toEqual([
      { id: 'person_riley', firstName: 'Riley', lastName: 'Tan' },
    ])
    expect(queryListRows(db, { kind: 'person', search: 'riley', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['person_riley'])
    expect(validateKindReadModelRows(db, 'person')).toEqual({ ok: true, issues: [] })

    upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley', firstName: 'Kaito', lastName: 'Tan' }), 'person/person_riley.toml')
    expect(queryListRows(db, { kind: 'person', search: 'kaito', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['person_riley'])

    deleteReadModelRows(db, 'person', { path: 'person/person_riley.toml' })
    expect(rows(db, 'SELECT "id" FROM "person"')).toEqual([])
    expect(rows(db, 'SELECT "id" FROM "person_fts"')).toEqual([])
  })

  it('inserts, updates, deletes, and validates transcript read-model rows', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley' }), 'person/person_riley.toml')
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha' }), 'project/project_alpha.toml')
    upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, id: 'task_alpha' }), 'task/task_alpha.toml')
    const transcript = transcriptRecord({
      id: 'transcript_alpha',
      name: 'Alpha transcript',
      projectId: 'project_alpha',
      taskId: 'task_alpha',
      participants: ['person_riley', 'person_riley'],
      transcript: 'Discuss alpha',
    })

    upsertReadModelRows(db, 'transcript', transcript, 'transcript/transcript_alpha.toml')

    expect(rows(db, 'SELECT "id", "path", "name", "date", "projectId", "taskId", "transcript", "createdAt", "updatedAt" FROM "transcript"')).toEqual([
      {
        id: 'transcript_alpha',
        path: 'transcript/transcript_alpha.toml',
        name: 'Alpha transcript',
        date: '2026-06-10',
        projectId: 'project_alpha',
        taskId: 'task_alpha',
        transcript: 'Discuss alpha',
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:05:00.000Z',
      },
    ])
    expect(rows(db, 'SELECT "transcriptId", "personId" FROM "transcript_participants"')).toEqual([
      { transcriptId: 'transcript_alpha', personId: 'person_riley' },
    ])
    expect(rows(db, 'SELECT "id", "name", "transcript" FROM "transcript_fts"')).toEqual([
      { id: 'transcript_alpha', name: 'Alpha transcript', transcript: 'Discuss alpha' },
    ])
    expect(queryListRows(db, { kind: 'transcript', search: 'alpha', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['transcript_alpha'])
    expect(validateKindReadModelRows(db, 'transcript')).toEqual({ ok: true, issues: [] })

    upsertReadModelRows(db, 'transcript', transcriptRecord({ id: 'transcript_alpha', name: 'Beta transcript', participants: [] }), 'transcript/transcript_alpha.toml')
    expect(rows(db, 'SELECT "transcriptId", "personId" FROM "transcript_participants"')).toEqual([])
    expect(queryListRows(db, { kind: 'transcript', search: 'beta', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['transcript_alpha'])

    deleteReadModelRows(db, 'transcript', { path: 'transcript/transcript_alpha.toml' })
    expect(rows(db, 'SELECT "id" FROM "transcript"')).toEqual([])
    expect(rows(db, 'SELECT "id" FROM "transcript_fts"')).toEqual([])
  })

  it('inserts, updates, deletes, and validates document read-model rows', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha' }), 'project/project_alpha.toml')
    const document = sourceRecord({
      id: 'source_alpha',
      name: 'Alpha source',
      mediaType: 'pdf',
      uri: 'https://example.test/alpha.pdf',
      canonicalUri: 'https://example.test/alpha.pdf',
      originalFileName: 'alpha.pdf',
      projectId: 'project_alpha',
      readableText: 'Discuss alpha source',
      pageCount: 3,
    })

    upsertReadModelRows(db, 'source', document, 'source/source_alpha.toml')

    expect(rows(db, 'SELECT "id", "path", "name", "mediaType", "uri", "projectId", "canonicalUri", "originalFileName", "pageCount", "createdAt", "updatedAt" FROM "source"')).toEqual([
      {
        id: 'source_alpha',
        path: 'source/source_alpha.toml',
        name: 'Alpha source',
        mediaType: 'pdf',
        uri: 'https://example.test/alpha.pdf',
        projectId: 'project_alpha',
        canonicalUri: 'https://example.test/alpha.pdf',
        originalFileName: 'alpha.pdf',
        pageCount: 3,
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:05:00.000Z',
      },
    ])
    expect(rows(db, 'SELECT "id", "name", "readableText" FROM "source_fts"')).toEqual([
      { id: 'source_alpha', name: 'Alpha source', readableText: 'Discuss alpha source' },
    ])
    expect(queryListRows(db, { kind: 'source', search: 'discuss', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['source_alpha'])
    expect(validateKindReadModelRows(db, 'source')).toEqual({ ok: true, issues: [] })

    upsertReadModelRows(db, 'source', sourceRecord({ id: 'source_alpha', name: 'Beta source', readableText: 'Beta reference' }), 'source/source_alpha.toml')
    expect(queryListRows(db, { kind: 'source', search: 'beta', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['source_alpha'])

    deleteReadModelRows(db, 'source', { path: 'source/source_alpha.toml' })
    expect(rows(db, 'SELECT "id" FROM "source"')).toEqual([])
    expect(rows(db, 'SELECT "id" FROM "source_fts"')).toEqual([])
  })

  it('indexes a source file\'s size, task, chat and people join, and lists it by person and task (sources replace attachments)', async () => {
    const db = await dbWithReadModel()
    const file = sourceRecord({ id: 'source_file_a', name: 'Receipt', mediaType: 'other', originalFileName: 'receipt.zip', byteSize: 2048, taskId: 'task_1', chatId: 'chat_1', people: ['person_mira', 'person_riley', 'person_mira'] })
    upsertReadModelRows(db, 'source', file, 'source/source_file_a.toml')
    upsertReadModelRows(db, 'source', sourceRecord({ id: 'source_file_b', name: 'Other', mediaType: 'text' }), 'source/source_file_b.toml')

    expect(rows(db, 'SELECT "id", "mediaType", "byteSize", "taskId", "chatId" FROM "source" WHERE "id" = \'source_file_a\'')).toEqual([
      { id: 'source_file_a', mediaType: 'other', byteSize: 2048, taskId: 'task_1', chatId: 'chat_1' },
    ])
    expect(rows(db, 'SELECT "sourceId", "personId" FROM "source_people" ORDER BY "personId"')).toEqual([
      { sourceId: 'source_file_a', personId: 'person_mira' },
      { sourceId: 'source_file_a', personId: 'person_riley' },
    ])
    const listed = (filters: Record<string, string>) => queryListRows(db, { kind: 'source', filters, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)
    expect(listed({ personId: 'person_riley' })).toEqual(['source_file_a'])
    expect(listed({ taskId: 'task_1' })).toEqual(['source_file_a'])
    expect(listed({ mediaType: 'text' })).toEqual(['source_file_b'])
  })

  it('inserts, updates, deletes, and validates paper read-model rows', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley' }), 'person/person_riley.toml')
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha' }), 'project/project_alpha.toml')
    upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, id: 'task_alpha' }), 'task/task_alpha.toml')
    const paper = paperRecord({
      id: 'paper_alpha',
      name: 'Alpha paper',
      projectId: 'project_alpha',
      taskId: 'task_alpha',
      participants: ['person_riley', 'person_riley'],
    })

    upsertReadModelRows(db, 'paper', paper, 'paper/paper_alpha.toml')

    expect(rows(db, 'SELECT "id", "path", "name", "date", "projectId", "taskId", "createdAt", "updatedAt" FROM "paper"')).toEqual([
      {
        id: 'paper_alpha',
        path: 'paper/paper_alpha.toml',
        name: 'Alpha paper',
        date: '2026-06-10',
        projectId: 'project_alpha',
        taskId: 'task_alpha',
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:05:00.000Z',
      },
    ])
    expect(rows(db, 'SELECT "paperId", "personId" FROM "paper_participants"')).toEqual([
      { paperId: 'paper_alpha', personId: 'person_riley' },
    ])
    expect(rows(db, 'SELECT "id", "name" FROM "paper_fts"')).toEqual([
      { id: 'paper_alpha', name: 'Alpha paper' },
    ])
    expect(queryListRows(db, { kind: 'paper', search: 'alpha', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['paper_alpha'])
    expect(validateKindReadModelRows(db, 'paper')).toEqual({ ok: true, issues: [] })

    upsertReadModelRows(db, 'paper', paperRecord({ id: 'paper_alpha', name: 'Beta paper', participants: [] }), 'paper/paper_alpha.toml')
    expect(rows(db, 'SELECT "paperId", "personId" FROM "paper_participants"')).toEqual([])
    expect(queryListRows(db, { kind: 'paper', search: 'beta', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['paper_alpha'])

    deleteReadModelRows(db, 'paper', { path: 'paper/paper_alpha.toml' })
    expect(rows(db, 'SELECT "id" FROM "paper"')).toEqual([])
    expect(rows(db, 'SELECT "id" FROM "paper_fts"')).toEqual([])
  })

  it('rolls back the task transaction if publication fails', async () => {
    const db = await dbWithReadModel()

    expect(() => db.transaction(() => {
      db.run('INSERT INTO "task" ("vault_id", "id", "path", "name", "status", "urgent", "pinned", "archived", "createdAt", "updatedAt") VALUES (\'vault_test\', ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        'task_rollback',
        'task/task_rollback.toml',
        'Rollback me',
        'open',
        0,
        0,
        0,
        '2026-06-27T10:00:00.000Z',
        '2026-06-27T10:00:00.000Z',
      ])
      throw new Error('boom')
    })).toThrow('boom')

    expect(rows(db, 'SELECT "id" FROM "task" WHERE "id" = ?', ['task_rollback'])).toEqual([])
  })

  it('validates date formats, missing targets, owner rows, and FTS consistency', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha' }), 'project/project_alpha.toml')
    upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley' }), 'person/person_riley.toml')

    upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, assignees: ['person_riley'], projectId: 'project_alpha', completedAt: '2026-06-26' }), 'task/task_1.toml')
    expect(validateKindReadModelRows(db, 'task')).toEqual({ ok: true, issues: [] })

    expect(() => upsertReadModelRows(db, 'task', taskRecordFixture({ name: 'Ship read model', urgent: true, id: 'task_bad', assignees: ['person_missing'], projectId: 'project_missing', dueDate: 'July 1', completedAt: '2026-06-27T10:00:00.000Z', createdAt: '2026-06-27 10:00' }), 'task/task_bad.toml')).toThrow(/invalid (createdAt|dueDate)/)
    expect(rows(db, 'SELECT "id" FROM "task" WHERE "id" = ?', ['task_bad'])).toEqual([])

    db.run('INSERT INTO "task" ("vault_id", "id", "path", "name", "status", "dueDate", "urgent", "completedAt", "pinned", "archived", "createdAt", "updatedAt") VALUES (\'vault_test\', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      'task_bad',
      'task/task_bad.toml',
      'Bad task',
      'open',
      'July 1',
      0,
      '2026-06-27T10:00:00.000Z',
      0,
      0,
      '2026-06-27 10:00',
      '2026-06-27T10:05:00.000Z',
    ])
    db.run('INSERT OR IGNORE INTO "task_assignees" ("vault_id", "taskId", "personId") VALUES (\'vault_test\', ?, ?)', ['task_bad', 'person_missing'])
    db.run('INSERT OR IGNORE INTO "task_assignees" ("vault_id", "taskId", "personId") VALUES (\'vault_test\', ?, ?)', ['task_missing_owner', 'person_riley'])

    expect(validateKindReadModelRows(db, 'task').issues.map((issue) => [issue.severity, issue.code, issue.id])).toEqual(expect.arrayContaining([
      ['error', 'invalid-utc-instant', 'task_bad'],
      ['error', 'invalid-date-only', 'task_bad'],
      ['warning', 'missing-reference', 'task_bad'],
      ['error', 'missing-owner-row', 'task_missing_owner'],
      ['error', 'fts-index-mismatch', ''],
    ]))
    expect(validateKindReadModelRows(db, 'task').ok).toBe(false)
  })

  it('validates note date formats, missing targets, owner rows, and FTS consistency', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha' }), 'project/project_alpha.toml')
    upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley' }), 'person/person_riley.toml')

    upsertReadModelRows(db, 'note', noteRecordFixture({ body: 'Ship read model note', people: ['person_riley'], projectId: 'project_alpha' }), 'note/note_1.md')
    expect(validateKindReadModelRows(db, 'note')).toEqual({ ok: true, issues: [] })

    expect(() => upsertReadModelRows(db, 'note', noteRecordFixture({ body: 'Ship read model note', id: 'note_bad', people: ['person_missing'], projectId: 'project_missing', createdAt: '2026-06-27 10:00' }), 'note/note_bad.md')).toThrow(/invalid createdAt/)
    expect(rows(db, 'SELECT "id" FROM "note" WHERE "id" = ?', ['note_bad'])).toEqual([])

    db.run('INSERT INTO "note" ("vault_id", "id", "path", "body", "sequence", "pinned", "archived", "createdAt", "updatedAt") VALUES (\'vault_test\', ?, ?, ?, ?, ?, ?, ?, ?)', [
      'note_bad',
      'note/note_bad.md',
      'Bad note',
      0,
      0,
      0,
      '2026-06-27 10:00',
      '2026-06-27T10:05:00.000Z',
    ])
    db.run('INSERT OR IGNORE INTO "note_people" ("vault_id", "noteId", "personId") VALUES (\'vault_test\', ?, ?)', ['note_bad', 'person_missing'])
    db.run('INSERT OR IGNORE INTO "note_people" ("vault_id", "noteId", "personId") VALUES (\'vault_test\', ?, ?)', ['note_missing_owner', 'person_riley'])

    expect(validateConfiguredReadModelRows(db).issues.map((issue) => [issue.severity, issue.code, issue.id])).toEqual(expect.arrayContaining([
      ['error', 'invalid-utc-instant', 'note_bad'],
      ['warning', 'missing-reference', 'note_bad'],
      ['error', 'missing-owner-row', 'note_missing_owner'],
      ['error', 'fts-index-mismatch', ''],
    ]))
    expect(validateConfiguredReadModelRows(db).ok).toBe(false)
  })

  it('validates person date formats, owner rows, and FTS consistency', async () => {
    const db = await dbWithReadModel()

    expect(() => upsertReadModelRows(db, 'person', personRecord({
      id: 'person_bad',
      createdAt: '2026-06-27 10:00',
    }), 'person/person_bad.toml')).toThrow(/invalid createdAt/)
    expect(rows(db, 'SELECT "id" FROM "person" WHERE "id" = ?', ['person_bad'])).toEqual([])

    db.run('INSERT INTO "person" ("vault_id", "id", "path", "firstName", "lastName", "favorite", "pinned", "archived", "createdAt", "updatedAt") VALUES (\'vault_test\', ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      'person_bad',
      'person/person_bad.toml',
      'Bad',
      'Person',
      0,
      0,
      0,
      '2026-06-27 10:00',
      '2026-06-27T10:05:00.000Z',
    ])

    expect(validateConfiguredReadModelRows(db).issues.map((issue) => [issue.severity, issue.code, issue.id])).toEqual(expect.arrayContaining([
      ['error', 'invalid-utc-instant', 'person_bad'],
      ['error', 'fts-index-mismatch', ''],
    ]))
    expect(validateConfiguredReadModelRows(db).ok).toBe(false)
  })

  it('validates transcript date formats, missing targets, owner rows, and FTS consistency', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley' }), 'person/person_riley.toml')

    expect(() => upsertReadModelRows(db, 'transcript', transcriptRecord({
      id: 'transcript_bad',
      date: 'June 10',
      createdAt: '2026-06-27 10:00',
    }), 'transcript/transcript_bad.toml')).toThrow(/invalid (createdAt|date)/)
    expect(rows(db, 'SELECT "id" FROM "transcript" WHERE "id" = ?', ['transcript_bad'])).toEqual([])

    db.run('INSERT INTO "transcript" ("vault_id", "id", "path", "name", "date", "projectId", "taskId", "transcript", "pinned", "archived", "createdAt", "updatedAt") VALUES (\'vault_test\', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      'transcript_bad',
      'transcript/transcript_bad.toml',
      'Bad transcript',
      'June 10',
      'project_missing',
      'task_missing',
      'Bad body',
      0,
      0,
      '2026-06-27 10:00',
      '2026-06-27T10:05:00.000Z',
    ])
    db.run('INSERT OR IGNORE INTO "transcript_participants" ("vault_id", "transcriptId", "personId") VALUES (\'vault_test\', ?, ?)', ['transcript_bad', 'person_missing'])
    db.run('INSERT OR IGNORE INTO "transcript_participants" ("vault_id", "transcriptId", "personId") VALUES (\'vault_test\', ?, ?)', ['transcript_missing_owner', 'person_riley'])

    expect(validateConfiguredReadModelRows(db).issues.map((issue) => [issue.severity, issue.code, issue.id])).toEqual(expect.arrayContaining([
      ['error', 'invalid-date-only', 'transcript_bad'],
      ['error', 'invalid-utc-instant', 'transcript_bad'],
      ['warning', 'missing-reference', 'transcript_bad'],
      ['error', 'fts-index-mismatch', ''],
      ['error', 'missing-owner-row', 'transcript_missing_owner'],
    ]))
    expect(validateConfiguredReadModelRows(db).ok).toBe(false)
  })
})

async function dbWithReadModel() {
  const index = nodeTestIndex()
  installReadModelSchema(testReadModelDb(index))
  return testReadModelDb(index)
}





function rows(db: TestReadModelDb, sql: string, params: string[] = []) {
  return sqlRows(db, sql, params)
}

describe('kind side tables', () => {
  it('a kind with no extras writes no side rows', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [taskRecordFixture({ id: 'task_00000002', name: 'No side rows' })], '/vault')
    const db = testReadModelDb(index)
    for (const table of ['person_emails', 'person_merged_ids', 'person_name_keys', 'person_fuzzy_tokens']) expect(sqlRows(db, `SELECT count(*) AS n FROM "${table}"`)).toEqual([{ n: 0 }])
  })
})

describe('file link rows (path-link index)', () => {
  const linkRows = (db: TestReadModelDb) => rows(db, 'SELECT "from_kind", "from_id", "field", "to_path", "n", "is_image" FROM "file_links" ORDER BY "from_id", "field", "to_path"')

  it('follows a save, a field edit and a delete', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: '![a](../assets/Img.PNG) and [b](../assets/Img.PNG) and [c](doc.pdf)' }), 'note/note_1.md')
    expect(linkRows(db)).toEqual([
      { from_kind: 'note', from_id: 'note_1', field: 'body', to_path: 'assets/img.png', n: 2, is_image: 1 },
      { from_kind: 'note', from_id: 'note_1', field: 'body', to_path: 'note/doc.pdf', n: 1, is_image: 0 },
    ])

    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: '[c](doc.pdf)' }), 'note/note_1.md')
    expect(linkRows(db).map((row) => row.to_path)).toEqual(['note/doc.pdf'])

    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: 'no links' }), 'note/note_1.md')
    expect(linkRows(db)).toEqual([])

    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: '[c](doc.pdf)' }), 'note/note_1.md')
    deleteReadModelRows(db, 'note', { path: 'note/note_1.md' })
    expect(linkRows(db)).toEqual([])
  })

  it('finds a link that differs only in case by the same row key', async () => {
    const db = await dbWithReadModel()
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: '![a](/assets/Img.PNG)' }), 'note/note_1.md')
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_2', body: '![a](../ASSETS/img.png)' }), 'note/note_2.md')
    for (const path of ['assets/img.png', 'Assets/IMG.png']) {
      expect(queryFileLinkers(db, [path]).map((row) => row.id)).toEqual(['note_1', 'note_2'])
    }
    expect(queryFileLinkers(db, ['other/img.png'])).toEqual([])
  })

  it('refills the same rows when the index is dropped and rebuilt from the objects', () => {
    const objects = [noteRecordFixture({ id: 'note_1', body: '![a](../assets/a.png)' }), noteRecordFixture({ id: 'note_2', body: '[b](b.pdf)' })]
    const first = nodeTestIndex()
    first.indexWorkspace([], [], objects, '/vault')
    const before = linkRows(testReadModelDb(first))
    expect(before).toHaveLength(2)
    // A schema version change drops the index file; the rebuild starts on an empty database.
    const rebuilt = nodeTestIndex()
    expect(linkRows(testReadModelDb(rebuilt))).toEqual([])
    rebuilt.indexWorkspace([], [], objects, '/vault')
    expect(linkRows(testReadModelDb(rebuilt))).toEqual(before)
  })
})
