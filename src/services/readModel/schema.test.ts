import { describe, expect, it } from 'vitest'
import { createFtsTableSql, createIndexSql, createJoinTableSql, createTableSql, deriveKindSchema, deriveReadModelSchemaSql, deriveReadModelSchemaVersion, readModelFtsColumnNames, readModelKindConfigs, readModelListColumnNames, readModelSortableColumnNames, readModelSourceForKind } from './index'
import { at } from '../../test/at';

describe('read model schema derivation', () => {
  it('defines task read-model participation without duplicating SQLite field types', () => {
    const taskConfig = readModelKindConfigs.find((config) => config.kind === 'task')

    expect(taskConfig).toBeTruthy()
    expect(taskConfig?.joins).toEqual(['assignees', 'assigneeTeams', 'tags'])
    expect(taskConfig?.fields.find((field) => field.key === 'name')).toMatchObject({ fts: true, list: true, filter: true, sort: true })
    expect(taskConfig?.fields.find((field) => field.key === 'assignees')).toMatchObject({ storage: 'excluded' })
    expect(taskConfig?.fields.find((field) => field.key === 'sourceQuoteText')).toMatchObject({ storage: 'excluded' })
    expect(taskConfig?.fields.find((field) => field.key === 'dueDate')).toMatchObject({ dateKind: 'date-only' })
    expect(taskConfig?.fields.find((field) => field.key === 'completedAt')).toMatchObject({ dateKind: 'date-only' })
    expect(taskConfig?.fields.find((field) => field.key === 'createdAt')).toMatchObject({ dateKind: 'utc-instant' })
    expect(taskConfig?.fields.find((field) => field.key === 'updatedAt')).toMatchObject({ dateKind: 'utc-instant' })
    expect(taskConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)
  })

  it('derives the task owner table from object schema fields and read-model participation', () => {
    const schema = deriveKindSchema('task')

    expect(schema.tableName).toBe('task')
    expect(schema.columns.map((column) => [column.name, column.sqliteType, column.primaryKey, column.notNull, column.defaultSql])).toEqual([
      ['id', 'TEXT', true, true, undefined],
      ['path', 'TEXT', undefined, true, undefined],
      ['name', 'TEXT', undefined, true, undefined],
      ['status', 'TEXT', undefined, true, "'new'"],
      ['sequence', 'INTEGER', undefined, undefined, '0'],
      ['dueDate', 'TEXT', undefined, undefined, undefined],
      ['urgent', 'INTEGER', undefined, true, '0'],
      ['projectId', 'TEXT', undefined, undefined, undefined],
      ['parentTaskId', 'TEXT', undefined, undefined, undefined],
      ['transcriptId', 'TEXT', undefined, undefined, undefined],
      ['sourceId', 'TEXT', undefined, undefined, undefined],
      ['sourceChatId', 'TEXT', undefined, undefined, undefined],
      ['sourceChatMessageId', 'TEXT', undefined, undefined, undefined],
      ['sourcePaperId', 'TEXT', undefined, undefined, undefined],
      ['sourcePaperRowId', 'TEXT', undefined, undefined, undefined],
      ['completedAt', 'TEXT', undefined, undefined, undefined],
      ['recurrence', 'TEXT', undefined, undefined, "''"],
      ['recurrenceSourceId', 'TEXT', undefined, undefined, undefined],
      ['recurrenceSuccessorDate', 'TEXT', undefined, undefined, undefined],
      ['pinned', 'INTEGER', undefined, true, '0'],
      ['archived', 'INTEGER', undefined, true, '0'],
      ['createdAt', 'TEXT', undefined, true, undefined],
      ['updatedAt', 'TEXT', undefined, true, undefined],
    ])
    expect(schema.columns.some((column) => column.name === 'assignees')).toBe(false)
    expect(schema.columns.some((column) => column.name === 'sourceQuoteText')).toBe(false)
  })

  it('derives task join table, FTS table, and indexes', () => {
    const schema = deriveKindSchema('task')

    expect(schema.joins).toEqual([
      {
        sourceField: 'assignees',
        tableName: 'task_assignees',
        ownerColumn: 'taskId',
        targetColumn: 'personId',
        targetKind: 'person',
      },
      {
        sourceField: 'assigneeTeams',
        tableName: 'task_assigneeTeams',
        ownerColumn: 'taskId',
        targetColumn: 'teamId',
        targetKind: 'team',
      },
      // A value join: one lower-case tag per row, naming no object.
      {
        sourceField: 'tags',
        tableName: 'task_tags',
        ownerColumn: 'taskId',
        targetColumn: 'tag',
      },
    ])
    expect(schema.fts).toEqual({ tableName: 'task_fts', columns: ['name'], contentTable: 'task' })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_task_status', 'task', ['status']],
      ['idx_task_dueDate', 'task', ['dueDate']],
      ['idx_task_projectId', 'task', ['projectId']],
      ['idx_task_projectId_sequence', 'task', ['projectId', 'sequence']],
      ['idx_task_sourcePaperId_sourcePaperRowId', 'task', ['sourcePaperId', 'sourcePaperRowId']],
      ['idx_task_assignees_personId_taskId', 'task_assignees', ['personId', 'taskId']],
      ['idx_task_assigneeTeams_teamId_taskId', 'task_assigneeTeams', ['teamId', 'taskId']],
    ]))
  })

  it('names a self-referencing join column after the field (team.subteams → subteamId)', () => {
    expect(deriveKindSchema('team').joins.map((join) => [join.tableName, join.ownerColumn, join.targetColumn, join.targetKind])).toEqual([
      ['team_members', 'teamId', 'personId', 'person'],
      ['team_leads', 'teamId', 'personId', 'person'],
      ['team_subteams', 'teamId', 'subteamId', 'team'],
    ])
  })

  it('derives task query participation from read-model config', () => {
    expect(readModelListColumnNames('task')).toEqual([
      'id',
      'path',
      'name',
      'status',
      'sequence',
      'dueDate',
      'urgent',
      'projectId',
      'parentTaskId',
      'transcriptId',
      'sourceChatId',
      'sourceChatMessageId',
      'recurrence',
      'recurrenceSourceId',
      'recurrenceSuccessorDate',
      'pinned',
      'archived',
      'createdAt',
      'updatedAt',
    ])
    expect(readModelFtsColumnNames('task')).toEqual(['name'])
    expect([...readModelSortableColumnNames('task')].sort()).toEqual(['completedAt', 'createdAt', 'dueDate', 'name', 'sequence', 'status', 'updatedAt'])
  })

  it('derives chat schema from metadata source without an object schema', () => {
    const chatConfig = readModelKindConfigs.find((config) => config.kind === 'chat')
    const schema = deriveKindSchema('chat')

    expect(chatConfig).toBeTruthy()
    expect(readModelSourceForKind('chat')).toBe('chat-metadata')
    expect(chatConfig?.joins).toEqual([])
    expect(chatConfig?.fields.find((field) => field.key === 'name')).toMatchObject({ list: true, filter: true, sort: true })
    expect(chatConfig?.fields.find((field) => field.key === 'projectId')).toMatchObject({ list: true, filter: true })
    expect(chatConfig?.fields.find((field) => field.key === 'messageText')).toMatchObject({ list: true })
    expect(chatConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)
    expect(schema.tableName).toBe('chats')
    expect(schema.columns.map((column) => [column.name, column.sqliteType, column.primaryKey, column.notNull, column.defaultSql])).toEqual([
      ['id', 'TEXT', true, true, undefined],
      ['path', 'TEXT', undefined, true, undefined],
      ['name', 'TEXT', undefined, true, undefined],
      ['updatedAt', 'TEXT', undefined, true, undefined],
      ['pinned', 'INTEGER', undefined, true, '0'],
      ['archived', 'INTEGER', undefined, true, '0'],
      ['projectId', 'TEXT', undefined, undefined, "''"],
      ['messageText', 'TEXT', undefined, true, "''"],
      ['messageCount', 'INTEGER', undefined, true, '0'],
      ['startedOnDeviceId', 'TEXT', undefined, undefined, "''"],
      ['startedOnDeviceName', 'TEXT', undefined, undefined, "''"],
      ['source_hash', 'TEXT', undefined, true, "''"],
    ])
    expect(schema.joins).toEqual([])
    expect(schema.fts).toMatchObject({ tableName: 'chat_fts', columns: ['name', 'messageText'], contentTable: 'chats' })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_chats_projectId', 'chats', ['projectId']],
      ['idx_chats_updatedAt', 'chats', ['updatedAt']],
    ]))
    expect(readModelListColumnNames('chat')).toEqual(['id', 'path', 'name', 'updatedAt', 'pinned', 'archived', 'projectId', 'messageText', 'messageCount', 'startedOnDeviceId', 'startedOnDeviceName'])
    expect([...readModelSortableColumnNames('chat')].sort()).toEqual(['messageCount', 'name', 'updatedAt'])
  })

  it('derives note owner table, join table, FTS table, and indexes from config', () => {
    const noteConfig = readModelKindConfigs.find((config) => config.kind === 'note')
    const schema = deriveKindSchema('note')

    expect(noteConfig).toBeTruthy()
    expect(noteConfig?.joins).toEqual(['people', 'tags'])
    expect(noteConfig?.fields.find((field) => field.key === 'body')).toMatchObject({ fts: true, list: true, filter: true })
    expect(noteConfig?.fields.find((field) => field.key === 'people')).toMatchObject({ storage: 'excluded' })
    expect(noteConfig?.fields.find((field) => field.key === 'sourceQuoteText')).toMatchObject({ storage: 'excluded' })
    expect(noteConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)

    expect(schema.tableName).toBe('note')
    expect(schema.columns.map((column) => [column.name, column.sqliteType, column.primaryKey, column.notNull, column.defaultSql])).toEqual([
      ['id', 'TEXT', true, true, undefined],
      ['path', 'TEXT', undefined, true, undefined],
      ['body', 'TEXT', undefined, undefined, "''"],
      ['sequence', 'INTEGER', undefined, undefined, '0'],
      ['taskId', 'TEXT', undefined, undefined, undefined],
      ['projectId', 'TEXT', undefined, undefined, undefined],
      ['transcriptId', 'TEXT', undefined, undefined, undefined],
      ['sourceId', 'TEXT', undefined, undefined, undefined],
      ['sourceChatId', 'TEXT', undefined, undefined, undefined],
      ['sourceChatMessageId', 'TEXT', undefined, undefined, undefined],
      ['sourcePaperId', 'TEXT', undefined, undefined, undefined],
      ['sourcePaperRowId', 'TEXT', undefined, undefined, undefined],
      ['pinned', 'INTEGER', undefined, true, '0'],
      ['archived', 'INTEGER', undefined, true, '0'],
      ['createdAt', 'TEXT', undefined, true, undefined],
      ['updatedAt', 'TEXT', undefined, true, undefined],
    ])
    expect(schema.columns.some((column) => column.name === 'people')).toBe(false)
    expect(schema.columns.some((column) => column.name === 'sourceQuoteText')).toBe(false)
    expect(schema.joins).toEqual([
      {
        sourceField: 'people',
        tableName: 'note_people',
        ownerColumn: 'noteId',
        targetColumn: 'personId',
        targetKind: 'person',
      },
      { sourceField: 'tags', tableName: 'note_tags', ownerColumn: 'noteId', targetColumn: 'tag' },
    ])
    expect(schema.fts).toEqual({ tableName: 'note_fts', columns: ['body', 'title'], contentTable: 'note' })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_note_taskId', 'note', ['taskId']],
      ['idx_note_projectId', 'note', ['projectId']],
      ['idx_note_transcriptId', 'note', ['transcriptId']],
      ['idx_note_taskId_sequence', 'note', ['taskId', 'sequence']],
      ['idx_note_people_personId_noteId', 'note_people', ['personId', 'noteId']],
    ]))
  })

  it('derives project owner table, join table, FTS table, and indexes from config', () => {
    const projectConfig = readModelKindConfigs.find((config) => config.kind === 'project')
    const schema = deriveKindSchema('project')

    expect(projectConfig).toBeTruthy()
    expect(projectConfig?.joins).toEqual(['members'])
    expect(projectConfig?.fields.find((field) => field.key === 'name')).toMatchObject({ fts: true, list: true, filter: true, sort: true })
    expect(projectConfig?.fields.find((field) => field.key === 'description')).toMatchObject({ fts: true, list: true })
    expect(projectConfig?.fields.find((field) => field.key === 'members')).toMatchObject({ storage: 'excluded' })
    expect(projectConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)

    expect(schema.tableName).toBe('project')
    expect(schema.columns.map((column) => column.name)).toEqual([
      'id',
      'path',
      'name',
      'description',
      'favorite',
      'ownerId',
      'parentProjectId',
      'system',
      'pinned',
      'archived',
      'createdAt',
      'updatedAt',
    ])
    expect(schema.columns.some((column) => column.name === 'members')).toBe(false)
    expect(schema.joins).toEqual([
      {
        sourceField: 'members',
        tableName: 'project_members',
        ownerColumn: 'projectId',
        targetColumn: 'personId',
        targetKind: 'person',
      },
    ])
    expect(schema.fts).toEqual({ tableName: 'project_fts', columns: ['name', 'description'], contentTable: 'project' })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_project_ownerId', 'project', ['ownerId']],
      ['idx_project_parentProjectId', 'project', ['parentProjectId']],
      ['idx_project_members_personId_projectId', 'project_members', ['personId', 'projectId']],
    ]))
  })

  it('derives person owner table, FTS table, and indexes from config', () => {
    const personConfig = readModelKindConfigs.find((config) => config.kind === 'person')
    const schema = deriveKindSchema('person')

    expect(personConfig).toBeTruthy()
    expect(personConfig?.joins).toEqual([])
    expect(personConfig?.fields.find((field) => field.key === 'firstName')).toMatchObject({ fts: true, list: true, filter: true, sort: true })
    expect(personConfig?.fields.find((field) => field.key === 'lastName')).toMatchObject({ fts: true, list: true, filter: true, sort: true })
    expect(personConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)

    expect(schema.tableName).toBe('person')
    expect(schema.columns.map((column) => [column.name, column.sqliteType, column.primaryKey, column.notNull, column.defaultSql])).toEqual([
      ['id', 'TEXT', true, true, undefined],
      ['path', 'TEXT', undefined, true, undefined],
      ['firstName', 'TEXT', undefined, true, undefined],
      ['lastName', 'TEXT', undefined, undefined, "''"],
      ['favorite', 'INTEGER', undefined, true, '0'],
      ['pinned', 'INTEGER', undefined, true, '0'],
      ['archived', 'INTEGER', undefined, true, '0'],
      ['createdAt', 'TEXT', undefined, true, undefined],
      ['updatedAt', 'TEXT', undefined, true, undefined],
    ])
    expect(schema.joins).toEqual([])
    expect(schema.fts).toEqual({ tableName: 'person_fts', columns: ['firstName', 'lastName'], contentTable: 'person' })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_person_firstName', 'person', ['firstName']],
      ['idx_person_lastName', 'person', ['lastName']],
      ['idx_person_lastName_firstName', 'person', ['lastName', 'firstName']],
    ]))
    expect(readModelListColumnNames('person')).toEqual(['id', 'path', 'firstName', 'lastName', 'favorite', 'pinned', 'archived', 'createdAt', 'updatedAt'])
    expect(readModelFtsColumnNames('person')).toEqual(['firstName', 'lastName'])
    expect([...readModelSortableColumnNames('person')].sort()).toEqual(['createdAt', 'firstName', 'lastName', 'updatedAt'])
  })

  it('derives transcript owner table, join table, FTS table, and indexes from config', () => {
    const transcriptConfig = readModelKindConfigs.find((config) => config.kind === 'transcript')
    const schema = deriveKindSchema('transcript')

    expect(transcriptConfig).toBeTruthy()
    expect(transcriptConfig?.joins).toEqual(['participants'])
    expect(transcriptConfig?.fields.find((field) => field.key === 'name')).toMatchObject({ fts: true, list: true, filter: true, sort: true })
    expect(transcriptConfig?.fields.find((field) => field.key === 'transcript')).toMatchObject({ fts: true, list: true })
    expect(transcriptConfig?.fields.find((field) => field.key === 'participants')).toMatchObject({ storage: 'excluded' })
    expect(transcriptConfig?.fields.find((field) => field.key === 'taskSuggestions')).toMatchObject({ storage: 'excluded' })
    expect(transcriptConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)

    expect(schema.tableName).toBe('transcript')
    expect(schema.columns.map((column) => column.name)).toEqual([
      'id',
      'path',
      'name',
      'date',
      'projectId',
      'taskId',
      'transcript',
      'pinned',
      'archived',
      'createdAt',
      'updatedAt',
    ])
    expect(schema.columns.some((column) => column.name === 'participants')).toBe(false)
    expect(schema.columns.some((column) => column.name === 'taskSuggestions')).toBe(false)
    expect(schema.joins).toEqual([
      {
        sourceField: 'participants',
        tableName: 'transcript_participants',
        ownerColumn: 'transcriptId',
        targetColumn: 'personId',
        targetKind: 'person',
      },
    ])
    expect(schema.fts).toEqual({ tableName: 'transcript_fts', columns: ['name', 'transcript'], contentTable: 'transcript' })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_transcript_projectId', 'transcript', ['projectId']],
      ['idx_transcript_taskId', 'transcript', ['taskId']],
      ['idx_transcript_date', 'transcript', ['date']],
      ['idx_transcript_participants_personId_transcriptId', 'transcript_participants', ['personId', 'transcriptId']],
    ]))
    expect(readModelListColumnNames('transcript')).toEqual(['id', 'path', 'name', 'date', 'projectId', 'taskId', 'pinned', 'archived', 'createdAt', 'updatedAt', 'excerpt', 'body_length'])
    expect(readModelFtsColumnNames('transcript')).toEqual(['name', 'transcript'])
    expect([...readModelSortableColumnNames('transcript')].sort()).toEqual(['createdAt', 'date', 'name', 'updatedAt'])
  })

  it('derives paper owner table, join table, FTS table, and indexes from config', () => {
    const paperConfig = readModelKindConfigs.find((config) => config.kind === 'paper')
    const schema = deriveKindSchema('paper')

    expect(paperConfig).toBeTruthy()
    expect(paperConfig?.joins).toEqual(['participants'])
    expect(paperConfig?.fields.find((field) => field.key === 'name')).toMatchObject({ fts: true, list: true, filter: true, sort: true })
    expect(paperConfig?.fields.find((field) => field.key === 'date')).toMatchObject({ list: true, filter: true, sort: true, dateKind: 'date-only' })
    expect(paperConfig?.fields.find((field) => field.key === 'participants')).toMatchObject({ storage: 'excluded' })
    expect(paperConfig?.fields.find((field) => field.key === 'rows')).toMatchObject({ storage: 'excluded' })
    expect(paperConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)

    expect(schema.tableName).toBe('paper')
    expect(schema.columns.map((column) => column.name)).toEqual([
      'id',
      'path',
      'date',
      'name',
      'projectId',
      'taskId',
      'pinned',
      'archived',
      'createdAt',
      'updatedAt',
    ])
    expect(schema.columns.some((column) => column.name === 'participants')).toBe(false)
    expect(schema.columns.some((column) => column.name === 'rows')).toBe(false)
    expect(schema.joins).toEqual([
      {
        sourceField: 'participants',
        tableName: 'paper_participants',
        ownerColumn: 'paperId',
        targetColumn: 'personId',
        targetKind: 'person',
      },
    ])
    expect(schema.fts).toEqual({ tableName: 'paper_fts', columns: ['name'], contentTable: 'paper' })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_paper_projectId', 'paper', ['projectId']],
      ['idx_paper_taskId', 'paper', ['taskId']],
      ['idx_paper_date', 'paper', ['date']],
      ['idx_paper_participants_personId_paperId', 'paper_participants', ['personId', 'paperId']],
    ]))
    expect(readModelListColumnNames('paper')).toEqual(['id', 'path', 'date', 'name', 'projectId', 'taskId', 'pinned', 'archived', 'createdAt', 'updatedAt'])
    expect(readModelFtsColumnNames('paper')).toEqual(['name'])
    expect([...readModelSortableColumnNames('paper')].sort()).toEqual(['createdAt', 'date', 'name', 'updatedAt'])
  })

  it('derives document owner table, FTS table, and indexes from config', () => {
    const documentConfig = readModelKindConfigs.find((config) => config.kind === 'source')
    const schema = deriveKindSchema('source')

    expect(documentConfig).toBeTruthy()
    expect(documentConfig?.joins).toEqual(['people'])
    expect(documentConfig?.fields.find((field) => field.key === 'name')).toMatchObject({ fts: true, list: true, filter: true, sort: true })
    expect(documentConfig?.fields.find((field) => field.key === 'readableText')).toMatchObject({ storage: 'fts-only' })
    expect(documentConfig?.fields.find((field) => field.key === 'readableExtractor')).toMatchObject({ storage: 'excluded' })
    expect(documentConfig?.fields.find((field) => field.key === 'readableExtractedAt')).toMatchObject({ storage: 'excluded' })
    expect(documentConfig?.fields.find((field) => field.key === 'readableHtmlPath')).toMatchObject({ storage: 'excluded' })
    expect(documentConfig?.fields.find((field) => field.key === 'readableMarkdownPath')).toMatchObject({ storage: 'excluded' })
    expect(documentConfig?.fields.some((field) => 'sqliteType' in field)).toBe(false)

    expect(schema.tableName).toBe('source')
    expect(schema.columns.map((column) => column.name)).toEqual([
      'id',
      'path',
      'name',
      'mediaType',
      'uri',
      'projectId',
      'canonicalUri',
      'contentHash',
      'originalFileName',
      'mimeType',
      'byteSize',
      'taskId',
      'chatId',
      'screenshotHash',
      'screenshotPath',
      'screenshotThumbPath',
      'assetPath',
      'pageCount',
      'pinned',
      'archived',
      'createdAt',
      'updatedAt',
    ])
    expect(schema.columns.some((column) => column.name === 'readableText')).toBe(false)
    expect(schema.columns.some((column) => column.name === 'readableExtractor')).toBe(false)
    expect(schema.columns.some((column) => column.name === 'readableExtractedAt')).toBe(false)
    expect(schema.joins.map((join) => [join.tableName, join.ownerColumn, join.targetColumn])).toEqual([['source_people', 'sourceId', 'personId']])
    expect(schema.fts).toEqual({ tableName: 'source_fts', columns: ['name', 'uri', 'canonicalUri', 'originalFileName', 'readableText'] })
    expect(schema.indexes.map((index) => [index.name, index.tableName, index.columns])).toEqual(expect.arrayContaining([
      ['idx_source_projectId', 'source', ['projectId']],
      ['idx_source_mediaType', 'source', ['mediaType']],
    ]))
    expect(readModelListColumnNames('source')).toEqual(['id', 'path', 'name', 'mediaType', 'uri', 'projectId', 'canonicalUri', 'originalFileName', 'taskId', 'chatId', 'pageCount', 'pinned', 'archived', 'createdAt', 'updatedAt'])
    expect(readModelFtsColumnNames('source')).toEqual(['name', 'uri', 'canonicalUri', 'originalFileName', 'readableText'])
    expect([...readModelSortableColumnNames('source')].sort()).toEqual(['createdAt', 'name', 'originalFileName', 'updatedAt'])
  })


  it('emits stable runtime-derived DDL strings for task', () => {
    const schema = deriveKindSchema('task')

    expect(createTableSql(schema)).toMatchInlineSnapshot(`"CREATE TABLE IF NOT EXISTS "task" ("index_rowid" INTEGER PRIMARY KEY, "vault_id" TEXT NOT NULL, "id" TEXT NOT NULL, "path" TEXT NOT NULL, "name" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'new', "sequence" INTEGER DEFAULT 0, "dueDate" TEXT, "urgent" INTEGER NOT NULL DEFAULT 0, "projectId" TEXT, "parentTaskId" TEXT, "transcriptId" TEXT, "sourceId" TEXT, "sourceChatId" TEXT, "sourceChatMessageId" TEXT, "sourcePaperId" TEXT, "sourcePaperRowId" TEXT, "completedAt" TEXT, "recurrence" TEXT DEFAULT '', "recurrenceSourceId" TEXT, "recurrenceSuccessorDate" TEXT, "pinned" INTEGER NOT NULL DEFAULT 0, "archived" INTEGER NOT NULL DEFAULT 0, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "title_fold" TEXT NOT NULL DEFAULT '', "embedding_hash" TEXT NOT NULL DEFAULT '', UNIQUE ("vault_id", "id"));"`)
    expect(createJoinTableSql(at(schema.joins, 0))).toMatchInlineSnapshot(`"CREATE TABLE IF NOT EXISTS "task_assignees" ("vault_id" TEXT NOT NULL, "taskId" TEXT NOT NULL, "personId" TEXT NOT NULL, PRIMARY KEY ("vault_id", "taskId", "personId"));"`)
    expect(createFtsTableSql(schema.fts!)).toMatchInlineSnapshot(`"CREATE VIRTUAL TABLE IF NOT EXISTS "task_fts" USING fts5("vault_id" UNINDEXED, "id" UNINDEXED, "name", content='task', content_rowid='index_rowid', tokenize='trigram remove_diacritics 1');"`)
    expect(createIndexSql(schema.indexes.find((index) => index.name === 'idx_task_projectId_sequence')!)).toMatchInlineSnapshot(`"CREATE INDEX IF NOT EXISTS "idx_task_projectId_sequence" ON "task" ("vault_id", "projectId", "sequence");"`)
  })

  it('includes only runtime-derived schema SQL and no generated source artifacts', () => {
    const sql = deriveReadModelSchemaSql()

    expect(sql.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "task"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "task_assignees"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE VIRTUAL TABLE IF NOT EXISTS "task_fts"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "note"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "note_people"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE VIRTUAL TABLE IF NOT EXISTS "note_fts"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "project"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "project_members"'))).toBe(true)
    expect(sql.some((statement) => statement.includes('CREATE VIRTUAL TABLE IF NOT EXISTS "project_fts"'))).toBe(true)
    expect(sql.every((statement) => !statement.includes('Generated by'))).toBe(true)
  })

  it('derives schema version from runtime schema output', () => {
    const currentSql = deriveReadModelSchemaSql()
    const nextSql = [...currentSql, 'CREATE INDEX IF NOT EXISTS "idx_extra" ON "task" ("name");']
    const currentVersion = deriveReadModelSchemaVersion(currentSql)
    const nextVersion = deriveReadModelSchemaVersion(nextSql)

    expect(currentVersion).not.toBe(0)
    expect(nextVersion).not.toBe(currentVersion)
  })

  it("the schema version doesn't change", () => {
    expect(deriveReadModelSchemaVersion(deriveReadModelSchemaSql())).toBe(2219377584)
  })

  it('hashes a caller-supplied schema the same way FNV-1a hashes its lines', () => {
    expect(deriveReadModelSchemaVersion(['foo', 'bar'])).toBe(1723719736)
  })

  it("person's and team's side tables are created", () => {
    const sql = deriveReadModelSchemaSql().join('\n')
    for (const table of ['person_emails', 'person_merged_ids', 'person_name_keys', 'person_fuzzy_tokens', 'team_members']) expect(sql).toContain(`"${table}"`)
    expect(sql).toContain('team_member_closure')
  })
})
