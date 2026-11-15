// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { testReadModelView } from '../test/readModelTestClient'
import { inboxProjectId } from '../domain/inboxProject'
import { projectRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { listProjectReferenceLabelResolver, listTaskReferenceLabelResolver, listTranscriptReferenceLabelResolver } from './listReferenceResolvers'

// 300 projects and tasks: more than any capped list held (READ-1 Known gap).
async function crowdIndex() {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({
    root: '',
    objects: [
      ...Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` })),
      ...Array.from({ length: 300 }, (_, position) => taskRecordFixture({ id: `task_t${position}`, name: `Task ${position}` })),
      transcriptRecordFixture({ id: 'transcript_standup', name: 'Standup', date: '2026-05-10' }),
    ],
  })
  return testReadModelView(index)
}

describe('listReferenceResolvers (one label owner: the whole-vault reference resolution)', () => {
  it('labels a project or task outside every loaded list from the read model', async () => {
    const index = await crowdIndex()
    expect(listProjectReferenceLabelResolver(index)('project_p299')).toBe('Project 299')
    expect(listTaskReferenceLabelResolver(index)('task_t299')).toBe('Task 299')
    expect(listTranscriptReferenceLabelResolver(index)('transcript_standup')).toMatch(/Standup$/u)
  })

  it('lets a loaded (unsaved) name answer first, knows the Inbox, and reads an unknown id as Missing', async () => {
    const index = await crowdIndex()
    const resolve = listProjectReferenceLabelResolver(index, [projectRecordFixture({ id: 'project_p1', name: 'Renamed here' })])
    expect(resolve('project_p1')).toBe('Renamed here')
    expect(resolve(inboxProjectId)).toBe('Inbox')
    expect(resolve('project_missing')).toBe('Missing')
    expect(listTaskReferenceLabelResolver(null, [taskRecordFixture({ id: 'task_draft', name: 'Draft' })])('task_draft')).toBe('Draft')
  })
})
