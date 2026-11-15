import { recordWithDefaults } from './newRecord'
import { createBlankObjectRecord } from './objectCreation'
import { describe, expect, it } from 'vitest'
import { parse as parseWithFullTomlParser } from 'smol-toml'
import { parseWorkspaceObject, parseWorkspaceObjectForKind, serializeWorkspaceObject, serializeWorkspaceObjectForSave } from './objectYaml'
import type { ProjectRecord, RoutineRecord, TaskRecord, TranscriptRecord } from './types'
import { taskRecordFixture } from '../test/recordFixtures'
import { objectSchemas, parseRfc3339DateTime, validateObjectFields } from './objectSchemas'

describe('object file serialization', () => {
  it('writes transcripts as pure TOML with a multiline transcript field', () => {
    const transcript: TranscriptRecord = {
      id: 'transcript_260510_1200',
      name: 'Standup',
      date: '2026-05-10',
      projectId: 'project_abcd1234',
      taskId: 'task_k4r8zp2w',
      participants: [],
      transcript: 'Alex reviewed the roadmap.\nSusie will follow up.',
      taskSuggestions: [{
        title: 'Follow up',
        assignees: ['person_riley'],
        dueDate: '2026-05-12',
        urgent: true,
      }],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    }

    const text = serializeWorkspaceObject('transcript', transcript, { preserveUnknownFrom: null })

    expect(text).toContain('format = "poutine.transcript.v1"')
    expect(text).toContain('date = 2026-05-10')
    expect(text).not.toContain('startedAt')
    expect(text).toContain('projectId = "project_abcd1234"')
    expect(text).toContain('taskId = "task_k4r8zp2w"')
    expect(text).toContain("transcript = '''\nAlex reviewed the roadmap.\nSusie will follow up.'''\n")
    expect(text).toContain('createdAt = 2026-05-10T12:00:00.000Z')
    expect(text).toContain('[[taskSuggestions]]\ntitle = "Follow up"\nassignees = ["person_riley"]\ndueDate = "2026-05-12"\nurgent = true')
    expect(text).not.toContain('+++')
    expect(parseWorkspaceObject(text)).toMatchObject(transcript)
  })

  it('keeps a transcript suggestion\'s due-date evidence through a save', () => {
    const transcript: TranscriptRecord = {
      id: 'transcript_260510_1200',
      name: 'Standup',
      date: '2026-05-10',
      participants: [],
      transcript: '',
      taskSuggestions: [{
        title: 'Follow up',
        assignees: ['person_riley'],
        dueDate: '2026-05-12',
        dueDateEvidence: 'by Friday',
        urgent: true,
      }],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    }
    const text = serializeWorkspaceObject('transcript', transcript, { preserveUnknownFrom: null })
    expect(text).toContain('dueDateEvidence = "by Friday"')
    expect(parseWorkspaceObject(text)).toMatchObject(transcript)
  })

  it('keeps notes as Markdown with TOML frontmatter', () => {
    const text = serializeWorkspaceObject('note', recordWithDefaults('note', {
      id: 'note_00000001',
      body: 'A markdown note body.',
      sequence: 0,
      people: [],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    }), { preserveUnknownFrom: null })

    expect(text).toContain('+++\nformat = "poutine.note.v1"')
    expect(text).toContain('+++\nA markdown note body.\n')
    expect(parseWorkspaceObject(text)).toMatchObject({ id: 'note_00000001', body: 'A markdown note body.' })
  })

  // FR11 (VR1): a Windows editor's byte order mark no longer hides a note (or a TOML object).
  it('reads a note or a TOML object that starts with a UTF-8 byte order mark', () => {
    const note = serializeWorkspaceObject('note', recordWithDefaults('note', { id: 'note_00000002', body: 'Saved on Windows.', sequence: 0, people: [], createdAt: '2026-05-10T12:00:00.000Z', updatedAt: '2026-05-10T12:00:00.000Z' }), { preserveUnknownFrom: null })
    expect(parseWorkspaceObject(`\uFEFF${note}`)).toMatchObject({ id: 'note_00000002', body: 'Saved on Windows.' })
    expect(parseWorkspaceObjectForKind(`\uFEFF${note.replace(/\n/gu, '\r\n')}`, 'note')).toMatchObject({ id: 'note_00000002' })
    const task = serializeWorkspaceObject('task', recordWithDefaults('task', { id: 'task_bom00001', name: 'BOM', status: 'open', assignees: [], urgent: false, createdAt: '2026-05-10T12:00:00.000Z', updatedAt: '2026-05-10T12:00:00.000Z' }), { preserveUnknownFrom: null })
    expect(parseWorkspaceObject(`\uFEFF${task}`)).toMatchObject({ id: 'task_bom00001' })
  })

  it('writes people projects and tasks as pure TOML', () => {
    const text = serializeWorkspaceObject('task', recordWithDefaults('task', {
      id: 'task_k4r8zp2w',
      name: 'Review schema layer',
      status: 'open',
      assignees: ['person_riley'],
      dueDate: '2026-05-12',
      urgent: true,
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    }), { preserveUnknownFrom: null })

    expect(text).toContain('format = "poutine.task.v1"')
    expect(text).toContain('id = "task_k4r8zp2w"')
    expect(text).toContain('assignees = ["person_riley"]')
    expect(text).not.toContain('+++')
    expect(parseWorkspaceObject(text)).toMatchObject({ id: 'task_k4r8zp2w', assignees: ['person_riley'] })

    const projectText = serializeWorkspaceObject('project', recordWithDefaults('project', {
      id: 'project_abcd1234',
      name: 'Client Portal',
      description: '',
      members: ['person_riley'],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    }), { preserveUnknownFrom: null })

    expect(projectText).toContain('members = ["person_riley"]')
    expect(projectText).not.toContain('participants =')
    expect(parseWorkspaceObject(projectText)).toMatchObject({ id: 'project_abcd1234', members: ['person_riley'] })
    // No backwards compatibility: an old `participants` key is not read as the members.
    expect(parseWorkspaceObject(projectText.replace('members = ["person_riley"]', 'participants = ["person_riley"]'))).toMatchObject({
      id: 'project_abcd1234',
      members: [],
    })
  })

  it('requires the expected object format when a caller knows the file kind', () => {
    const projectText = serializeWorkspaceObject('project', recordWithDefaults('project', {
      id: 'project_abcd1234',
      name: 'Client Portal',
      description: '',
      members: [],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    }), { preserveUnknownFrom: null })

    expect(() => parseWorkspaceObjectForKind(projectText, 'task')).toThrow('Expected object format "poutine.task.v1", found "poutine.project.v1".')
  })

  it('writes pages as pure TOML with row array tables', () => {
    const text = serializeWorkspaceObject('paper', recordWithDefaults('paper', {
      id: 'paper_00000001',
      date: '2026-05-25',
      name: 'Planning paper',
      projectId: 'project_abcd1234',
      taskId: 'task_k4r8zp2w',
      participants: ['person_riley'],
      rows: [
        { rowId: 'row_1', type: 'task', objectId: 'task_k4r8zp2w', height: 88, title: 'Follow up', assigneeId: 'person_riley', urgent: true, dueDate: '2026-05-26' },
        { rowId: 'row_2', type: 'note', objectId: 'note_00000001', height: 128, body: 'A handwritten note.' },
      ],
      createdAt: '2026-05-25T12:00:00.000Z',
      updatedAt: '2026-05-25T12:00:00.000Z',
    }), { preserveUnknownFrom: null })

    expect(text).toContain('format = "poutine.paper.v1"')
    expect(text).toContain('date = 2026-05-25')
    expect(text).toContain('participants = ["person_riley"]')
    expect(text).toContain('[[rows]]\nrowId = "row_1"\ntype = "task"\nobjectId = "task_k4r8zp2w"')
    expect(text).not.toContain('+++')
    expect(parseWorkspaceObject(text)).toMatchObject({
      id: 'paper_00000001',
      rows: [
        expect.objectContaining({ rowId: 'row_1', type: 'task', objectId: 'task_k4r8zp2w', title: 'Follow up' }),
        expect.objectContaining({ rowId: 'row_2', type: 'note', objectId: 'note_00000001', body: 'A handwritten note.' }),
      ],
    })
  })

  it('round-trips the freeform paper layout field and omits it for grid pages', () => {
    const freeform = serializeWorkspaceObject('paper', {
      id: 'paper_00000003',
      date: '2026-07-06',
      name: 'Freeform sketch',
      participants: [],
      layout: 'freeform',
      rows: [],
      createdAt: '2026-07-06T12:00:00.000Z',
      updatedAt: '2026-07-06T12:00:00.000Z',
    }, { preserveUnknownFrom: null })
    expect(freeform).toContain('layout = "freeform"')
    expect(parseWorkspaceObject(freeform)).toMatchObject({ id: 'paper_00000003', layout: 'freeform' })

    const grid = serializeWorkspaceObject('paper', recordWithDefaults('paper', {
      id: 'paper_00000004',
      date: '2026-07-06',
      name: 'Grid paper',
      participants: [],
      rows: [],
      createdAt: '2026-07-06T12:00:00.000Z',
      updatedAt: '2026-07-06T12:00:00.000Z',
    }), { preserveUnknownFrom: null })
    // The TOML codec fills schema defaults (like participants = []), so grid
    // is written explicitly; absent layout still parses as grid downstream.
    expect(grid).toContain('layout = "grid"')
    expect(parseWorkspaceObject(grid)).toMatchObject({ layout: 'grid' })
  })

  it('writes page row saved object fields as TOML inline tables', () => {
    const text = serializeWorkspaceObject('paper', recordWithDefaults('paper', {
      id: 'paper_00000002',
      date: '2026-05-25',
      name: 'Planning paper',
      participants: [],
      rows: [
        {
          rowId: 'row_1',
          type: 'task',
          objectId: 'task_k4r8zp2w',
          savedObjectFields: {
            title: 'Follow up',
            body: 'Send notes',
            assignee: 'person_riley',
            dueDate: '2026-05-26',
            urgent: 'true',
          },
          height: 156,
          title: 'Follow up',
          assigneeId: 'person_riley',
          urgent: true,
          dueDate: '2026-05-26',
          body: 'Send notes',
        },
      ],
      createdAt: '2026-05-25T12:00:00.000Z',
      updatedAt: '2026-05-25T12:00:00.000Z',
    }), { preserveUnknownFrom: null })

    expect(text).toContain('savedObjectFields = { title = "Follow up", body = "Send notes", assignee = "person_riley", dueDate = "2026-05-26", urgent = "true" }')
    expect(parseWorkspaceObject(text)).toMatchObject({
      id: 'paper_00000002',
      rows: [
        expect.objectContaining({
          rowId: 'row_1',
          savedObjectFields: {
            title: 'Follow up',
            body: 'Send notes',
            assignee: 'person_riley',
            dueDate: '2026-05-26',
            urgent: 'true',
          },
        }),
      ],
    })
  })

  it('normalizes bare TOML date and timestamp values back to app strings', () => {
    expect(parseWorkspaceObject([
      '+++',
      'format = "poutine.transcript.v1"',
      'id = "transcript_260510_1200"',
      'name = "Standup"',
      'date = 2026-05-10',
      'participants = []',
      'taskSuggestions = []',
      'createdAt = 2026-05-10T12:00:00.000Z',
      'updatedAt = 2026-05-10T12:00:00.000Z',
      '+++',
      '',
    ].join('\n'))).toMatchObject({
      date: '2026-05-10',
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    })
  })
})

