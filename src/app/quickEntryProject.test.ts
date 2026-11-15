import { recordWithDefaults } from '../domain/newRecord'
import { describe, expect, it } from 'vitest'
import { inboxProjectId } from '../domain/inboxProject'
import type { ProjectRecord } from '../domain/types'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { quickEntryProjectLabel, quickEntryProjectSearch } from './quickEntryProject'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { testReadModelView } from '../test/readModelTestClient'
import { at } from '../test/at'

const records: ProjectRecord[] = [recordWithDefaults('project', {
  id: 'project_alpha',
  name: 'Project Alpha',
  createdAt: '2026-07-04T00:00:00.000Z',
  updatedAt: '2026-07-04T00:00:00.000Z',
  pinned: false,
  archived: false,
  description: '',
  members: [],
})]

describe('quickEntryProject', () => {
  it('searches the read model for projects, with Inbox first when the vault does not hold it', async () => {
    const index = await testVaultReadModelOf(records)
    const search = quickEntryProjectSearch(testReadModelView(index))
    expect(search('', 10).map((project) => project.title)).toEqual(['Inbox', 'Project Alpha'])
    expect(search('alp', 10).map((project) => project.id)).toEqual(['project_alpha'])
    expect(search('inb', 10).map((project) => project.id)).toEqual([inboxProjectId])
  })

  it('labels the project id the field holds (KIND-3: the value is the id), Inbox first', () => {
    expect(quickEntryProjectLabel(null, inboxProjectId, records)).toBe('Inbox')
    expect(quickEntryProjectLabel(null, 'project_alpha', records)).toBe('Project Alpha')
  })

  it('labels a project that is not loaded over the whole vault (READ-1)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [{ ...at(records, 0), id: 'project_beta', name: 'Project Beta' }] })
    expect(quickEntryProjectLabel(testReadModelView(index), 'project_beta', records)).toBe('Project Beta')
  })
})
