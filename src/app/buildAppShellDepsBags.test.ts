import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { defaultGlobalSearchFilters, defaultObjectListFiltersByKind } from '../domain/objectListConfig'
import { buildListFilterControlsProps } from './buildAppShellDepsBags'

describe('buildAppShellDepsBags', () => {
  it('passes keyed object-list filters through to list filter controls', () => {
    const objectListFiltersByKind = defaultObjectListFiltersByKind()
    const setObjectListFiltersForKind = vi.fn()

    const props = buildListFilterControlsProps({
      listFilterPopover: null,
      setListFilterPopover: vi.fn(),
      objectListFiltersByKind,
      setObjectListFiltersForKind,
      scopedTaskFiltersByKey: {},
      setScopedTaskFiltersForKey: vi.fn(),
      globalSearchFilters: defaultGlobalSearchFilters,
      setGlobalSearchFilters: vi.fn(),
      relatedFilters: { get: vi.fn(), set: vi.fn() },
      listProjectOptions: ['project_alpha'],
      listPersonOptions: ['person_alpha'],
      listTaskOptions: ['task_alpha'],
      listTranscriptOptions: ['transcript_alpha'],
      listOptionsError: '',
      taskListProjectOptions: ['project_alpha'],
      taskListAssigneeOptions: ['person_alpha'],
      projectRecords: [recordWithDefaults('project', { id: 'project_alpha', name: 'Alpha', description: '', ownerId: '', members: [], pinned: false, archived: false, createdAt: '', updatedAt: '' })],
      personReferenceLabel: (id) => `Person ${id}`,
      tasks: [recordWithDefaults('task', { id: 'task_alpha', name: 'Task Alpha', status: 'open', dueDate: '', urgent: false, assignees: [], projectId: '', transcriptId: '', sourcePaperId: '', sourcePaperRowId: '', sourceQuoteText: '', parentTaskId: '', sequence: 0, pinned: false, archived: false, createdAt: '', updatedAt: '' })],
      transcriptRecords: [{ id: 'transcript_alpha', name: 'Transcript Alpha', date: '', transcript: '', projectId: '', participants: [], taskSuggestions: [], pinned: false, archived: false, createdAt: '', updatedAt: '' }],
      projectNameFor: (id) => `Project ${id}`,
    })

    expect(props.objectListFiltersByKind).toBe(objectListFiltersByKind)
    expect(props.setObjectListFiltersForKind).toBe(setObjectListFiltersForKind)
    expect(props.projectSelectLabel('project_alpha')).toBe('Alpha')
    expect(props.personLabel('person_alpha')).toBe('Person person_alpha')
    expect(props.taskSelectLabel('task_alpha')).toBe('Task Alpha')
    expect(props.transcriptSelectLabel('transcript_alpha')).toBe('Transcript Alpha')
    expect(props.taskListProjectLabel('project_alpha')).toBe('Project project_alpha')
  })
})
