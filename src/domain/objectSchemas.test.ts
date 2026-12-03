import { describe, expect, it } from 'vitest'
import {
  createdAtChangeError,
  objectBaseFieldKeys,
  deriveFieldLabel,
  editableFields,
  normalizeObjectFromSchema,
  normalizeWorkspaceObject,
  objectSchemas,
  validateFieldWithSchema,
  identityChangeError,
  requiredFieldsHaveValues,
  validateObjectFields,
  vaultPathForObject,
  yamlFormatForKind,
  dropEditedInvalidFields,
} from './objectSchemas'
import type { SourceRecord, PaperRecord, ProjectRecord, TaskRecord, TranscriptRecord } from './types'
import { createProjectId, createShortId, idStartsWithPrefix, isPoutineId, isShortId } from './ids'

const taskId = 'task_k4r8zp2w'
const personId = 'person_alex_example'
const projectId = 'project_abcd1234'

describe('object schemas', () => {
  it('defines independent schemas for people, projects, tasks, notes, transcripts, pages, and sources', () => {
    expect(Object.keys(objectSchemas)).toEqual(expect.arrayContaining(['person', 'project', 'task', 'note', 'transcript', 'paper', 'source', 'routine', 'report', 'card']))
    expect(objectSchemas.person.vaultDirectory).toBe('person')
    expect(objectSchemas.project.tableName).toBe('projects')
    expect(objectSchemas.task.format).toBe('poutine.task.v1')
    expect(objectSchemas.task.fileExtension).toBe('toml')
    expect(objectSchemas.note.displayField).toBe('body')
    expect(objectSchemas.note.fileExtension).toBe('md')
    expect(objectSchemas.transcript.tableName).toBe('transcripts')
    expect(objectSchemas.paper.tableName).toBe('papers')
    expect(objectSchemas.source.tableName).toBe('sources')
  })

  it('accepts openaiCompatible as a routine model provider and rejects the retired id', () => {
    const field = objectSchemas.routine.fields.find((entry) => entry.key === 'modelProvider')
    expect(field).toBeDefined()
    expect(validateFieldWithSchema(field!, 'openaiCompatible')).toBe('')
    expect(validateFieldWithSchema(field!, 'litellm')).toMatch(/must be one of/)
  })

  it('a boolean field is valid only as true or false', () => {
    const field = objectSchemas.person.fields.find((entry) => entry.key === 'favorite')!
    expect(validateFieldWithSchema(field, true)).toBe('')
    expect(validateFieldWithSchema(field, false)).toBe('')
    expect(validateFieldWithSchema(field, 'yes')).toMatch(/must be true or false/)
    expect(validateFieldWithSchema(field, 1)).toMatch(/must be true or false/)
  })

  it('an edit keeps the id and the kind the id names', () => {
    expect(identityChangeError({ id: 'person_a' }, 'person', { id: 'person_a' })).toBeNull()
    expect(identityChangeError({ id: 'person_a' }, 'person', { id: 'person_b' })).toMatch(/must not change the id/)
    expect(identityChangeError({ id: 'task_a' }, 'person', { id: 'task_a' })).toMatch(/is not a person id/)
  })

  it('uses stable format ids and object file paths', () => {
    expect(yamlFormatForKind('person')).toBe('poutine.person.v1')
    expect(yamlFormatForKind('project')).toBe('poutine.project.v1')
    expect(yamlFormatForKind('task')).toBe('poutine.task.v1')
    expect(yamlFormatForKind('note')).toBe('poutine.note.v1')
    expect(yamlFormatForKind('transcript')).toBe('poutine.transcript.v1')
    expect(yamlFormatForKind('paper')).toBe('poutine.paper.v1')
    expect(yamlFormatForKind('source')).toBe('poutine.source.v1')
    expect(vaultPathForObject('person', personId)).toBe(`person/${personId}.toml`)
    expect(vaultPathForObject('project', projectId)).toBe(`project/${projectId}.toml`)
    expect(vaultPathForObject('task', taskId)).toBe(`task/${taskId}.toml`)
    expect(vaultPathForObject('note', 'note_00000001')).toBe('note/note_00000001.md')
    expect(vaultPathForObject('transcript', 'transcript_260510_1200')).toBe('transcript/transcript_260510_1200.toml')
    expect(vaultPathForObject('paper', 'paper_00000001')).toBe('paper/paper_00000001.toml')
    expect(vaultPathForObject('source', 'source_example_com_12345678')).toBe('source/source_example_com_12345678.toml')
    expect(objectSchemas.task.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'projectId', type: 'id', idPrefix: 'project', references: 'project' }),
      expect.objectContaining({ key: 'parentTaskId', type: 'id', idPrefix: 'task', references: 'task' }),
      expect.objectContaining({ key: 'assignees', type: 'id[]', idPrefix: 'person', references: 'person' }),
    ]))
    expect(objectSchemas.person.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'favorite', type: 'boolean', default: false }),
    ]))
    expect(objectSchemas.project.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'favorite', type: 'boolean', default: false }),
      expect.objectContaining({ key: 'ownerId', type: 'id', idPrefix: 'person', references: 'person' }),
      expect.objectContaining({ key: 'members', type: 'id[]', idPrefix: 'person', references: 'person' }),
    ]))
    expect(objectSchemas.transcript.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'projectId', type: 'id', idPrefix: 'project', references: 'project' }),
      expect.objectContaining({ key: 'taskId', type: 'id', idPrefix: 'task', references: 'task' }),
      expect.objectContaining({ key: 'participants', type: 'id[]', idPrefix: 'person', references: 'person' }),
    ]))
    expect(objectSchemas.note.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'transcriptId', type: 'id', idPrefix: 'transcript', references: 'transcript' }),
    ]))
    expect(objectSchemas.paper.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'projectId', type: 'id', idPrefix: 'project', references: 'project' }),
      expect.objectContaining({ key: 'taskId', type: 'id', idPrefix: 'task', references: 'task' }),
      expect.objectContaining({ key: 'participants', type: 'id[]', idPrefix: 'person', references: 'person' }),
      expect.objectContaining({ key: 'rows', type: 'paperRow[]' }),
    ]))
    expect(objectSchemas.source.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'projectId', type: 'id', idPrefix: 'project', references: 'project' }),
    ]))
  })

  it('derives field labels mechanically unless an explicit product label is needed', () => {
    expect(deriveFieldLabel('firstName')).toBe('First name')
    expect(deriveFieldLabel('sourceChatMessageId')).toBe('Source chat message id')
    expect(deriveFieldLabel('dueDate')).toBe('Due date')

    expect(objectSchemas.person.fields.find((field) => field.key === 'firstName')?.label).toBe('First name')
    expect(objectSchemas.task.fields.find((field) => field.key === 'dueDate')?.label).toBe('Due date')
    expect(objectSchemas.project.fields.find((field) => field.key === 'members')?.label).toBe('Members')

    expect(objectSchemas.person.fields.find((field) => field.key === 'id')?.label).toBe('ID')
    expect(objectSchemas.project.fields.find((field) => field.key === 'ownerId')?.label).toBe('Owner')
    expect(objectSchemas.source.fields.find((field) => field.key === 'uri')?.label).toBe('URI')
  })

  it('defines the page name field the same way the transcript name field is defined', () => {
    const transcriptName = objectSchemas.transcript.fields.find((field) => field.key === 'name')
    const paperName = objectSchemas.paper.fields.find((field) => field.key === 'name')
    // Mirror Transcript exactly: same key, label, type, default, and text control.
    expect(transcriptName).toEqual(expect.objectContaining({
      key: 'name',
      label: 'Name',
      type: 'string',
      default: '',
      ui: expect.objectContaining({ control: 'text' }),
    }))
    expect(paperName).toEqual(expect.objectContaining({
      key: 'name',
      label: 'Name',
      type: 'string',
      default: '',
      ui: expect.objectContaining({ control: 'text' }),
    }))
    // Schema-driven placeholder fallback: no hardcoded ui.placeholder, so the field
    // label ('Name') is the placeholder source for both kinds.
    expect(paperName?.ui.placeholder).toBe(transcriptName?.ui.placeholder)
  })

  it('normalizes task values from the schema defaults', () => {
    const task = normalizeObjectFromSchema<TaskRecord>(objectSchemas.task, {
      id: taskId,
      name: 'Review schema layer',
      status: 'open',
      assignees: [personId],
      projectId,
      dueDate: '2026-05-20',
      urgent: false,
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(task.status).toBe('open')
    expect(task.urgent).toBe(false)
    expect(task.projectId).toBe(projectId)
  })

  it('normalizes object-reference arrays as unique ID sets', () => {
    const task = normalizeObjectFromSchema<TaskRecord>(objectSchemas.task, {
      id: taskId,
      name: 'Review schema layer',
      assignees: [personId, '  ', personId, 'person_grace_hopper'],
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(task.assignees).toEqual([personId, 'person_grace_hopper'])
  })

  it.each([
    ['a padded id', ' person_grace_hopper '],
    ['an upper-case id', 'person_Grace_hopper'],
  ])('refuses %s in an id list, never trims or folds it (D9, VF11)', (_name, id) => {
    expect(() => normalizeObjectFromSchema<TaskRecord>(objectSchemas.task, {
      id: taskId, name: 'Review schema layer', assignees: [personId, id],
      createdAt: '2026-05-09T12:00:00.000Z', updatedAt: '2026-05-09T12:00:00.000Z',
    })).toThrow(`Invalid ID for assignees: ${id}`)
  })

  it.each([
    ['a padded id', ' person_grace_hopper '],
    ['an upper-case id', 'person_Grace_hopper'],
  ])('refuses %s as a transcript suggestion assignee, never trims or folds it (D9, VF11)', (_name, id) => {
    expect(() => normalizeObjectFromSchema<TranscriptRecord>(objectSchemas.transcript, {
      id: 'transcript_260520_1545', name: 'Design review',
      taskSuggestions: [{ title: 'Follow up', assignees: [personId, id], urgent: false }],
      createdAt: '2026-05-09T12:00:00.000Z', updatedAt: '2026-05-09T12:00:00.000Z',
    })).toThrow(`contains invalid assignee ID: ${id}.`)
  })

  it.each([
    ['a key this version does not know', { extra: 1 }, 'contains a key this version does not know: extra.'],
    ['assignees that are not a list', { assignees: 'person_x' }, 'contains assignees that are not a list.'],
    ['an urgent value that is not true or false', { urgent: 'yes' }, 'contains an urgent value that is not true or false.'],
    ['an unknown status', { status: 'snoozed' }, 'contains an unknown status: snoozed.'],
  ])('refuses a transcript suggestion with %s, never trims it (VF2)', (_name, extra, message) => {
    expect(() => normalizeObjectFromSchema<TranscriptRecord>(objectSchemas.transcript, {
      id: 'transcript_260520_1545', name: 'Design review',
      taskSuggestions: [{ title: 'Follow up', ...extra }],
      createdAt: '2026-05-09T12:00:00.000Z', updatedAt: '2026-05-09T12:00:00.000Z',
    })).toThrow(message)
  })

  it('normalizes project member values from the schema defaults', () => {
    const project = normalizeObjectFromSchema<ProjectRecord>(objectSchemas.project, {
      id: projectId,
      name: 'Client Portal',
      description: 'Customer portal work.',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(project.members).toEqual([])
    expect(normalizeObjectFromSchema<ProjectRecord>(objectSchemas.project, {
      ...project,
      members: [personId],
    }).members).toEqual([personId])
  })

  it('normalizes document project values from projectId', () => {
    const document = normalizeObjectFromSchema<SourceRecord>(objectSchemas.source, {
      id: 'source_example_com_12345678',
      name: 'Example',
      mediaType: 'web',
      uri: 'https://example.test',
      projectId,
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(document.projectId).toBe(projectId)
    expect('parentProjectId' in document).toBe(false)
  })

  it('treats defaults as values for required fields', () => {
    const task = normalizeObjectFromSchema<TaskRecord>(objectSchemas.task, {
      id: taskId,
      name: 'Default status and urgent',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(task.status).toBe('new')
    expect(task.urgent).toBe(false)

    expect(requiredFieldsHaveValues(objectSchemas.task, {
      id: taskId,
      name: 'Required defaults are present through the schema',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).toBe(true)

    expect(requiredFieldsHaveValues(objectSchemas.task, {
      id: taskId,
      status: 'open',
      urgent: false,
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).toBe(false)
  })

  it('normalizes transcript values from the schema defaults', () => {
    const transcript = normalizeObjectFromSchema<TranscriptRecord>(objectSchemas.transcript, {
      id: 'transcript_260520_1545',
      name: 'Design review',
      date: '2026-05-20',
      projectId,
      taskId,
      participants: [personId],
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(transcript.name).toBe('Design review')
    expect(transcript.projectId).toBe(projectId)
    expect(transcript.taskId).toBe(taskId)
    expect(transcript.participants).toEqual([personId])
    expect(transcript.transcript).toBe('')
    expect(transcript.taskSuggestions).toEqual([])
  })

  it('allows transcripts and pages without dates', () => {
    const transcript = normalizeObjectFromSchema<TranscriptRecord>(objectSchemas.transcript, {
      id: 'transcript_260520_1545',
      name: 'Undated transcript',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })
    const page = normalizeObjectFromSchema<PaperRecord>(objectSchemas.paper, {
      id: 'paper_00000001',
      name: 'Undated page',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(transcript.date).toBeUndefined()
    expect(transcript.transcript).toBe('')
    expect(transcript.taskSuggestions).toEqual([])
    expect(page.date).toBeUndefined()
    expect(page.participants).toEqual([])
    expect(page.rows).toEqual([])
    expect(validateObjectFields(objectSchemas.transcript, {
      id: 'transcript_260520_1545',
      name: 'Undated transcript',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).not.toHaveProperty('date')
    expect(validateObjectFields(objectSchemas.paper, {
      id: 'paper_00000001',
      name: 'Undated page',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).not.toHaveProperty('date')
  })

  it('still rejects invalid transcript and page dates when provided', () => {
    expect(validateObjectFields(objectSchemas.transcript, {
      id: 'transcript_260520_1545',
      date: 'Sunday',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).toMatchObject({ date: 'Date must be a date in YYYY-MM-DD format.' })
    expect(validateObjectFields(objectSchemas.paper, {
      id: 'paper_00000001',
      date: 'Sunday',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).toMatchObject({ date: 'Date must be a date in YYYY-MM-DD format.' })
  })

  it('normalizes digital page rows from the schema defaults', () => {
    const page = normalizeObjectFromSchema<PaperRecord>(objectSchemas.paper, {
      id: 'paper_00000001',
      date: '2026-05-25',
      name: 'Planning paper',
      projectId,
      taskId,
      participants: [personId],
      rows: [
        { rowId: 'row_1', type: 'task', objectId: taskId, height: 88, title: 'Call Alex', assigneeId: personId, urgent: true, dueDate: '2026-05-26' },
        { rowId: 'row_2', type: 'note', objectId: 'note_00000001', height: 140, body: 'Remember the pencil notes.' },
      ],
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })

    expect(page.participants).toEqual([personId])
    expect(page.rows).toEqual([
      { rowId: 'row_1', type: 'task', objectId: taskId, height: 88, title: 'Call Alex', assigneeId: personId, urgent: true, dueDate: '2026-05-26', body: undefined },
      { rowId: 'row_2', type: 'note', objectId: 'note_00000001', height: 140, title: undefined, assigneeId: undefined, urgent: false, dueDate: undefined, body: 'Remember the pencil notes.' },
    ])
  })

  it('rejects invalid enum and reference values', () => {
    expect(() => normalizeObjectFromSchema(objectSchemas.task, {
      id: taskId,
      name: 'Bad task',
      status: 'waiting',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).toThrow(/Invalid enum/)

    expect(() => normalizeObjectFromSchema(objectSchemas.note, {
      id: 'note_y8m2xq1p',
      taskId: 'not-an-id',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).toThrow(/Invalid ID/)
  })

  it('generates English validation messages from schema validators', () => {
    expect(validateObjectFields(objectSchemas.task, {
      id: taskId,
      name: '',
      status: 'waiting',
      dueDate: 'tomorrow',
      urgent: false,
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    })).toMatchObject({
      name: 'Name must not be empty.',
      status: 'Status must be one of New, Open, Done, or Skipped.',
      dueDate: 'Due date must be a date in YYYY-MM-DD format.',
    })
  })

  it('refuses a due date that is not a real day and a recurrence rule it cannot read, never a guess (FR24)', () => {
    const base = { id: taskId, name: 'Pay rent', status: 'open', urgent: false, createdAt: '2026-05-09T12:00:00.000Z', updatedAt: '2026-05-09T12:00:00.000Z' }
    const errors = validateObjectFields(objectSchemas.task, { ...base, dueDate: '2026-02-30', recurrence: 'weekly:monkey' })
    expect(errors.dueDate).toBe('Due date must be a real date in YYYY-MM-DD format.')
    expect(errors.recurrence).toContain('Recurrence is invalid: "weekly:monkey"')
    expect(validateObjectFields(objectSchemas.task, { ...base, dueDate: '2028-02-29', recurrence: 'weekly:mon,thu' })).toEqual({})
    expect(() => normalizeWorkspaceObject('task', { ...base, dueDate: '2026-02-30' })).toThrow('Invalid date for dueDate: 2026-02-30')
  })

  it('exposes UI editor fields without storage-only columns', () => {
    expect(editableFields(objectSchemas.task).map((field) => field.key)).toEqual([
      'name',
      'status',
      'sourceChatId',
      'assignees',
      'assigneeTeams',
      'dueDate',
      'urgent',
      'projectId',
      'tags',
      'parentTaskId',
      'transcriptId',
      'completedAt',
      'recurrence',
    ])
    expect(editableFields(objectSchemas.task).find((field) => field.key === 'completedAt')).toEqual(expect.objectContaining({
      type: 'date',
      ui: expect.objectContaining({ control: 'date' }),
    }))
    expect(editableFields(objectSchemas.note).map((field) => field.key)).toEqual([
      'body',
      'sourceChatId', // "From chat" came first in the hand panel's details (order 29, before Belongs to task)
      'taskId',
      'transcriptId',
      'people',
      'projectId',
      'tags',
    ])
    expect(editableFields(objectSchemas.paper).map((field) => field.key)).toEqual([
      'name',
      'date',
      'projectId',
      'taskId',
      'participants',
      'layout',
    ])
    expect(editableFields(objectSchemas.source).map((field) => field.key)).toContain('projectId')
  })

  it('tracks single-line and multiline string metadata', () => {
    const stringFields = Object.values(objectSchemas)
      .flatMap((schema) => schema.fields.map((field) => `${schema.kind}.${field.key}:${field.ui.lineMode ?? 'none'}`))
      .filter((entry) => !entry.endsWith(':none'))

    expect(stringFields.filter((entry) => entry.endsWith(':multiline'))).toEqual(expect.arrayContaining([
      'project.description:multiline',
      'task.sourceQuoteText:multiline',
      'note.body:multiline',
      'note.sourceQuoteText:multiline',
      'transcript.transcript:multiline',
      'source.readableText:multiline',
      'routine.prompt:multiline',
      'study.notebook:multiline',
      'team.description:multiline',
      'report.body:multiline',
      'card.front:multiline',
      'card.back:multiline',
    ]))
    expect(objectSchemas.project.fields.find((field) => field.key === 'description')).toEqual(expect.objectContaining({
      type: 'text',
      ui: expect.objectContaining({ control: 'textarea', lineMode: 'multiline' }),
    }))
    expect(objectSchemas.transcript.fields.find((field) => field.key === 'taskSuggestions')).toEqual(expect.objectContaining({
      type: 'taskSuggestion[]',
      ui: expect.objectContaining({ control: 'textarea' }),
    }))
    expect(objectSchemas.note.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'body', ui: expect.objectContaining({ lineMode: 'multiline' }) }),
    ]))
  })

  it('creates short prefixed object ids', () => {
    const id = createShortId('task')

    expect(id).toMatch(/^task_[a-z0-9]{8}$/)
    expect(isShortId(id, 'task')).toBe(true)
    expect(isShortId(id, 'msg')).toBe(false)
    expect(idStartsWithPrefix(id, 'task')).toBe(true)
    expect(idStartsWithPrefix('chat_room', 'chat')).toBe(true)
    expect(idStartsWithPrefix('sqlite_master', 'sqlite')).toBe(true)
    expect(idStartsWithPrefix('query', 'query')).toBe(false)
    expect(idStartsWithPrefix('day:2026-01-01', 'day')).toBe(false)
  })

  it('uses random project IDs', () => {
    expect(createProjectId()).toMatch(/^project_[a-z0-9]{8}$/)
    expect(isPoutineId('project_client_portal', 'project')).toBe(true)
    expect(isPoutineId('project_abc123__', 'project')).toBe(false)
    expect(isPoutineId('project_abcd1234', 'project')).toBe(true)
    expect(isPoutineId('project_inbox', 'project')).toBe(true)
    expect(isPoutineId('project_this_identifier_is_longer_than_thirty_chars', 'project')).toBe(true)
    expect(isPoutineId('project_client-portal', 'project')).toBe(false)
    expect(isPoutineId('person_alex_42_example', 'person')).toBe(true)
    expect(isPoutineId('person_abc123__', 'person')).toBe(false)
    expect(isPoutineId('person_abcd1234', 'person')).toBe(true)
    expect(isPoutineId('paper_abcd1234', 'paper')).toBe(true)
    expect(isPoutineId('person_this_identifier_is_longer_than_thirty_chars', 'person')).toBe(true)
    expect(isPoutineId('person_alex-42-example', 'person')).toBe(false)
    expect(isPoutineId('project_Client Portal', 'project')).toBe(false)
    expect(isPoutineId('person_Alex Example', 'person')).toBe(false)
    expect(isPoutineId('task_abc123__', 'task')).toBe(false)
  })
})

describe('objectBaseFieldKeys', () => {
  it('is the five machine-written base fields every object carries', () => {
    expect([...objectBaseFieldKeys].sort()).toEqual(['archived', 'createdAt', 'id', 'pinned', 'updatedAt'])
  })

  it('refuses an edit that changes createdAt and keeps the same instant', () => {
    expect(createdAtChangeError(null, { id: 'note_a', createdAt: '2026-05-09T00:00:00.000Z' })).toBeNull()
    expect(createdAtChangeError({ id: 'note_a' }, { id: 'note_a', createdAt: '2026-05-09T00:00:00.000Z' })).toBeNull()
    expect(createdAtChangeError(
      { id: 'note_a', createdAt: '2026-05-09T00:00:00.000Z' },
      { id: 'note_a', createdAt: '2026-05-09T00:00:00.000Z' },
    )).toBeNull()
    expect(createdAtChangeError(
      { id: 'note_a', createdAt: '2026-05-09T00:00:00.000Z' },
      { id: 'note_a', createdAt: '2026-05-09T00:00:00Z' },
    )).toBeNull()
    expect(createdAtChangeError(
      { id: 'note_a', createdAt: '2026-05-09T00:00:00.000Z' },
      { id: 'note_a', createdAt: '2020-01-01T00:00:00.000Z' },
    )).toBe('Refusing to save note_a: editing must not change createdAt (2026-05-09T00:00:00.000Z → 2020-01-01T00:00:00.000Z).')
    expect(createdAtChangeError(
      { id: 'note_a', createdAt: '2026-05-09T00:00:00.000Z' },
      { id: 'note_a' },
    )).toMatch(/→ none/)
  })
})

describe('dropEditedInvalidFields', () => {
  const record = { invalidFields: { a: { message: 'a' }, b: { message: 'b' } } }
  it('drops only the named marks and the whole list when none is left', () => {
    expect(dropEditedInvalidFields(record, ['a']).invalidFields).toEqual({ b: { message: 'b' } })
    expect('invalidFields' in dropEditedInvalidFields(record, ['a', 'b'])).toBe(false)
    expect(dropEditedInvalidFields(record, ['c'])).toBe(record)
  })
})
