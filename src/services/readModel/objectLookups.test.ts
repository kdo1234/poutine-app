import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import type { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { foldNameForComparison } from '../../domain/nameFolding'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { queryExistingObjectIds, queryMaxColumnValue, queryObjectIdsWithTitle, queryObjectTitleCandidates, queryObjectTitleMatches, titleCandidateLimit } from './objectLookups'

async function indexWith(objects: Parameters<Awaited<ReturnType<typeof createSqliteIndex>>['indexWorkspaceDelta']>[0]['objects']) {
  const index = nodeTestIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return index
}

describe('read-model object lookups', () => {
  it('finds objects by exact display title, case-insensitively, active only, excluding self', async () => {
    const index = await indexWith([
      projectRecordFixture({ id: 'project_launch', name: 'Launch' }),
      projectRecordFixture({ id: 'project_old_launch', name: 'launch ', archived: true }),
      projectRecordFixture({ id: 'project_launchpad', name: 'Launchpad' }),
      createBlankObjectRecord('team', { id: 'team_launch', name: 'LAUNCH' }),
    ])

    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', ' LAUNCH ')).toEqual(['project_launch'])
    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', 'launch', { archive: 'withArchived' })).toEqual(['project_launch', 'project_old_launch'])
    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', 'Launch', { excludeIds: ['project_launch'] })).toEqual([])
    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'team', 'launch')).toEqual(['team_launch'])
    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', '')).toEqual([])
  })

  it('folds title case with Unicode rules, the same way in SQL and in JS', async () => {
    const index = await indexWith([
      projectRecordFixture({ id: 'project_strasse', name: 'Straße' }),
      projectRecordFixture({ id: 'project_arger', name: 'Ärger' }),
      projectRecordFixture({ id: 'project_sigma', name: 'ΣΟΦΟΣ' }),
      projectRecordFixture({ id: 'project_cafe', name: 'Cafe\u0301' }),
    ])

    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', 'STRASSE')).toEqual(['project_strasse'])
    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', 'ärger')).toEqual(['project_arger'])
    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', 'σοφος')).toEqual(['project_sigma'])
    // Composed and decomposed spellings of one name are the same name.
    expect(queryObjectIdsWithTitle(testReadModelDb(index), 'project', 'CAF\u00c9')).toEqual(['project_cafe'])
    // The fold is a stored column (no SQL function): any engine reading the index answers the same.
    expect(index.db.get('SELECT "title_fold" FROM "project" WHERE "id" = ?', ['project_cafe'])?.title_fold).toBe(foldNameForComparison('Café'))
    for (const [stored, typed] of [['Straße', 'STRASSE'], ['Ärger', 'ärger'], ['ΣΟΦΟΣ', 'σοφος'], ['Cafe\u0301', 'CAF\u00c9']] as const) {
      expect(foldNameForComparison(stored)).toBe(foldNameForComparison(typed))
    }
  })

  it('reports which ids exist, archived included', async () => {
    const index = await indexWith([
      projectRecordFixture({ id: 'project_a', name: 'A' }),
      projectRecordFixture({ id: 'project_b', name: 'B', archived: true }),
    ])
    expect(queryExistingObjectIds(testReadModelDb(index), 'project', ['project_b', 'project_missing', 'project_a'])).toEqual(['project_a', 'project_b'])
  })

  it('computes MAX over a column within a context, excluding ids, null when empty', async () => {
    const index = await indexWith([
      taskRecordFixture({ id: 'task_a', projectId: 'project_x', sequence: 3 }),
      taskRecordFixture({ id: 'task_b', projectId: 'project_x', sequence: 9, archived: true }),
      taskRecordFixture({ id: 'task_c', projectId: 'project_y', sequence: 40 }),
      taskRecordFixture({ id: 'task_d', sequence: 5 }),
      noteRecordFixture({ id: 'note_a', taskId: 'task_a', sequence: 2 }),
    ])

    expect(queryMaxColumnValue(testReadModelDb(index), 'task', 'sequence', { projectId: 'project_x' })).toBe(9)
    expect(queryMaxColumnValue(testReadModelDb(index), 'task', 'sequence', { projectId: 'project_x' }, { excludeIds: ['task_b'] })).toBe(3)
    expect(queryMaxColumnValue(testReadModelDb(index), 'task', 'sequence', { projectId: '' })).toBe(5)
    expect(queryMaxColumnValue(testReadModelDb(index), 'task', 'sequence', { projectId: 'project_none' })).toBeNull()
    expect(queryMaxColumnValue(testReadModelDb(index), 'note', 'sequence', { taskId: 'task_a' })).toBe(2)
    expect(() => queryMaxColumnValue(testReadModelDb(index), 'task', 'sequence; drop table task', {})).toThrow(/no column/)
  })

  describe('title matches for fuzzy name matching (dictation)', () => {
    const newer = (count: number) => Array.from({ length: count }, (_, n) => projectRecordFixture({ id: `project_n${n}`, name: `Sprint ${n}`, updatedAt: '2026-09-01T00:00:00.000Z' }))
    const titles = (index: Awaited<ReturnType<typeof indexWith>>, query: string, kind: 'project' | 'note' | 'person' = 'project') => queryObjectTitleMatches(testReadModelDb(index), kind, query).map((candidate) => candidate.title)

    it('finds the oldest object by a misspelt name however many newer objects exist', async () => {
      const index = await indexWith([
        projectRecordFixture({ id: 'project_quasar', name: 'Quasar Migration', updatedAt: '2020-01-01T00:00:00.000Z' }),
        ...newer(1500),
      ])
      expect(titles(index, 'quasar migrashun')).toContain('Quasar Migration')
      expect(titles(index, 'QUASAR migration')).toContain('Quasar Migration')
      // The recents page cannot reach it: that is why name matching does not read it.
      expect(queryObjectTitleCandidates(testReadModelDb(index), 'project', { limit: 100000 }).map((candidate) => candidate.title)).not.toContain('Quasar Migration')
    })

    it('returns a bounded page, best sharers first, active objects only', async () => {
      const index = await indexWith([
        projectRecordFixture({ id: 'project_archived', name: 'Sprint Review', archived: true }),
        ...newer(500),
      ])
      const found = queryObjectTitleMatches(testReadModelDb(index), 'project', 'sprint 7')
      expect(found.length).toBe(titleCandidateLimit)
      expect(found.map((candidate) => candidate.id)).not.toContain('project_archived')
      expect(queryObjectTitleMatches(testReadModelDb(index), 'project', 'sprint 7', { limit: 5 })).toHaveLength(5)
    })

    it('answers a query under three characters only with an equal title, and nothing for blank or unrelated text', async () => {
      const index = await indexWith([projectRecordFixture({ id: 'project_ab', name: 'AB' }), projectRecordFixture({ id: 'project_abc', name: 'ABC' })])
      expect(titles(index, 'ab')).toEqual(['AB'])
      expect(titles(index, '  ')).toEqual([])
      expect(titles(index, 'zzzzzzzz')).toEqual([])
    })

    it('matches a kind whose title is built from other columns (a note\'s body, a person\'s name)', async () => {
      const index = await indexWith([
        noteRecordFixture({ id: 'note_standup', body: 'Standup notes for Tuesday' }),
        createBlankObjectRecord('person', { id: 'person_riley', firstName: 'Riley', lastName: 'Chen' }),
      ])
      expect(titles(index, 'standup notes', 'note')).toContain('Standup notes for Tuesday')
      expect(titles(index, 'rilie chen', 'person')).toContain('Riley Chen')
    })
  })
})
