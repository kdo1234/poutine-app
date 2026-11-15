// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createNote, createTask } from '../../domain/markdown'
import { cardEditorState, noteEditorState, paperEditorState, personEditorState, projectEditorState, reportEditorState, routineEditorState, schemaKindEditorState, sourceEditorState, taskEditorState, transcriptEditorState } from '../../domain/objectEditorState'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { createBlankCardRecord } from '../../domain/cards'
import { createBlankRoutineRecord } from '../../domain/routineCreation'
import { createBlankSourceRecord } from '../../domain/sourceCreation'
import { baseDraftFieldsFromSaveFields, cleanupDraftKeysFromSaveFields, saveFieldDraftsChanged, type SaveFieldSpec } from '../../domain/kindDraftFields'
import { taskEditorDraftFromField } from '../appHelpers'
import { kindSaveFields } from '../orchestrators/kindSave'
import { formatTaskSuggestions } from '../../eval/taskSuggestionParsing'
import type { ObjectKind } from '../../domain/types'

type Row = { kind: ObjectKind; fields: readonly SaveFieldSpec[]; record: Record<string, unknown>; hand: (drafts: Record<string, unknown>) => boolean; changes: Record<string, unknown> }
const p = 'person_260101_aaaa'
const reader = (drafts: Record<string, unknown>) => (_k: string, field: string, fallback: unknown) => (field in drafts ? drafts[field] : fallback)

const task = createTask('T', { id: 'task_260101_aaaa' }) as unknown as Record<string, unknown>
const note = { ...createNote('B', 'B'), id: 'note_260101_120000_aaaa' } as unknown as Record<string, unknown>
const report = { ...createBlankObjectRecord('report', { title: 'R', body: 'B' } as never), id: 'report_a' } as unknown as Record<string, unknown>
const card = { ...createBlankCardRecord(), id: 'card_a', front: 'F', back: 'B' } as unknown as Record<string, unknown>
const source = { ...createBlankSourceRecord(), id: 'source_a', name: 'S', uri: 'u', mediaType: 'web' } as unknown as Record<string, unknown>
const routine = { ...createBlankRoutineRecord(), id: 'routine_a' } as unknown as Record<string, unknown>
const paper = { id: 'paper_a', date: '2026-01-01', name: 'P', participants: [], rows: [], createdAt: 'x', updatedAt: 'x' } as Record<string, unknown>
const transcript = { id: 'transcript_a', name: 'T', date: '2026-01-01', participants: [], transcript: 'x', taskSuggestions: [], createdAt: 'x', updatedAt: 'x' } as Record<string, unknown>
const person = { id: 'person_a', firstName: 'Alex', lastName: 'B', favorite: false, createdAt: 'x', updatedAt: 'x' } as Record<string, unknown>
const project = { id: 'project_a', name: 'P', description: 'D', favorite: false, members: [], createdAt: 'x', updatedAt: 'x' } as Record<string, unknown>
const team = { ...createBlankObjectRecord('team', { name: 'T' } as never), id: 'team_a' } as unknown as Record<string, unknown>
const study = { ...createBlankObjectRecord('study', { slug: 's' } as never), id: 'study_a' } as unknown as Record<string, unknown>
const learnday = { ...createBlankObjectRecord('learnday', { date: '2026-01-01' } as never), id: 'learnday_a' } as unknown as Record<string, unknown>
const learnpack = { ...createBlankObjectRecord('learnpack', { packId: 'x' } as never), id: 'learnpack_a' } as unknown as Record<string, unknown>

