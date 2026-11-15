import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { objectKindForId } from './objectKindConfig'
import { objectSchemas } from './objectSchemas'
import { mergeTasks } from './mergeTasks'
import type { NoteRecord, PaperRecord, ProjectRecord, ReportRecord, TaskRecord, TaskStatus, WorkspaceObject } from './types'
import { at } from '../test/at';
import kinds from '../../kinds/kinds.generated.json' with { type: 'json' }

const now = '2026-06-06T12:00:00.000Z'
const earlier = '2026-01-01T00:00:00.000Z'

/** What the merge does with a field the kind's data has not decided: the field's `combine` rule. */
const combineExpectations: Record<string, string> = Object.fromEntries(Object.entries(kinds.kinds.task.fieldPolicy as Record<string, { combine?: string }>).map(([key, policy]) => [key, `combine:${policy.combine ?? 'none'}`]))

/** Hand expectations for the fields that need one; every other task field takes its combine rule's, with no edit here. */
const handFieldRules: Record<string, string> = {
  id: 'survivor',
  createdAt: 'earliest',
  updatedAt: 'now',
  pinned: 'any',
  archived: 'survivor',
  invalidFields: 'drop',
  name: 'unique-join-survivor-first',
  status: 'open-else-survivor-else-new-skipped-done',
  assignees: 'union',
  assigneeTeams: 'union',
  tags: 'union',
  sequence: 'survivor',
  dueDate: 'survivor-then-id-order',
  urgent: 'any',
  projectId: 'survivor-then-id-order',
  parentTaskId: 'first-valid-parent',
  transcriptId: 'survivor-then-id-order',
  sourceId: 'survivor-then-id-order',
  sourceQuoteText: 'append-unique',
  sourceChatId: 'pair-with-message',
  sourceChatMessageId: 'pair-with-message',
  sourcePaperId: 'pair-with-row',
  sourcePaperRowId: 'pair-with-row',
  completedAt: 'latest-when-done',
  recurrence: 'pair',
  recurrenceSourceId: 'pair',
  recurrenceSuccessorDate: 'pair',
  statusBeforeCheck: 'survivor',
}
const taskMergeFieldRules = { ...combineExpectations, ...handFieldRules }

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id,
    name: id,
    status: 'new',
    assignees: [],
    urgent: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
}

