import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { installReadModelSchema, upsertReadModelRows } from '../services/readModel/index'
import type { ObjectKind, TaskRecord, WorkspaceObject } from '../domain/types'
import { buildRoutineReadsContext } from './routineReadsContext'
import { routineBriefingReads } from '../domain/routineReads'
import { noteRecordFixture, personRecordFixture, projectRecordFixture } from '../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../test/readModelTestDb'
import { testReadModelReader } from '../test/readModelTestClient'

const today = '2026-07-06'

function task(overrides: Partial<TaskRecord>): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_generated1',
    name: 'Untitled',
    status: 'open',
    assignees: [],
    urgent: false,
    createdAt: '2026-07-01T08:00:00.000Z',
    updatedAt: '2026-07-01T08:00:00.000Z',
    ...overrides,
  })
}

async function readModelWith(tasks: TaskRecord[], others: Array<[ObjectKind, WorkspaceObject]> = []) {
  const index = nodeTestIndex()
  installReadModelSchema(testReadModelDb(index))
  for (const record of tasks) upsertReadModelRows(testReadModelDb(index), 'task', record, `task/${record.id}.toml`)
  for (const [kind, record] of others) upsertReadModelRows(testReadModelDb(index), kind, record, `${kind}/${record.id}.${kind === 'note' ? 'md' : 'toml'}`)
  return testReadModelReader(index)
}

const briefing = (index: Awaited<ReturnType<typeof readModelWith>>) => buildRoutineReadsContext(index, { scopes: routineBriefingReads, today })

describe('buildRoutineReadsContext', () => {
  it('separates overdue, due-today and urgent tasks instead of returning recently updated ones', async () => {
    const tasks: TaskRecord[] = [
      task({ id: 'task_overdue01', name: 'Renew passport', dueDate: '2026-07-01', updatedAt: '2026-06-01T00:00:00.000Z' }),
      task({ id: 'task_duetoday1', name: 'Pay rent', dueDate: today, updatedAt: '2026-06-02T00:00:00.000Z' }),
      task({ id: 'task_urgent001', name: 'Call the client back', urgent: true, dueDate: '2026-08-01', updatedAt: '2026-06-03T00:00:00.000Z' }),
      // Recently updated but neither overdue, due today, nor urgent — must not appear.
      task({ id: 'task_recent001', name: 'Someday idea', dueDate: '2026-12-31', updatedAt: '2026-07-06T08:00:00.000Z' }),
      // Done and archived tasks must never appear even if they match a filter.
      task({ id: 'task_done00001', name: 'Already done', status: 'done', dueDate: '2026-07-01' }),
      task({ id: 'task_donetoday1', name: 'Done today already', status: 'done', dueDate: today }),
      task({ id: 'task_archived1', name: 'Archived overdue', archived: true, dueDate: '2026-07-01' }),
      task({ id: 'task_archivedurg', name: 'Archived urgent', archived: true, urgent: true, dueDate: '2026-08-02' }),
    ]
    const context = await readModelWith(tasks).then(briefing)

    expect(context.overdue?.map((item) => item.title)).toEqual(['Renew passport'])
    expect(context.dueToday?.map((item) => item.title)).toEqual(['Pay rent'])
    expect(context.urgent?.map((item) => item.title)).toEqual(['Call the client back'])
    expect(Object.keys(context).sort()).toEqual(['dueToday', 'overdue', 'today', 'urgent'])
  })

  it('orders each bucket by due date ascending', async () => {
    const tasks: TaskRecord[] = [
      task({ id: 'task_overdue02', name: 'Later overdue', dueDate: '2026-07-04' }),
      task({ id: 'task_overdue01', name: 'Earliest overdue', dueDate: '2026-07-02' }),
      task({ id: 'task_overdue03', name: 'Middle overdue', dueDate: '2026-07-03' }),
    ]
    const context = await readModelWith(tasks).then(briefing)

    expect(context.overdue?.map((item) => item.dueDate)).toEqual(['2026-07-02', '2026-07-03', '2026-07-04'])
  })

  it('reads only the chosen scopes, by name: assignees, projects, notes since the last run and the people they name, never an id', async () => {
    const casey = personRecordFixture({ id: 'person_casey', firstName: 'Casey', lastName: 'Example' })
    const robin = personRecordFixture({ id: 'person_riley', firstName: 'Riley', lastName: 'Sample' })
    const roster = personRecordFixture({ id: 'person_unrefd', firstName: 'Morgan', lastName: 'Test' })
    const project = projectRecordFixture({ id: 'project_launch', name: 'Launch' })
    const tasks = [
      task({ id: 'task_week00001', name: 'Draft the launch post', dueDate: '2026-07-09', assignees: ['person_casey'], projectId: 'project_launch' }),
      task({ id: 'task_later0001', name: 'Next month', dueDate: '2026-08-20' }),
      task({ id: 'task_overdue01', name: 'Not read: overdue is off', dueDate: '2026-07-01' }),
    ]
    const notes = [
      noteRecordFixture({ id: 'note_fresh0001', body: '# Standup notes\n', people: ['person_riley'], updatedAt: '2026-07-06T07:00:00.000Z' }),
      noteRecordFixture({ id: 'note_stale0001', body: '# Old notes\n', updatedAt: '2026-07-01T07:00:00.000Z' }),
    ]
    const index = await readModelWith(tasks, [['person', casey], ['person', robin], ['person', roster], ['project', project], ...notes.map((note) => ['note', note] as [ObjectKind, WorkspaceObject])])
    const context = await buildRoutineReadsContext(index, { scopes: ['thisWeek', 'notesSinceLastRun', 'people', 'projects'], today, since: '2026-07-05T05:00:00.000Z' })

    expect(context.thisWeek).toEqual([{ title: 'Draft the launch post', dueDate: '2026-07-09', urgent: false, project: 'Launch', assignees: ['Casey Example'] }])
    expect(context.notesSinceLastRun?.map((note) => [note.title, note.people])).toEqual([['Standup notes', ['Riley Sample']]])
    expect(context.projects).toEqual(['Launch'])
    expect(context.people).toEqual(['Casey Example', 'Riley Sample'])
    expect(context.overdue).toBeUndefined()
    expect(JSON.stringify(context)).not.toMatch(/person_|project_|task_|note_/)
  })
})
