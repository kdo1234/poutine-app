import { describe, expect, it } from 'vitest'
import { testReadModelView } from '../test/readModelTestClient'
import { defaultTranscriptListFilters } from '../domain/objectListConfig'
import { readModelQueryListRowsSpy, readModelQuerySource, testVaultReadModelOf } from '../test/readModelTestUtils'
import { transcriptRecordFixture } from '../test/recordFixtures'
import { objectRecordForIdFromReadModel } from './readModelListRows'
import { queryTranscriptReadModelRows } from './transcriptReadModelRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('transcript read-model row adapter', () => {
  it('returns empty-with-error when the transcript read model is unavailable', () => {
    const result = queryTranscriptReadModelRows(null, { today: '2026-06-27', limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates transcript filters, search, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    queryTranscriptReadModelRows(readModelQuerySource(queryListRows), {
      search: 'roadmap',
      filters: {
        ...defaultTranscriptListFilters,
        projectId: 'project_alpha',
        participantId: 'person_riley',
        sort: 'recorded',
        direction: 'asc',
      },
      today: '2026-06-27',
      limit: 25,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'transcript',
      search: 'roadmap',
      filters: expect.objectContaining({
        archive: 'active',
        projectId: 'project_alpha',
        participantId: 'person_riley',
        today: '2026-06-27',
      }),
      sort: [{ field: 'date', direction: 'asc' }],
      page: { limit: 25, offset: 50 },
    })
  })

  it('uses targeted SQL transcript rows for persisted transcript panel fallbacks (a real read model)', async () => {
    const index = testReadModelView(await testVaultReadModelOf([
      transcriptRecordFixture({ id: 'transcript_current', name: 'Indexed transcript', date: '2026-06-27', projectId: 'project_indexed', taskId: 'task_indexed', participants: ['person_alex'], transcript: 'Full indexed transcript', pinned: true, archived: true }),
      transcriptRecordFixture({ id: 'transcript_other', name: 'Other' }),
    ]))

    expect(objectRecordForIdFromReadModel(index, { kind: 'transcript', id: 'transcript_current', today: '2026-06-27' })).toMatchObject({
      id: 'transcript_current',
      name: 'Indexed transcript',
      date: '2026-06-27',
      projectId: 'project_indexed',
      taskId: 'task_indexed',
      participants: ['person_alex'],
      transcript: 'Full indexed transcript',
      taskSuggestions: [],
      pinned: true,
      archived: true,
    })
    expect(objectRecordForIdFromReadModel(index, { kind: 'transcript', id: 'transcript_missing', today: '2026-06-27' })).toBeNull()
  })
})
