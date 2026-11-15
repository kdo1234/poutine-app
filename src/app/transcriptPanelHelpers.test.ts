// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { makeTranscriptPanelHelpers } from './transcriptPanelHelpers'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import { testReadModelReader, testReadModelView } from '../test/readModelTestClient'
import { projectRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'

describe('makeTranscriptPanelHelpers', () => {
  it('keeps a transcript\'s project and task on save when they are not loaded, and saves the ids the drafts hold (KIND-3)', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` }))
    const task = taskRecordFixture({ id: 'task_unloaded', name: 'Unloaded task' })
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [...crowd, task] })
    const record = transcriptRecordFixture({ id: 'transcript_one', projectId: 'project_p299', taskId: 'task_unloaded' })
    const drafts: Record<string, Record<string, unknown>> = {}
    const helpers = makeTranscriptPanelHelpers({
      transcriptRecords: [record],
      readModelView: testReadModelView(index),
      draftField: (key, field, fallback) => drafts[key]?.[field] ?? fallback,
      hasDraft: () => false,
    })

    expect(helpers.transcriptProjectDraftValue(record)).toBe('project_p299')
    expect(helpers.transcriptProjectIdFor(record)).toBe('project_p299')
    expect(helpers.transcriptTaskIdFor(record)).toBe('task_unloaded')
    drafts.transcript_one = { projectId: 'project_p7', participants: ['person_alex'] }
    expect(helpers.transcriptProjectIdFor(record)).toBe('project_p7')
    // Typed text that was never picked names no project.
    drafts.transcript_one = { projectId: 'Project 7' }
    expect(helpers.transcriptProjectIdFor(record)).toBe('')
    drafts.transcript_one = { projectId: 'project_p7' }
    // An event resolves the same draft through the client, over a view with no answers yet.
    const resolved = await resolveReadModelView(testReadModelReader(index), (view) => helpers.transcriptHelpersFor(view).transcriptTaskIdFor(record))
    expect(resolved).toBe('task_unloaded')
  })
})
