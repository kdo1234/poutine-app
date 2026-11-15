// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  bundledReadModelObjectListKinds,
  defaultCardListFilters,
  defaultLearnpackListFilters,
  defaultLearndayListFilters,
  defaultNoteListFilters,
  defaultObjectListFilters,
  defaultPaperListFilters,
  defaultPeopleListFilters,
  defaultProjectListFilters,
  defaultReportListFilters,
  defaultRoutineListFilters,
  defaultSourceListFilters,
  defaultStudyListFilters,
  defaultTeamListFilters,
  defaultTranscriptListFilters,
  type ObjectListFiltersByKind,
} from '../domain/objectListConfig'
import { defaultTaskListFilters } from '../domain/taskListFilters'
import { kindMapFixture } from '../test/kindMapFixture'
import { bundledObjectReadModelListFilters, pagedObjectReadModelListRows } from './objectReadModelListBundles'

describe('objectReadModelListBundles', () => {
  it('selects bundled non-task object filters from the configured object filter map', () => {
    const filtersByKind = kindMapFixture<ObjectListFiltersByKind>((kind) => defaultObjectListFilters(kind), {
      task: { ...defaultTaskListFilters, status: 'done' },
      note: { ...defaultNoteListFilters, projectId: 'project_alpha' },
      person: { ...defaultPeopleListFilters, hasOpenTasks: 'yes' },
      project: { ...defaultProjectListFilters, pinned: 'yes' },
      transcript: { ...defaultTranscriptListFilters, projectId: 'project_beta' },
      paper: { ...defaultPaperListFilters, participantId: 'person_alpha' },
      source: { ...defaultSourceListFilters, archive: 'withArchived' },
      routine: { ...defaultRoutineListFilters, archive: 'withArchived' },
      report: { ...defaultReportListFilters, archive: 'withArchived' },
      card: { ...defaultCardListFilters, archive: 'withArchived' },
      study: { ...defaultStudyListFilters, archive: 'withArchived' },
      team: { ...defaultTeamListFilters, archive: 'withArchived' },
      learnday: { ...defaultLearndayListFilters, archive: 'withArchived' },
      learnpack: { ...defaultLearnpackListFilters, archive: 'withArchived' },
    })

    const bundledFilters = bundledObjectReadModelListFilters(filtersByKind)

    expect(Object.keys(bundledFilters)).toEqual([...bundledReadModelObjectListKinds])
    expect(bundledFilters).not.toHaveProperty('task')
    for (const kind of bundledReadModelObjectListKinds) {
      expect(bundledFilters[kind]).toBe(filtersByKind[kind])
    }
  })

  it('pagedObjectReadModelListRows returns only the asked kinds, keyed by kind', () => {
    const filtersByKind = bundledObjectReadModelListFilters(Object.fromEntries(
      bundledReadModelObjectListKinds.map((kind) => [kind, {}]),
    ) as unknown as ObjectListFiltersByKind)
    const searchValuesByKind = Object.fromEntries(bundledReadModelObjectListKinds.map((kind) => [kind, ''])) as Parameters<typeof pagedObjectReadModelListRows>[1]['searchValuesByKind']
    const rows = pagedObjectReadModelListRows(null, { searchValuesByKind, filtersByKind, today: '2026-11-03' }, [
      { kind: 'note', limit: 5 },
      { kind: 'card', limit: 7 },
    ])

    expect(Object.keys(rows).sort()).toEqual(['card', 'note'])
    expect(rows).not.toHaveProperty('filteredNoteListRows')
  })
})