describe('mergeTasks', () => {
  it('names every TaskRecord field', () => {
    for (const field of objectSchemas.task.fields) expect(taskMergeFieldRules).toHaveProperty(field.key)
    expect(Object.keys(taskMergeFieldRules)).toContain('recurrence')
    expect(Object.keys(taskMergeFieldRules)).toContain('invalidFields')
  })

  it('picks the smallest id unless a chosen id is in the set', () => {
    expect(mergeTasks({ tasks: [task('task_b'), task('task_a')], allObjects: [], now }).survivor.id).toBe('task_a')
    const chosen = mergeTasks({
      tasks: [task('task_b', { name: 'B' }), task('task_a', { name: 'A' }), task('task_c', { name: 'C' })],
      allObjects: [],
      now,
      chosenId: 'task_c',
    })
    expect(chosen.survivor.id).toBe('task_c')
    expect(chosen.deletedTaskIds).toEqual(['task_a', 'task_b'])
    expect(chosen.survivor.name).toBe('C; A; B')
    expect(chosen.survivor.createdAt).toBe(now)
    expect(mergeTasks({
      tasks: [task('task_b', { createdAt: now }), task('task_a', { createdAt: earlier })],
      allObjects: [],
      now,
      chosenId: 'task_missing',
    }).survivor).toMatchObject({ id: 'task_a', createdAt: earlier, updatedAt: now })
  })

  it('throws with fewer than 2 tasks', () => {
    expect(() => mergeTasks({ tasks: [task('task_a')], allObjects: [], now })).toThrow()
  })

  it('stays open when any task is open, and otherwise keeps the survivor status', () => {
    const open = mergeTasks({
      tasks: [task('task_b', { status: 'open' }), task('task_a', { status: 'done', completedAt: earlier })],
      allObjects: [],
      now,
    })
    expect(open.survivor.status).toBe('open')
    expect(open.survivor.completedAt).toBeUndefined()

    const done = mergeTasks({
      tasks: [task('task_b', { status: 'new' }), task('task_a', { status: 'done', completedAt: earlier })],
      allObjects: [],
      now,
    })
    expect(done.survivor.status).toBe('done')
    expect(done.survivor.completedAt).toBe(earlier)

    const skipped = mergeTasks({
      tasks: [task('task_a', { status: 'skipped' }), task('task_b', { status: 'done', completedAt: now })],
      allObjects: [],
      now,
    })
    expect(skipped.survivor.status).toBe('skipped')
    expect(skipped.survivor.completedAt).toBeUndefined()
  })

  it('picks new, then skipped, then done when the survivor status is unknown', () => {
    const unknown = (id: string, status: string) => task(id, { status: status as TaskStatus })
    expect(mergeTasks({
      tasks: [unknown('task_c', 'bogus'), unknown('task_b', 'skipped'), unknown('task_a', 'new')],
      allObjects: [],
      now,
      chosenId: 'task_c',
    }).survivor.status).toBe('new')
    expect(mergeTasks({
      tasks: [unknown('task_b', 'later'), unknown('task_a', 'done')],
      allObjects: [],
      now,
      chosenId: 'task_b',
    }).survivor.status).toBe('done')
    expect(mergeTasks({
      tasks: [unknown('task_b', 'later'), unknown('task_a', 'skipped'), task('task_c', { status: 'done' })],
      allObjects: [],
      now,
      chosenId: 'task_b',
    }).survivor.status).toBe('skipped')
    expect(mergeTasks({
      tasks: [unknown('task_b', 'later'), unknown('task_a', 'nope')],
      allObjects: [],
      now,
      chosenId: 'task_b',
    }).survivor.status).toBe('new')
  })

  it('keeps recurrence and source chat as pairs and unions assignee teams', () => {
    const result = mergeTasks({
      tasks: [
        task('task_c', {
          recurrence: 'daily',
          recurrenceSourceId: 'task_other',
          sourceChatId: 'chat_c',
          sourceChatMessageId: 'msg_c',
          assigneeTeams: ['team_c'],
        }),
        task('task_a', {
          recurrence: 'weekly',
          recurrenceSourceId: 'task_root',
          recurrenceSuccessorDate: '2026-07-01',
          sourceChatMessageId: 'msg_a',
          assigneeTeams: ['team_b', 'team_a'],
          invalidFields: { name: { message: 'bad' } },
        }),
        task('task_b', { assigneeTeams: ['team_b'], invalidFields: { status: { message: 'bad' } } }),
      ],
      allObjects: [],
      now,
      chosenId: 'task_b',
    })
    expect(result.survivor.recurrence).toBe('weekly')
    expect(result.survivor.recurrenceSourceId).toBe('task_root')
    expect(result.survivor.recurrenceSuccessorDate).toBe('2026-07-01')
    expect(result.survivor.sourceChatId).toBeUndefined()
    expect(result.survivor.sourceChatMessageId).toBe('msg_a')
    expect(result.survivor.assigneeTeams).toEqual(['team_b', 'team_a', 'team_c'])
    expect(result.survivor.invalidFields).toBeUndefined()
  })

  it('does not mix a survivor recurrence with a loser source id', () => {
    const result = mergeTasks({
      tasks: [
        task('task_b', { recurrence: 'weekly', recurrenceSourceId: 'task_root', recurrenceSuccessorDate: '2026-08-01' }),
        task('task_a', { recurrence: 'daily' }),
      ],
      allObjects: [],
      now,
    })
    expect(result.survivor.recurrence).toBe('daily')
    expect(result.survivor.recurrenceSourceId).toBeUndefined()
    expect(result.survivor.recurrenceSuccessorDate).toBeUndefined()
  })

  it.each([
    ['survivor', { sourcePaperId: 'paper_a', sourcePaperRowId: 'row_a' }, { sourcePaperId: 'paper_b', sourcePaperRowId: 'row_b' }, 'paper_a', 'row_a'],
    ['other task', {}, { sourcePaperId: 'paper_b', sourcePaperRowId: 'row_b' }, 'paper_b', 'row_b'],
  ] as const)('keeps the paper id and its row id as one pair (%s)', (_name, first, second, paperId, rowId) => {
    const result = mergeTasks({ tasks: [task('task_a', first), task('task_b', second)], allObjects: [], now, chosenId: 'task_a' })
    expect(result.survivor.sourcePaperId).toBe(paperId)
    expect(result.survivor.sourcePaperRowId).toBe(rowId)
  })

  it('rewrites markdown task links, paper rows, and structured ids', () => {
    const report: ReportRecord = {
      id: 'report_1',
      title: 'Weekly',
      body: 'see [Task B](poutine://object/task_b)',
      status: 'ok',
      createdAt: now,
      updatedAt: now,
    }
    const project: ProjectRecord = recordWithDefaults('project', {
      id: 'project_1',
      name: 'P',
      description: 'see [Task B](poutine://object/task_b)',
      members: [],
      createdAt: now,
      updatedAt: now,
    })
    const note: NoteRecord = recordWithDefaults('note', {
      id: 'note_1',
      body: 'see [Task B](poutine://object/task_b)',
      people: [],
      taskId: 'task_b',
      createdAt: now,
      updatedAt: now,
    })
    const paper: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_1',
      name: 'Page',
      participants: [],
      rows: [{ rowId: 'row_1', type: 'task', objectId: 'task_b', height: 70 }],
      createdAt: now,
      updatedAt: now,
    })
    const child = task('task_child', { parentTaskId: 'task_b' })
    const result = mergeTasks({
      tasks: [task('task_b'), task('task_a')],
      allObjects: [report, project, note, paper, child],
      now,
    })
    const updated = (id: string) => result.updatedReferencingObjects.find((object) => object.id === id)
    expect((updated('report_1') as ReportRecord).body).toContain('poutine://object/task_a')
    expect((updated('project_1') as ProjectRecord).description).toContain('poutine://object/task_a')
    expect((updated('note_1') as NoteRecord).body).toContain('poutine://object/task_a')
    expect((updated('note_1') as NoteRecord).taskId).toBe('task_a')
    expect(at((updated('paper_1') as PaperRecord).rows, 0).objectId).toBe('task_a')
    expect((updated('task_child') as TaskRecord).parentTaskId).toBe('task_a')
    expect(result.childTasksReparented).toBe(1)
  })

  it('rewrites a task link in a paper row body', () => {
    const paper: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_1',
      name: 'Page',
      participants: [],
      rows: [{ rowId: 'row_1', type: 'note', height: 70, body: 'see [Task B](poutine://object/task_b)' }],
      createdAt: now,
      updatedAt: now,
    })
    const result = mergeTasks({ tasks: [task('task_b'), task('task_a')], allObjects: [paper], now })
    const updated = result.updatedReferencingObjects.find((object) => object.id === 'paper_1') as PaperRecord | undefined
    expect(updated?.rows.at(0)?.body).toContain('poutine://object/task_a')
    expect(updated?.rows.at(0)?.body).not.toContain('poutine://object/task_b')
  })

  it('rewrites a merged-away task link in every text field', () => {
    const link = 'see [Task B](poutine://object/task_b)'
    const objects = Object.values(objectSchemas).flatMap((schema) => {
      const textFields = schema.fields.filter((field) => field.type === 'text')
      if (textFields.length === 0) return []
      const record: Record<string, unknown> = { id: `${schema.kind}_mdref`, createdAt: now, updatedAt: now }
      for (const field of textFields) record[field.key] = link
      return [record as unknown as WorkspaceObject]
    })
    const result = mergeTasks({ tasks: [task('task_b'), task('task_a')], allObjects: objects, now })
    expect(objects.length).toBeGreaterThan(0)
    for (const object of objects) {
      const kind = objectKindForId(object.id)
      if (!kind) throw new Error(`no kind for ${object.id}`)
      const updated = result.updatedReferencingObjects.find((item) => item.id === object.id) as Record<string, unknown> | undefined
      for (const field of objectSchemas[kind].fields) {
        if (field.type !== 'text') continue
        expect(updated?.[field.key], `${object.id}.${field.key}`).toContain('poutine://object/task_a')
        expect(updated?.[field.key], `${object.id}.${field.key}`).not.toContain('poutine://object/task_b')
      }
    }
  })
})
