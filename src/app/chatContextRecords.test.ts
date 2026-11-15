// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import { personRecordFixture, projectRecordFixture } from '../test/recordFixtures'
import { chatContextRecordFor } from './chatContextRecords'

describe('chat context records', () => {
  it('prefers the loaded object and falls back to a single-object read-model lookup', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [projectRecordFixture({ id: 'project_unloaded', name: 'Unloaded' }), personRecordFixture({ id: 'person_ana', firstName: 'Ana', lastName: 'Saved' })] })
    const view = testReadModelView(index)
    const loadedAna = personRecordFixture({ id: 'person_ana', firstName: 'Ana', lastName: 'Edited' })

    expect(chatContextRecordFor('project', 'project_unloaded', new Map(), view)).toEqual(expect.objectContaining({ id: 'project_unloaded', name: 'Unloaded' }))
    expect(chatContextRecordFor('person', 'person_ana', new Map([[loadedAna.id, loadedAna]]), view)?.lastName).toBe('Edited')
    expect(chatContextRecordFor('project', 'project_missing', new Map(), view)).toBeUndefined()
    expect(chatContextRecordFor('project', '', new Map(), view)).toBeUndefined()
    expect(chatContextRecordFor('project', 'project_unloaded', new Map(), null)).toBeUndefined()
    // Not answered yet: nothing (the slot shows once the row arrives).
    expect(chatContextRecordFor('project', 'project_unloaded', new Map(), fakeReadModelView({}))).toBeUndefined()
  })
})
