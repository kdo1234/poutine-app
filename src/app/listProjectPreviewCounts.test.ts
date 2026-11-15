// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { WorkspaceObject } from '../domain/types'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture, projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { projectListMetaItems, type ListMetaDeps } from './listMetaBuilders'
import { READ_MODEL_REFERENCE_LIST_LIMIT } from './readModelListRows'
import { testReadModelView } from '../test/readModelTestClient'

// More tasks than any capped reference list, so loaded-record counts would undercount.
const taskTotal = READ_MODEL_REFERENCE_LIST_LIMIT + 50

async function largeVaultIndex() {
  const index = await createSqliteIndex()
  const objects: WorkspaceObject[] = [
    personRecordFixture({ id: 'person_riley', firstName: 'Riley', lastName: 'Tan' }),
    personRecordFixture({ id: 'person_idle', firstName: 'Idle', lastName: 'Person' }),
    projectRecordFixture({ id: 'project_big', name: 'Big' }),
    projectRecordFixture({ id: 'project_empty', name: 'Empty' }),
    ...Array.from({ length: taskTotal }, (_, index) => taskRecordFixture({
      id: `task_${String(index + 1).padStart(8, '0')}`,
      name: `Task ${index + 1}`,
      projectId: 'project_big',
      assignees: ['person_riley'],
      sequence: index + 1,
    })),
    taskRecordFixture({ id: 'task_done', name: 'Done', status: 'done', projectId: 'project_empty', assignees: ['person_idle'], sequence: taskTotal + 1 }),
  ]
  index.indexWorkspace([], [], objects, '/vault')
  return index
}

describe('project preview counts come from the whole-vault read model', () => {
  it('previews project task counts from the project read-model row', async () => {
    const index = await largeVaultIndex()
    const deps: ListMetaDeps = {
      projectRecords: [],
      projectById: new Map(),
      tasks: [],
      vaultSettings: {},
      readModel: testReadModelView(index),
      personReferenceLabel: (value) => value,
      previewPersonNames: () => [],
      previewPersonRefs: () => [],
    }
    expect((projectListMetaItems('project_big', deps) ?? []).map((item) => item?.label)).toEqual([`${taskTotal} tasks`])
  })
})
