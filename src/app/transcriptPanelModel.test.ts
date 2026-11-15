// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { selectTranscriptPanelModel } from './transcriptPanelModel'
import { projectRecordFixture, taskRecordFixture, transcriptRecord } from '../test/recordFixtures'
import { readModelReferenceResolution, unavailableReferenceResolution } from '../test/referenceResolutionFixtures'

describe('transcript panel model', () => {
  it('reads the project and task ids the drafts hold, beyond any list cap; a typed name names nothing (KIND-3)', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => taskRecordFixture({ id: `task_t${position}`, name: `Task ${position}` }))
    const references = await readModelReferenceResolution([
      ...crowd,
      projectRecordFixture({ id: 'project_launch', name: 'Launch project' }),
      taskRecordFixture({ id: 'task_launch', name: 'Launch task' }),
    ])
    const record = transcriptRecord({ id: 'transcript_1', name: 'Transcript', date: '2026-06-27', participants: [], transcript: '', taskSuggestions: [], createdAt: '2026-06-27T10:00:00.000Z', updatedAt: '2026-06-27T10:05:00.000Z', pinned: false, archived: false, projectId: 'project_launch', taskId: 'task_launch' })

    const model = selectTranscriptPanelModel(record, { references, draftField: vi.fn((_id, _field, fallback) => fallback) })
    expect(model).toEqual({ projectValue: 'project_launch', linkedProjectId: 'project_launch', taskValue: 'task_launch', linkedTaskId: 'task_launch', referenceError: '' })
    expect(references.forKind('project').labelFor(model.linkedProjectId)).toBe('Launch project')

    const picked = selectTranscriptPanelModel(record, { references, draftField: <T,>(_id: string, field: string, fallback: T) => (field === 'taskId' ? 'task_t299' : fallback) as T })
    expect(picked.linkedTaskId).toBe('task_t299')
    const typed = selectTranscriptPanelModel(record, { references, draftField: <T,>(_id: string, field: string, fallback: T) => (field === 'taskId' ? 'Task 299' : fallback) as T })
    expect(typed).toMatchObject({ taskValue: 'Task 299', linkedTaskId: '' })
  })

  it('reports the unavailable read model and keeps the untouched project (STORE-4)', () => {
    const model = selectTranscriptPanelModel(transcriptRecord({ id: 'transcript_1', name: 'Transcript', date: '2026-06-27', participants: [], transcript: '', taskSuggestions: [], createdAt: '2026-06-27T10:00:00.000Z', updatedAt: '2026-06-27T10:05:00.000Z', pinned: false, archived: false, projectId: 'project_launch' }), {
      references: unavailableReferenceResolution(),
      draftField: vi.fn((_id, _field, fallback) => fallback),
    })

    expect(model.linkedProjectId).toBe('project_launch')
    expect(model.referenceError).toBe(readModelUnavailableMessage)
  })
})


