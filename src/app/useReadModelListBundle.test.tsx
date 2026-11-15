import { describe, expect, it } from 'vitest'
import { projectRecordFixture } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { queryProjectReadModelRows } from './projectReadModelRows'
import { readModelListBundle } from './useReadModelListBundle'

describe('readModelListBundle', () => {
  it('uses the shared bundle path for list and search rows', async () => {
    const view = testReadModelView(await testVaultReadModelOf([
      projectRecordFixture({ id: 'project_sql', name: 'SQL Project' }),
      projectRecordFixture({ id: 'project_old', name: 'Old Project', archived: true }),
    ]))
    const input = {
      filters: {},
      today: '2026-06-27',
      limit: 25,
    }

    const bundle = readModelListBundle('project', queryProjectReadModelRows, view, input)
    const ids = bundle.listRows.map((row) => row.id)

    // The vault's Inbox project is active, so the list is not only the fixture project.
    expect(ids).toContain('project_sql')
    expect(ids).not.toContain('project_old')
    expect(bundle.searchRows.map((row) => row.id)).toEqual(ids)
    expect(bundle.listRows.find((row) => row.id === 'project_sql')).toMatchObject({ name: 'SQL Project' })
    expect(bundle.searchRows.find((row) => row.id === 'project_sql')).toMatchObject({
      kind: 'project',
      id: 'project_sql',
      title: 'SQL Project',
    })
  })
})
