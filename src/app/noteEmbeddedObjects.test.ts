import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildNoteEmbeddedObjectsModel, markdownBlocks, objectReferenceIdsInMarkdown } from './noteEmbeddedObjects'
import type { NoteRecord, TaskRecord } from '../domain/types'
import { taskRecord } from '../test/recordFixtures'
import { at } from '../test/at';

const baseNote: NoteRecord = recordWithDefaults('note', {
  id: 'note_one',
  body: '',
  people: [],
  createdAt: '2026-06-05T12:00:00.000Z',
  updatedAt: '2026-06-05T12:00:00.000Z',
})

describe('noteEmbeddedObjects', () => {
  it('splits markdown into stable block keys', () => {
    expect(markdownBlocks('First\nline\n\nSecond').map((block) => [block.key, block.text])).toEqual([
      ['block:1:2:0', 'First\nline'],
      ['block:4:4:1', 'Second'],
    ])
  })

  it('extracts poutine object link ids from markdown', () => {
    expect(objectReferenceIdsInMarkdown('[Task](poutine://object/task_one) [Project](poutine://object/project_alpha)')).toEqual(['task_one', 'project_alpha'])
    expect(objectReferenceIdsInMarkdown('[External](https://example.com)')).toEqual([])
    expect(objectReferenceIdsInMarkdown('[Broken](poutine://object/%E0%A4%A)')).toEqual([])
  })

  it('groups embedded object links by markdown block', () => {
    const task: TaskRecord = taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_one', name: 'Review launch' })
    const model = buildNoteEmbeddedObjectsModel({
      note: {
        ...baseNote,
        body: [
          'First [Review](poutine://object/task_one).',
          '',
          'Second [Review again](poutine://object/task_one).',
        ].join('\n'),
      },
      references: { tasks: [task] },
    })

    expect(Object.keys(model.byBlockKey)).toEqual(['block:1:1:0', 'block:3:3:1'])
    expect(at(model.byBlockKey, 'block:1:1:0')[0]).toMatchObject({ kind: 'task', id: 'task_one', title: 'Review launch', source: 'embedded' })
    expect(at(model.byBlockKey, 'block:3:3:1')[0]).toMatchObject({ kind: 'task', id: 'task_one', title: 'Review launch', source: 'embedded' })
    expect(model.totalCount).toBe(2)
  })

  it('dedupes repeated links within the same block only', () => {
    const model = buildNoteEmbeddedObjectsModel({
      note: {
        ...baseNote,
        body: [
          '[Task](poutine://object/task_one) and [Task again](poutine://object/task_one).',
          '',
          '[Task elsewhere](poutine://object/task_one).',
        ].join('\n'),
      },
    })

    expect(model.byBlockKey['block:1:1:0']).toHaveLength(1)
    expect(model.byBlockKey['block:3:3:1']).toHaveLength(1)
    expect(model.totalCount).toBe(2)
  })

  it('adds note metadata references separately without counting source chat fields', () => {
    const model = buildNoteEmbeddedObjectsModel({
      note: {
        ...baseNote,
        body: '',
        projectId: 'project_alpha',
        taskId: 'task_one',
        people: ['person_riley'],
        transcriptId: 'transcript_one',
      },
      references: {
        people: [recordWithDefaults('person', { id: 'person_riley', firstName: 'Riley', lastName: 'B', createdAt: '', updatedAt: '' })],
      },
    })

    expect(model.byBlockKey).toEqual({})
    expect(model.metadataItems.map((item) => [item.kind, item.id, item.subtitle])).toEqual([
      ['project', 'project_alpha', 'Project'],
      ['task', 'task_one', 'Task'],
      ['person', 'person_riley', 'Person'],
      ['transcript', 'transcript_one', 'Transcript'],
    ])
    expect(model.totalCount).toBe(4)
  })
})


