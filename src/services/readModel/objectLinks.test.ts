import { describe, expect, it } from 'vitest'
import { objectSchemas, type ObjectSchema } from '../../domain/objectSchemas'
import { noteRecordFixture as noteRecord, projectRecord, sourceRecord, studyRecord, taskRecordFixture as taskRecord, teamRecord, transcriptRecord } from '../../test/recordFixtures'
import { deleteReadModelRows, extractObjectLinkTargets, installReadModelSchema, objectBacklinkField, objectLinkSourceField, queryNoteBacklinks, queryObjectLinksFrom, queryObjectLinksTo, upsertReadModelRows } from './index'
import { nodeTestIndex, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'

async function emptyReadModelDb(): Promise<TestReadModelDb> {
  const index = nodeTestIndex()
  installReadModelSchema(testReadModelDb(index))
  return testReadModelDb(index)
}

describe('object link extraction', () => {
  it('extracts embedded object link targets from note bodies', () => {
    const record = noteRecord({
      body: 'See [Task](poutine://object/task_one) and [Project](poutine://object/project_alpha), plus [Task](poutine://object/task_one) again.',
    })
    expect(extractObjectLinkTargets('note', record as unknown as Record<string, unknown>)).toEqual(['task_one', 'project_alpha'])
  })

  it('ignores self links and kinds without a link body field', () => {
    const selfLinked = noteRecord({ id: 'note_self', body: '[me](poutine://object/note_self) [other](poutine://object/task_two)' })
    expect(extractObjectLinkTargets('note', selfLinked as unknown as Record<string, unknown>)).toEqual(['task_two'])
    expect(extractObjectLinkTargets('task', taskRecord() as unknown as Record<string, unknown>)).toEqual([])
  })

  it('returns the body field of every kind that has one, including a field named code', () => {
    const withBody = (Object.values(objectSchemas) as readonly ObjectSchema[]).filter((schema) => schema.bodyField)
    expect(withBody.length).toBeGreaterThan(0)
    for (const schema of withBody) {
      expect(objectBacklinkField(schema.kind)).toBe(schema.bodyField)
    }
    const note = objectSchemas.note as { bodyField?: string }
    const saved = note.bodyField
    note.bodyField = 'code'
    try {
      expect(objectBacklinkField('note')).toBe('code')
    } finally {
      note.bodyField = saved
    }
  })
})

describe('object link indexing', () => {
  it('indexes note body links incrementally on upsert', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'note', noteRecord({
      id: 'note_links',
      body: 'Refs [Task](poutine://object/task_one) and [Project](poutine://object/project_alpha).',
    }), 'note/note_links.md')

    expect(queryObjectLinksFrom(db, 'note_links')).toEqual([
      { fromKind: 'note', fromId: 'note_links', toId: 'project_alpha', bodyLine: 0 },
      { fromKind: 'note', fromId: 'note_links', toId: 'task_one', bodyLine: 0 },
    ])
    expect(queryObjectLinksTo(db, 'task_one')).toEqual([
      { fromKind: 'note', fromId: 'note_links', toId: 'task_one', bodyLine: 0 },
    ])
  })

  it('replaces links when a body is edited and reindexed', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'note', noteRecord({ id: 'note_edit', body: '[a](poutine://object/task_one)' }), 'note/note_edit.md')
    upsertReadModelRows(db, 'note', noteRecord({ id: 'note_edit', body: '[b](poutine://object/task_two)' }), 'note/note_edit.md')

    expect(queryObjectLinksTo(db, 'task_one')).toEqual([])
    expect(queryObjectLinksTo(db, 'task_two')).toEqual([
      { fromKind: 'note', fromId: 'note_edit', toId: 'task_two', bodyLine: 0 },
    ])
  })

  it('clears links when the linking object is deleted', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'note', noteRecord({ id: 'note_gone', body: '[a](poutine://object/task_one)' }), 'note/note_gone.md')
    deleteReadModelRows(db, 'note', { id: 'note_gone' })

    expect(queryObjectLinksFrom(db, 'note_gone')).toEqual([])
    expect(queryObjectLinksTo(db, 'task_one')).toEqual([])
  })

  it('indexes report body links', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'report', {
      id: 'report_weekly',
      title: 'Weekly report',
      body: 'Progress on [Task](poutine://object/task_one).',
      routineId: '',
      generatedAt: '2026-06-27T10:00:00.000Z',
      status: 'complete',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:00:00.000Z',
      pinned: false,
      archived: false,
    }, 'report/report_weekly.md')

    expect(queryObjectLinksTo(db, 'task_one')).toEqual([
      { fromKind: 'report', fromId: 'report_weekly', toId: 'task_one', bodyLine: 0 },
    ])
  })

  it('indexes a parent field and a note body link to the same task, ordered by from id', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'task', taskRecord({ id: 'task_child', parentTaskId: 'task_shared' }), 'task/task_child.toml')
    upsertReadModelRows(db, 'note', noteRecord({ id: 'note_alink', body: 'See [Task](poutine://object/task_shared).' }), 'note/note_alink.md')

    expect(queryObjectLinksTo(db, 'task_shared')).toEqual([
      { fromKind: 'note', fromId: 'note_alink', toId: 'task_shared', bodyLine: 0 },
      { fromKind: 'task', fromId: 'task_child', toId: 'task_shared', bodyLine: null },
    ])
  })

  it('does not index links for kinds without a body field', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'task', taskRecord({ id: 'task_plain' }), 'task/task_plain.toml')
    expect(queryObjectLinksFrom(db, 'task_plain')).toEqual([])
  })

  it('stores the first body or description line, and leaves a field reference unmarked', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha', description: 'Line\nSee [Task](poutine://object/task_one).' }), 'project/project_alpha.toml')
    upsertReadModelRows(db, 'team', teamRecord({ id: 'team_one', description: 'Owns [Task](poutine://object/task_two).' }), 'team/team_one.toml')
    upsertReadModelRows(db, 'source', sourceRecord({ id: 'source_one', readableText: 'Quoted [Task](poutine://object/task_three).' }), 'source/source_one.md')
    upsertReadModelRows(db, 'study', studyRecord({ id: 'study_one', notebook: 'See [Task](poutine://object/task_four).' }), 'study/study_one.md')
    upsertReadModelRows(db, 'transcript', transcriptRecord({ id: 'transcript_one', transcript: 'Said [Task](poutine://object/task_five).' }), 'transcript/transcript_one.toml')
    upsertReadModelRows(db, 'note', noteRecord({ id: 'note_field', taskId: 'task_one', body: 'No link' }), 'note/note_field.md')
    upsertReadModelRows(db, 'note', noteRecord({ id: 'note_check', body: '- [ ] [Buy milk](poutine://object/task_milk)' }), 'note/note_check.md')

    expect(queryObjectLinksTo(db, 'task_one')).toEqual([
      { fromKind: 'note', fromId: 'note_field', toId: 'task_one', bodyLine: null },
      { fromKind: 'project', fromId: 'project_alpha', toId: 'task_one', bodyLine: 1 },
    ])
    expect(queryObjectLinksTo(db, 'task_two')).toEqual([
      { fromKind: 'team', fromId: 'team_one', toId: 'task_two', bodyLine: 0 },
    ])
    expect(queryObjectLinksFrom(db, 'source_one')).toEqual([
      { fromKind: 'source', fromId: 'source_one', toId: 'task_three', bodyLine: 0 },
    ])
    expect(queryObjectLinksFrom(db, 'study_one')).toEqual([
      { fromKind: 'study', fromId: 'study_one', toId: 'task_four', bodyLine: 0 },
    ])
    expect(queryObjectLinksFrom(db, 'transcript_one')).toEqual([
      { fromKind: 'transcript', fromId: 'transcript_one', toId: 'task_five', bodyLine: 0 },
    ])
    expect(queryNoteBacklinks(db, 'task_one')).toEqual([])
    expect(queryNoteBacklinks(db, 'task_milk')).toEqual([
      { noteId: 'note_check', title: expect.stringContaining('Buy milk'), lineIndex: 0 },
    ])
    expect(objectLinkSourceField('note')).toBe('body')
    expect(objectLinkSourceField('project')).toBeUndefined()
    expect(objectBacklinkField('project')).toBe('description')
  })
})
