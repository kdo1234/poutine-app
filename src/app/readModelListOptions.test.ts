// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fakeReadModelView } from '../test/readModelTestClient'
import { readModelUnavailableCopy } from '../services/readModel/readFailures'
import { readModelListOptionOutputs } from './readModelListOptions'

describe('readModelListOptions', () => {
  it('maps configured task and reference option outputs from read-model sources', () => {
    const tableIds = {
      project: ['project_alpha'],
      person: ['person_alex'],
      task: ['task_review'],
      transcript: ['transcript_demo'],
    } satisfies Record<string, string[]>

    const readModel = fakeReadModelView({
      listFilterOptions: ({ kind }) => (kind === 'task'
        ? { options: { projectIds: ['project_task'], assigneeIds: ['person_task'] } }
        : undefined) as never,
      objectIdsForKind: ({ kind }) => (kind in tableIds ? tableIds[kind as keyof typeof tableIds] : []),
    })

    expect(readModelListOptionOutputs(readModel)).toEqual({
      taskListProjectOptions: ['project_task'],
      taskListAssigneeOptions: ['person_task'],
      listProjectOptions: ['project_alpha'],
      listPersonOptions: ['person_alex'],
      listTaskOptions: ['task_review'],
      listTranscriptOptions: ['transcript_demo'],
      listOptionsError: '',
    })
  })

  it('reports a throwing per-kind read as unavailable, not as empty options', () => {
    const outputs = readModelListOptionOutputs(fakeReadModelView({
      objectIdsForKind: () => { throw new Error('broken index') },
    }))
    expect(outputs.listProjectOptions).toEqual([])
    expect(outputs.listOptionsError).toBe(readModelUnavailableCopy.failed)
  })
})