const refs = { parentCheck: () => 'ok' } as never
const rows: Row[] = [
  { kind: 'task', fields: kindSaveFields('task'), record: task, changes: { name: 'N', status: 'open', assignees: [p], assigneeTeams: ['team_a'], dueDate: '2026-01-02', urgent: true, projectId: 'project_260101_aaaa', parentTaskId: 'task_260101_bbbb', transcriptId: 'transcript_a', completedAt: '2026-01-02', recurrence: 'daily', tags: ['x'] },
    hand: (d) => { const draftField = reader(d); return taskEditorState(task as never, { taskEditorDraft: (t: never) => taskEditorDraftFromField(t, draftField), taskRecords: [task], objectFieldDrafts: {}, draftField, references: refs } as never).dirty } },
  { kind: 'note', fields: kindSaveFields('note'), record: note, changes: { body: 'X', taskId: 'task_260101_aaaa', people: [p], projectId: 'project_260101_aaaa', transcriptId: 'transcript_260101_120000_aaaa', tags: ['x'] },
    hand: (d) => noteEditorState(note as never, { noteRecords: [note], draftField: reader(d) } as never).dirty },
  { kind: 'report', fields: kindSaveFields('report'), record: report, changes: { title: 'X' }, hand: (d) => reportEditorState(report as never, { reportRecords: [report], draftField: reader(d) } as never).dirty },
  { kind: 'card', fields: kindSaveFields('card'), record: card, changes: { front: 'X', back: 'Y', dueDate: '2026-01-02', suspended: true, tags: ['x'], sourceAnchor: 'x', buriedUntil: '2026-01-02' }, hand: (d) => cardEditorState(card as never, { cardRecords: [card], draftField: reader(d) } as never).dirty },
  { kind: 'source', fields: kindSaveFields('source'), record: source, changes: { name: 'X', mediaType: 'pdf', uri: 'v', projectId: 'project_260101_aaaa', canonicalUri: 'c' }, hand: (d) => sourceEditorState(source as never, { sourceRecords: [source], draftField: reader(d) } as never).dirty },
  { kind: 'routine', fields: kindSaveFields('routine'), record: routine, changes: { name: 'X', cron: '0 1 * * *', enabled: true, actionType: 'agent', prompt: 'p', modelProvider: 'anthropic', model: 'm', modelBaseUrl: 'u', runsOnDeviceId: 'd', writeApproval: 'ask', missedRun: 'skip', reads: ['task'], runRequestedAt: '2026-01-01T00:00:00.000Z' }, hand: (d) => routineEditorState(routine as never, { routineRecords: [routine], draftField: reader(d) } as never).dirty },
  { kind: 'paper', fields: kindSaveFields('paper'), record: paper, changes: { name: 'X', date: '2026-01-02', projectId: 'project_260101_aaaa', layout: 'freeform' }, hand: (d) => paperEditorState(paper as never, { paperRecords: [paper], draftField: reader(d) } as never).dirty },
  { kind: 'transcript', fields: kindSaveFields('transcript'), record: transcript, changes: { name: 'X', date: '2026-01-02', projectId: 'project_260101_aaaa', taskId: 'task_260101_aaaa', participants: [p], transcript: 'y', taskSuggestions: formatTaskSuggestions([{ title: 'Do', assignees: [], urgent: false }]) },
    hand: (d) => { const draftField = reader(d); return transcriptEditorState(transcript as never, { transcriptRecords: [transcript], draftField, transcriptProjectDraftValue: (t: { id: string; projectId?: string }) => draftField(t.id, 'projectId', t.projectId ?? ''), transcriptTaskDraftValue: (t: { id: string; taskId?: string }) => draftField(t.id, 'taskId', t.taskId ?? '') } as never).dirty } },
  { kind: 'person', fields: kindSaveFields('person'), record: person, changes: { firstName: 'Riley', lastName: 'Casey', favorite: true }, hand: (d) => personEditorState('person_a', { personRecords: [person], draftField: reader(d) } as never).dirty },
  { kind: 'project', fields: kindSaveFields('project'), record: project, changes: { name: 'X', description: 'Y', favorite: true, ownerId: p, members: [p], parentProjectId: 'project_260101_bbbb' },
    hand: (d) => { const draftField = reader(d); return projectEditorState('project_a', { projectRecords: [project], references: refs, projectNameAvailability: () => 'available', draftField, projectParticipantIdsFor: (k: string, r: { members: string[] }) => draftField(k, 'members', r.members) } as never).dirty } },
  ...(['team', 'study', 'learnday', 'learnpack'] as const).map((kind): Row => {
    const record = { team, study, learnday, learnpack }[kind]
    const fields = kindSaveFields(kind)
    const changes = Object.fromEntries(fields.map((f) => [f.key, f.type === 'boolean' ? !(record[f.key] === true) : f.type === 'number' ? 7 : f.type === 'list' ? ['x'] : 'changed']))
    return { kind, fields, record, changes, hand: (d) => schemaKindEditorState(kind, record as never, [record as never], reader(d) as never).dirty }
  }),
]