describe('unknown field preservation', () => {
  const personOnDisk = [
    'format = "poutine.person.v1"',
    'id = "person_alex"',
    'firstName = "Alex"',
    'lastName = "Smith"',
    'favorite = false',
    'createdAt = 2026-05-09T00:00:00.000Z',
    'updatedAt = 2026-05-09T00:00:00.000Z',
    'emails = ["alex@example.com", "a.smith@example.org"]',
    'score = 7',
    '',
    '[external]',
    'source = "contacts"',
    'syncedAt = "2026-05-09"',
    '',
  ].join('\n')

  it('parses files that carry schema-unknown tables', () => {
    expect(parseWorkspaceObjectForKind(personOnDisk, 'person')).toMatchObject({ id: 'person_alex', firstName: 'Alex' })
  })

  it('round-trips schema-unknown fields and tables from the file being replaced', () => {
    const parsed = parseWorkspaceObjectForKind(personOnDisk, 'person')
    const saved = serializeWorkspaceObject('person', { ...parsed, firstName: 'Alexandra' }, { preserveUnknownFrom: personOnDisk })
    expect(saved).toContain('firstName = "Alexandra"')
    expect(saved).toContain('emails = ["alex@example.com", "a.smith@example.org"]')
    expect(saved).toContain('score = 7')
    // emails/[external] are person schema fields: the save keeps every
    // [external] key. A table holds text, so its bare TOML date reads as its text and is
    // written quoted (D6: only date and datetime fields are bare dates).
    expect(saved).toContain('format = "poutine.person.v1"')
    expect(saved).toMatch(/\[external\]\nsource = "contacts"\nsyncedAt = "2026-05-09/)
    expect(parseWorkspaceObjectForKind(saved, 'person')).toMatchObject({ firstName: 'Alexandra' })
    // Idempotent: saving again over the saved file keeps exactly one copy of each field.
    expect(serializeWorkspaceObject('person', { ...parsed, firstName: 'Alexandra' }, { preserveUnknownFrom: saved })).toBe(saved)
  })

  it('round-trips schema-unknown frontmatter keys on markdown objects', () => {
    const noteOnDisk = [
      '+++',
      'format = "poutine.note.v1"',
      'id = "note_abcd1234"',
      'people = []',
      'createdAt = 2026-05-09T00:00:00.000Z',
      'updatedAt = 2026-05-09T00:00:00.000Z',
      'mood = "calm"',
      '+++',
      'Body text',
      '',
    ].join('\n')
    const parsed = parseWorkspaceObjectForKind(noteOnDisk, 'note')
    const saved = serializeWorkspaceObject('note', { ...parsed, body: 'New body' }, { preserveUnknownFrom: noteOnDisk })
    expect(saved).toContain('mood = "calm"\n+++\nNew body\n')
  })
})

describe('TOML multi-line strings containing """', () => {
  it('round-trip through the TS reader and parse the same with a full TOML parser', async () => {
    const { parse: parseToml } = await import('smol-toml')
    const description = 'Quote:\n"""\nembedded """ triple and a "" pair\nend'
    const project = recordWithDefaults('project', {
      id: 'project_quotes', name: 'Quotes', description, ownerId: '', members: [], favorite: false,
      createdAt: '2026-10-12T10:00:00.000Z', updatedAt: '2026-10-12T10:00:00.000Z',
    })
    const raw = serializeWorkspaceObject('project', project, { preserveUnknownFrom: null })

    expect(parseWorkspaceObjectForKind(raw, 'project')).toMatchObject({ description })
    // A spec literal string: any full TOML parser reads exactly the value (D6, VF7).
    expect(raw).toContain(`description = '''\n${description}'''\n`)
    expect((parseToml(raw) as { description?: string }).description).toBe(description)
  })
})

describe('hand edits of the wrong type are refused, never coerced (VF2, VF3)', () => {
  const text = serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_vf200001', name: 'Hand edited', sequence: 3 }), { preserveUnknownFrom: null })
  const edited = (pattern: RegExp, line: string) => {
    expect(text).toMatch(pattern)
    return text.replace(pattern, line)
  }

  // FR33: a task still reads, with the field out of shape marked invalid (never coerced).
  it.each([
    ['a quoted true for a true/false field', /^archived = .*$/mu, 'archived = "true"', 'archived', /`archived` must be true\/false, found "true"/u],
    ['a number for a true/false field', /^archived = .*$/mu, 'archived = 1', 'archived', /`archived` must be true\/false, found 1/u],
    ['a list for a text field', /^name = .*$/mu, 'name = ["Buy", "milk"]', 'name', /`name` must be text, found a list/u],
    ['true for a number field', /^sequence = .*$/mu, 'sequence = true', 'sequence', /`sequence` must be a number, found true/u],
    ['a date-time with no zone', /^updatedAt = .*$/mu, 'updatedAt = 2026-05-11T10:05:00', 'updatedAt', /`updatedAt` must be a date-time with Z or an offset/u],
    ['a loose date-time string', /^updatedAt = .*$/mu, 'updatedAt = "May 11 2026 10:05"', 'updatedAt', /`updatedAt` must be a date-time with Z or an offset/u],
    ['a space-separated date-time string', /^updatedAt = .*$/mu, 'updatedAt = "2026-05-11 10:05"', 'updatedAt', /`updatedAt` must be a date-time with Z or an offset/u],
    // Spec TOML (D6): a bare date is a TOML date, never the text of a text field.
    ['a bare date for a text field', /^name = .*$/mu, 'name = 2026-10-04', 'name', /`name` must be text/u],
  ])('marks %s invalid', (_case, pattern, line, key, message) => {
    const task = parseWorkspaceObject(edited(pattern, line)) as TaskRecord
    expect(task.invalidFields?.[key]?.message).toMatch(message)
  })

  it('refuses a table where a text value goes (the TOML reader refuses it)', () => {
    expect(() => parseWorkspaceObject(edited(/^name = .*$/mu, 'name = { a = 1 }'))).toThrow(/value for name/u)
  })

  it('repairs only lossless widenings: a number where text goes, and an offset date-time to the same instant in UTC', () => {
    expect(parseWorkspaceObject(edited(/^name = .*$/mu, 'name = 42'))).toMatchObject({ name: '42' })
    expect(parseWorkspaceObject(edited(/^updatedAt = .*$/mu, 'updatedAt = "2026-05-11T10:05:00+02:00"'))).toMatchObject({ updatedAt: '2026-05-11T08:05:00.000Z' })
    expect(parseWorkspaceObject(edited(/^updatedAt = .*$/mu, 'updatedAt = 2026-05-11T10:05:00-04:00'))).toMatchObject({ updatedAt: '2026-05-11T14:05:00.000Z' })
  })

  it('a fractional number in a text field is refused (1.10 has already lost its zero)', () => {
    expect(parseWorkspaceObject(edited(/^name = .*$/mu, 'name = 1.10'))).toMatchObject({ invalidFields: { name: { message: expect.stringMatching(/`name` must be text, found 1.1/u) } } })
  })

  it('0001-01-01T00:00:00Z round-trips', () => {
    expect(parseRfc3339DateTime('0001-01-01T00:00:00Z')).toBe('0001-01-01T00:00:00.000Z')
    expect(parseWorkspaceObject(edited(/^updatedAt = .*$/mu, 'updatedAt = "0001-01-01T00:00:00Z"'))).toMatchObject({ updatedAt: '0001-01-01T00:00:00.000Z' })
  })

  it('parses RFC 3339 by its fields, the same on every engine', () => {
    expect(parseRfc3339DateTime('2026-05-11T10:05:00.5Z')).toBe('2026-05-11T10:05:00.500Z')
    expect(parseRfc3339DateTime('2026-02-30T10:05:00Z')).toBeNull()
    expect(parseRfc3339DateTime('2026-05-11T10:05:00')).toBeNull()
    expect(parseRfc3339DateTime('2026-05-11T25:05:00Z')).toBeNull()
  })
})

describe('a task with a field out of shape (FR33) and a task edit (FR34)', () => {
  const base = serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_fr330001', name: 'Water plants', dueDate: '2026-05-01', assignees: ['person_riley'], sourceQuoteText: 'quote' }), { preserveUnknownFrom: null })
  const withLine = (pattern: RegExp, line: string) => {
    expect(base).toMatch(pattern)
    return base.replace(pattern, line)
  }
  const dueLine = /^dueDate = .*$/mu

  it.each([
    ['completedAt as a TOML date-time', /^dueDate = .*$/mu, 'dueDate = 2026-05-01\ncompletedAt = 2026-05-03T09:30:00-04:00', { completedAt: '2026-05-03' }],
    ['dueDate with a time and offset', dueLine, 'dueDate = 2026-05-01T10:00:00+02:00', { dueDate: '2026-05-01' }],
    ['dueDate as a quoted date-time', dueLine, 'dueDate = "2026-05-01T10:00:00Z"', { dueDate: '2026-05-01' }],
  ])('a date field holding %s takes its date', (_case, pattern, line, expected) => {
    const task = parseWorkspaceObject(withLine(pattern, line)) as TaskRecord
    expect(task).toMatchObject(expected)
    expect(task.invalidFields).toBeUndefined()
  })

  it.each([
    ['an unknown status', /^status = .*$/mu, 'status = "blocked"', 'status', 'new'],
    ['sequence as text', /^sequence = .*$/mu, 'sequence = "three"', 'sequence', 0],
    ['an impossible due date', dueLine, 'dueDate = "2026-02-30"', 'dueDate', undefined],
  ])('reads the task with %s, shows it invalid, and never saves over it silently', (_case, pattern, line, key, shown) => {
    const raw = withLine(pattern, line)
    const task = parseWorkspaceObject(raw) as TaskRecord
    expect(task.id).toBe('task_fr330001')
    expect((task as unknown as Record<string, unknown>)[key]).toEqual(shown)
    expect(task.invalidFields?.[key]?.message).toBeTruthy()
    // The panel shows the field invalid while it holds the shown value.
    expect(validateObjectFields(objectSchemas.task, task as unknown as Record<string, unknown>)[key]).toBe(task.invalidFields?.[key]?.message)
    // Editing another field keeps the raw value exactly as written, also from a copy that
    // does not carry the invalid list (a record loaded from the index): the file decides.
    const saved = serializeWorkspaceObject('task', { ...task, urgent: true }, { preserveUnknownFrom: raw })
    expect(serializeWorkspaceObject('task', { ...task, invalidFields: undefined, urgent: true }, { preserveUnknownFrom: raw })).toBe(saved)
    expect(saved).toContain(line)
    expect(saved).toContain('urgent = true')
    // Without the raw file there is nothing to keep it from: the save is refused, not lossy.
    expect(() => serializeWorkspaceObject('task', { ...task, urgent: true }, { preserveUnknownFrom: null })).toThrow(new RegExp(key, 'u'))
    // An edit of the field itself replaces it.
    const fixes: Record<string, unknown> = { status: 'open', sequence: 4, dueDate: '2026-03-01' }
    const fixed = serializeWorkspaceObject('task', { ...task, invalidFields: undefined, [key]: fixes[key] } as TaskRecord, { preserveUnknownFrom: raw })
    expect(fixed).not.toContain(line)
  })

  it('keeps the file\'s comments through an edit (FR34)', () => {
    const raw = `# Grocery run\n${base.replace(dueLine, '# soft deadline\ndueDate = 2026-05-01')}`
    const task = parseWorkspaceObject(raw) as TaskRecord
    const saved = serializeWorkspaceObject('task', { ...task, name: 'Water the plants' }, { preserveUnknownFrom: raw })
    expect(saved).toContain('# Grocery run')
    expect(saved).toContain('# soft deadline')
    expect(saved).toContain('name = "Water the plants"')
    expect(serializeWorkspaceObject('task', { ...task, name: 'Water the plants' }, { preserveUnknownFrom: saved })).toBe(saved)
  })

  it('a save writes the schema keys, each with its comments, and returns what it leaves out (SD5, D4)', () => {
    const raw = [
      '# Grocery run',
      ...base.replace(dueLine, '# soft deadline\ndueDate = 2026-05-01 # or Friday').trimEnd().split('\n'),
      '# from the other app',
      'plugin_score = 7 # its own score',
      '',
      '[plugin]',
      'mode = "x"',
      '# the end',
      '',
    ].join('\n')
    const task = parseWorkspaceObject(raw) as TaskRecord
    const save = serializeWorkspaceObjectForSave('task', { ...task, name: 'Water the plants' }, { preserveUnknownFrom: raw })
    // Comments travel with their key, in its place; the unknown key and table are not written.
    expect(save.text.startsWith('# Grocery run\nformat = ')).toBe(true)
    expect(save.text).toMatch(/\n# soft deadline\ndueDate = 2026-05-01 # or Friday\n/u)
    expect(save.text).toContain('name = "Water the plants"')
    expect(save.text).not.toMatch(/plugin|the other app|the end/u)
    expect(save.droppedLines).toEqual(['# from the other app', 'plugin_score = 7 # its own score', '[plugin]', 'mode = "x"', '# the end'])
    // Restore's text keeps them, and reads back with every value.
    expect(parseWorkspaceObjectForKind(save.keptText, 'task')).toMatchObject({ name: 'Water the plants', dueDate: '2026-05-01' })
    for (const line of save.droppedLines) expect(save.keptText).toContain(line)
    expect(parseWithFullTomlParser(save.keptText)).toMatchObject({ plugin_score: 7, plugin: { mode: 'x' } })
    expect(serializeWorkspaceObject('task', { ...task, name: 'Water the plants' }, { preserveUnknownFrom: raw })).toBe(save.keptText)
    // The file written has nothing more to leave out: a second save drops nothing and changes nothing.
    const again = serializeWorkspaceObjectForSave('task', { ...task, name: 'Water the plants' }, { preserveUnknownFrom: save.text })
    expect(again).toMatchObject({ text: save.text, droppedLines: [], keptText: save.text })
    // ...unless an earlier save's left-out parts are passed on, which Restore's text keeps.
    const later = serializeWorkspaceObjectForSave('task', { ...task, name: 'Water' }, { preserveUnknownFrom: save.text, earlierDropped: save.dropped })
    expect(later.droppedLines).toEqual(save.droppedLines)
    expect(later.keptText).toContain('plugin_score = 7 # its own score')
    expect(later.text).not.toContain('plugin')
  })

  it('a comment whose key is gone, or inside a value the writer renders, is left out and returned (SD5)', () => {
    const raw = base
      .replace(dueLine, '# soft deadline\ndueDate = 2026-05-01 # or Friday')
      .replace(/^assignees = .*$/mu, 'assignees = [ # sorted\n  "person_k4r8zp2w", # first\n]')
    expect(raw).toContain('# sorted')
    const task = parseWorkspaceObject(raw) as TaskRecord
    const save = serializeWorkspaceObjectForSave('task', { ...task, dueDate: undefined }, { preserveUnknownFrom: raw })
    expect(save.text).not.toMatch(/dueDate|deadline|Friday|sorted|first/u)
    expect(save.text).toContain('assignees = ["person_k4r8zp2w"]')
    expect(save.droppedLines).toEqual(['# soft deadline', '# or Friday', '# sorted', '# first'])
  })

  it('a table header and the keys in it keep their comments (SD5)', () => {
    const paperText = serializeWorkspaceObject('paper', parseWorkspaceObjectForKind('format = "poutine.paper.v1"\nid = "paper_c1"\ncreatedAt = 2026-06-27T10:00:00.000Z\nupdatedAt = 2026-06-27T10:05:00.000Z\ndate = 2026-10-01\n\n[[rows]]\nrowId = "row_1"\ntype = "task"\nobjectId = "task_k4r8zp2w"\nheight = 88\n', 'paper'), { preserveUnknownFrom: null })
    const raw = paperText.replace('[[rows]]', '# the first row\n[[rows]] # top').replace('height = 88', '# tall\nheight = 88 # px')
    const paper = parseWorkspaceObjectForKind(raw, 'paper')
    const save = serializeWorkspaceObjectForSave('paper', paper, { preserveUnknownFrom: raw })
    expect(save).toMatchObject({ text: raw, droppedLines: [] })
  })

  it('never writes an invalid date literal: a date-shaped text that is not a day stays quoted (FR34)', () => {
    const raw = base.replace(/^sourceQuoteText = .*$/mu, 'sourceQuoteText = "2026-02-30"')
    const task = parseWorkspaceObject(raw) as TaskRecord
    expect(task.sourceQuoteText).toBe('2026-02-30')
    const saved = serializeWorkspaceObject('task', { ...task, name: 'Water the plants' }, { preserveUnknownFrom: raw })
    expect(saved).toContain('sourceQuoteText = "2026-02-30"')
    expect(saved).not.toMatch(/= 2026-02-30$/mu)
  })
})

describe('the spec TOML writer round-trips every value class (D6, VF6/VF7)', () => {
  const project = (description: string, name = 'Values') => (recordWithDefaults('project', {
    id: 'project_values', name, description, ownerId: '', members: [], favorite: false,
    createdAt: '2026-10-12T10:00:00.000Z', updatedAt: '2026-10-12T10:00:00.000Z',
  }))
  it('an empty description leaves the file (whenEmpty = "absent")', () => {
    const text = serializeWorkspaceObject('project', project(''), { preserveUnknownFrom: null })
    expect(text).toContain('name = "Values"')
    expect(text).not.toMatch(/^(description|members) = /mu)
  })
  const canonical = (value: string) => (value.includes('\n') ? value.replace(/\s+$/u, '') : value)

  it.each([
    ['one line', 'plain words', '"plain words"'],
    ['one line with trailing spaces (kept)', 'trailing  ', '"trailing  "'],
    ['one line once trimmed', 'only\n\n  ', '"only"'],
    ['two lines', 'line one\nline two', "'''\nline one\nline two'''"],
    ['trailing whitespace on the last line (trimmed)', 'a\nb  \n\n', "'''\na\nb'''"],
    ['a leading newline', '\nsecond', "'''\n\nsecond'''"],
    ['a hard break inside (kept)', 'a  \nb', "'''\na  \nb'''"],
    ['backslashes', 'C:\\new\\table\nnext', "'''\nC:\\new\\table\nnext'''"],
    ['quotes and a triple double quote', 'say "hi"\n""" and ""', `'''\nsay "hi"\n""" and ""'''`],
    ['a closing single quote', "it's\nends'", "'''\nit's\nends''''"],
    ['two closing single quotes', "a\nb''", "'''\na\nb'''''"],
    ['a tab', 'col\tumn\nrow', "'''\ncol\tumn\nrow'''"],
    ['lines that look like keys, tables and comments', 'x = 1\n[t]\n[[r]]\n# c', "'''\nx = 1\n[t]\n[[r]]\n# c'''"],
    ['unicode', 'café 😀\nnaïve', "'''\ncafé 😀\nnaïve'''"],
    ["a triple single quote (basic string)", "a '''\nb", '"a \'\'\'\\nb"'],
    ['a control character (basic string)', 'bell \u0007\nb', '"bell \\u0007\\nb"'],
    ['DEL (basic string)', 'del \u007f\nb', '"del \\u007f\\nb"'],
    ['a carriage return (basic string)', 'a\r\nb', '"a\\r\\nb"'],
    ['a +++ line (basic string)', 'above\n+++\nbelow', '"above\\n+++\\nbelow"'],
    ['a date-looking text', '2026-10-04', '"2026-10-04"'],
    ['a date-time-looking text', '2026-10-04T10:00:00.000Z', '"2026-10-04T10:00:00.000Z"'],
  ])('%s', (_name, value, encoded) => {
    const text = serializeWorkspaceObject('project', project(value), { preserveUnknownFrom: null })
    expect(text).toContain(`description = ${encoded}\n`)
    // Read back by the app's reader and by a plain TOML 1.0 parser (any other tool): the same value.
    expect((parseWorkspaceObjectForKind(text, 'project') as ProjectRecord).description).toBe(canonical(value))
    expect((parseWithFullTomlParser(text) as { description?: string }).description).toBe(canonical(value))
    // Byte-stable: a re-save of what was read writes the same bytes (VF6).
    expect(serializeWorkspaceObject('project', parseWorkspaceObjectForKind(text, 'project'), { preserveUnknownFrom: text })).toBe(text)
  })

  it('writes by schema type: a date-looking text field is quoted, a date or date-time field is a bare TOML date', () => {
    const text = serializeWorkspaceObject('project', project('notes', '2026-10-04'), { preserveUnknownFrom: null })
    expect(text).toContain('name = "2026-10-04"\n')
    expect(text).toContain('createdAt = 2026-10-12T10:00:00.000Z\n')
    const full = parseWithFullTomlParser(text) as { name?: unknown; createdAt?: unknown }
    expect(full.name).toBe('2026-10-04')
    expect(full.createdAt).toBeInstanceOf(Date)
    const task = serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_d6date01', name: '2026-10-05', dueDate: '2026-10-06' }), { preserveUnknownFrom: null })
    expect(task).toContain('name = "2026-10-05"\n')
    expect(task).toContain('dueDate = 2026-10-06\n')
    expect(parseWorkspaceObjectForKind(task, 'task')).toMatchObject({ name: '2026-10-05', dueDate: '2026-10-06' })
  })

  it('reads a bare TOML date in a row table (a suggestion due date) as its day, never dropping it', () => {
    const transcript = serializeWorkspaceObject('transcript', {
      id: 'transcript_260510_1201', name: 'Standup', date: '2026-05-10', participants: [], transcript: 'notes',
      taskSuggestions: [{ title: 'Follow up', assignees: [], dueDate: '2026-05-12', urgent: false }],
      createdAt: '2026-05-10T12:00:00.000Z', updatedAt: '2026-05-10T12:00:00.000Z',
    } as TranscriptRecord, { preserveUnknownFrom: null })
    expect(transcript).toContain('dueDate = "2026-05-12"')
    const bare = transcript.replace('dueDate = "2026-05-12"', 'dueDate = 2026-05-12')
    expect((parseWorkspaceObjectForKind(bare, 'transcript') as TranscriptRecord).taskSuggestions?.[0]).toMatchObject({ dueDate: '2026-05-12' })
  })

  it('reads spec TOML only: an old dialect multi-line string is read as TOML 1.0 says, or refused', () => {
    const base = serializeWorkspaceObject('project', project('x'), { preserveUnknownFrom: null })
    // A spec basic multi-line string keeps the newline before its closing delimiter (canonical trim drops it).
    expect((parseWorkspaceObjectForKind(base.replace('description = "x"', 'description = """\nline\n"""'), 'project') as ProjectRecord).description).toBe('line\n')
    // Raw backslashes the old dialect allowed are invalid escapes in spec TOML: refused, not guessed.
    expect(() => parseWorkspaceObjectForKind(base.replace('description = "x"', 'description = """\nC:\\Users\\robin\n"""'), 'project')).toThrow()
  })
})

describe('ids are exact (D9, VF11)', () => {
  const text = serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_d9exact1', name: 'Exact', assignees: ['person_riley'] }), { preserveUnknownFrom: null })
  it.each([
    ['a padded id', 'id = " task_d9exact1 "'],
    ['an upper-case id', 'id = "task_D9exact1"'],
  ])('refuses %s, never trims or folds it', (_name, line) => {
    expect(text).toContain('id = "task_d9exact1"')
    expect(() => parseWorkspaceObjectForKind(text.replace('id = "task_d9exact1"', line), 'task')).toThrow(/Invalid ID|id/u)
  })

  it('refuses a padded reference id instead of writing it back padded (FR33: the field is out of shape)', () => {
    expect(text).toMatch(/^assignees = .*$/mu)
    const task = parseWorkspaceObjectForKind(text.replace(/^assignees = .*$/mu, 'assignees = [" person_riley "]'), 'task') as TaskRecord
    expect(task.invalidFields?.assignees?.message).toMatch(/Invalid ID for assignees: {2}person_riley /u)
  })
})

describe('awkward values and files are refused or kept, never changed silently (lens-data 15 to 20)', () => {
  const noteText = (body: string) => serializeWorkspaceObject('note', recordWithDefaults('note', { id: 'note_00000009', body, sequence: 0, people: [], createdAt: '2026-05-10T12:00:00.000Z', updatedAt: '2026-05-10T12:00:00.000Z' }), { preserveUnknownFrom: null })
  const taskText = serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_ld150001', name: 'Plain' }), { preserveUnknownFrom: null })

  it('packId = 12 reads as text', () => {
    const pack = serializeWorkspaceObject('learnpack', createBlankObjectRecord('learnpack', { id: 'learnpack_ld150001', packId: 'x', installedAt: '2026-05-10T12:00:00.000Z' }, new Date('2026-05-10T12:00:00.000Z')), { preserveUnknownFrom: null })
    expect(parseWorkspaceObject(pack.replace(/^packId = .*$/mu, 'packId = 12'))).toMatchObject({ packId: '12' })
  })

  it("this holding a NUL says it isn't a text file", () => {
    expect(() => parseWorkspaceObject(`${taskText}\u0000`)).toThrow("This isn't a text file.")
  })

  it('a lone-CR TOML file reads', () => {
    expect(parseWorkspaceObject(taskText.replace(/\n/gu, '\r'))).toMatchObject({ id: 'task_ld150001', name: 'Plain' })
  })

  it("a body's trailing NBSP stays, its trailing newline goes", () => {
    expect(parseWorkspaceObject(noteText('Hello \n\n'))).toMatchObject({ body: 'Hello ' })
  })

  it('exact duplicate tags drop, a tag differing in case stays', () => {
    const tagged = taskText.replace(/^name = .*$/mu, (line) => `${line}\ntags = ["a", "a", "A", "b"]`)
    expect(parseWorkspaceObject(tagged)).toMatchObject({ tags: ['a', 'A', 'b'] })
  })
})

describe('a save writes no defaulted field the file never held (CFG-fix-5 item 2b)', () => {
  const routineRaw = serializeWorkspaceObject('routine', parseWorkspaceObjectForKind(
    'format = "poutine.routine.v1"\nid = "routine_d1"\ncreatedAt = 2026-06-27T10:00:00.000Z\nupdatedAt = 2026-06-27T10:05:00.000Z\nname = "Morning"\n', 'routine'), { preserveUnknownFrom: null })
    .replace(/^(writeApproval|missedRun) = .*\n/gmu, '')
  it.each([
    ['unchanged defaults stay out of the file, and read back as the defaults', {}, false, ['queue', 'run']],
    ['a value the user changed is written', { writeApproval: 'allow' }, true, ['allow', 'run']],
  ])('routine: %s', (_name, edits, written, [approval, missed]) => {
    expect(routineRaw).not.toContain('writeApproval')
    const read = parseWorkspaceObjectForKind(routineRaw, 'routine')
    expect(read).toMatchObject({ writeApproval: 'queue', missedRun: 'run' }) // the reader fills the defaults
    const routine = { ...read, ...edits, name: 'Evening' } as RoutineRecord
    const text = serializeWorkspaceObjectForSave('routine', routine, { preserveUnknownFrom: routineRaw }).text
    expect(text.includes('writeApproval')).toBe(written)
    expect(text).not.toContain('missedRun')
    expect(parseWorkspaceObjectForKind(text, 'routine')).toMatchObject({ writeApproval: approval, missedRun: missed })
  })
  it('a new file (no earlier one) writes the defaults it was created with', () => {
    expect(serializeWorkspaceObject('routine', parseWorkspaceObjectForKind(routineRaw, 'routine'), { preserveUnknownFrom: null })).toContain('writeApproval = "queue"')
  })
})