// Set at create (a chat tool's too), never drafted: the hand checks never read them.
const createSetFields = ['sourceId', 'sourceQuoteText', 'sourcePaperId', 'cardType', 'learnRef', 'taskId', 'projectId', 'people']

describe('the one change check against every hand check', () => {
  it.each(rows.map((row) => [row.kind, row] as const))('%s: no drafts is no change', (_kind, row) => {
    const id = row.record.id as string
    expect(row.hand({})).toBe(false)
    expect(saveFieldDraftsChanged(row.fields, row.record, reader({}), id)).toBe(false)
  })
  const single = rows.flatMap((row) => Object.keys(row.changes).map((key) => [`${row.kind}.${key}`, row, key] as const))
  it.each(single)('%s alone is a change, in both', (_name, row, key) => {
    const id = row.record.id as string
    const drafts = { [key]: row.changes[key] }
    expect(saveFieldDraftsChanged(row.fields, row.record, reader(drafts), id)).toBe(true)
    expect(row.hand(drafts)).toBe(true)
  })
  it.each(rows.map((row) => [row.kind, row] as const))('%s: every listed field is covered', (_kind, row) => {
    expect(row.fields.map((f) => f.key).filter((k) => !(k in row.changes) && !createSetFields.includes(k))).toEqual([])
  })
})

describe('what is not a change', () => {
  const changed = (fields: readonly SaveFieldSpec[], record: Record<string, unknown>, drafts: Record<string, unknown>) => saveFieldDraftsChanged(fields, record, reader(drafts), record.id as string)
  it('the same id with spaces around it', () => expect(changed(kindSaveFields('note'), { ...note, taskId: 'task_260101_aaaa' }, { taskId: ' task_260101_aaaa ' })).toBe(false))
  it('a timestamp completedAt with no draft (it drafts date-only)', () => expect(changed(kindSaveFields('task'), { ...task, completedAt: '2026-01-02T10:00:00.000Z' }, {})).toBe(false))
  it('a date-only draft of a timestamp completedAt', () => expect(changed(kindSaveFields('task'), { ...task, completedAt: '2026-01-02T10:00:00.000Z' }, { completedAt: '2026-01-02' })).toBe(false))
  it('task suggestions with no draft (they draft as text)', () => expect(changed(kindSaveFields('transcript'), { ...transcript, taskSuggestions: [{ title: 'Do', assignees: [], urgent: false }] }, {})).toBe(false))
  it('a trimmed field with spaces around the same text', () => expect(changed(kindSaveFields('person'), person, { firstName: ' Alex ' })).toBe(false))
  it('tags differing only in case', () => expect(changed(kindSaveFields('note'), { ...note, tags: ['x'] }, { tags: ['X'] })).toBe(false))
  it('a missing optional text against an empty draft', () => expect(changed(kindSaveFields('task'), task, { recurrence: '' })).toBe(false))
})

describe('what is a change', () => {
  const changed = (fields: readonly SaveFieldSpec[], record: Record<string, unknown>, drafts: Record<string, unknown>) => saveFieldDraftsChanged(fields, record, reader(drafts), record.id as string)
  it('unpicked reference text', () => expect(changed(kindSaveFields('note'), note, { taskId: 'typed' })).toBe(true))
  it('a list in another order', () => expect(changed(kindSaveFields('note'), { ...note, people: ['person_a', 'person_b'] }, { people: ['person_b', 'person_a'] })).toBe(true))
})

describe('draft bases and clean-up come from the field list', () => {
  it('task: dates read date-only, missing reads empty', () => {
    const base = baseDraftFieldsFromSaveFields(kindSaveFields('task'), { ...task, completedAt: '2026-01-02T10:00:00.000Z' })
    expect(base).toMatchObject({ completedAt: '2026-01-02', dueDate: '', projectId: '', recurrence: '', urgent: false, assignees: [] })
  })
  it('transcript: the two recording fields stay after a save', () => {
    expect([...cleanupDraftKeysFromSaveFields(kindSaveFields('transcript'))]).toEqual(['name', 'date', 'projectId', 'taskId', 'participants'])
  })
  it('team: members, leads and sub-teams clear too (lens-data 14)', () => {
    expect([...cleanupDraftKeysFromSaveFields(kindSaveFields('team'))]).toEqual(expect.arrayContaining(['members', 'leads', 'subteams', 'name', 'description']))
  })
})
