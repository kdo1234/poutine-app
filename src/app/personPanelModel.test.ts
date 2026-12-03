import { describe, expect, it, vi } from 'vitest'
import {
  personDraftFieldErrors,
  personDraftModel,
  personPanelFallbackRecord,
  personRecordFromSummary,
  personRelatedCreateAction,
  personRelatedFilterPatch,
  personRelatedFiltersByKind,
  personRelatedSectionModels,
  runPersonRelatedCreateAction,
} from './personPanelModel'
import type { PersonRecord } from '../domain/types'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture, transcriptRecordFixture, personRecord, sourceRecord } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { at } from '../test/at';

describe('personDraftModel', () => {
  it('derives first/last drafts, display name, objectId, and schema errors', () => {
    const personRecords: PersonRecord[] = [{
      id: 'person_alex_example',
      firstName: 'Alex',
      lastName: 'Example',
      favorite: true,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    }]

    const model = personDraftModel('Alex Example', {
      existingPerson: personRecords[0],
      draftField: vi.fn((key, field, fallback) => key === 'Alex Example' && field === 'firstName' ? 'Augusta' : fallback),
    })

    expect(model).toMatchObject({
      key: 'Alex Example',
      existingPerson: personRecords[0],
      firstName: 'Augusta',
      lastName: 'Example',
      favorite: true,
      displayName: 'Augusta Example',
      objectId: 'person_alex_example',
      fieldErrors: {},
    })
    expect(personDraftFieldErrors({ ...model, fieldErrors: { firstName: 'First name must not be empty.' } }, {
      shouldShowObjectFieldError: (_objectKey, fieldKey) => fieldKey === 'firstName',
    })).toEqual({ firstName: 'First name must not be empty.', lastName: '', favorite: '' })
  })

  it('uses SQL summary data as the persisted person panel fallback before full-object hydration', () => {
    const summary = {
      kind: 'person',
      id: 'person_alex',
      title: 'Alex Example',
      firstName: 'Alex',
      lastName: 'Example',
      favorite: true,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:10:00.000Z',
      path: 'person/person_alex.toml',
      pinned: true,
      archived: false,
      fields: {},
    } as const

    expect(personRecordFromSummary(summary)).toMatchObject({
      id: 'person_alex',
      firstName: 'Alex',
      lastName: 'Example',
      favorite: true,
      pinned: true,
    })
    expect(personPanelFallbackRecord({
      personId: 'person_alex',
      persisted: true,
      summary,
      name: 'Ignored',
    })).toMatchObject({ id: 'person_alex', firstName: 'Alex', lastName: 'Example' })
    expect(personPanelFallbackRecord({
      personId: 'person_new',
      persisted: false,
      summary: null,
      name: 'New Person',
    })).toBeUndefined()
  })
})

describe('personRelatedSectionModels', () => {
  it('uses person related section rules to query and dedupe indexed records', async () => {
    const index = await testVaultReadModelOf([
      projectRecordFixture({ id: 'project_plan', name: 'Launch plan', members: ['person_alex'] }),
      projectRecordFixture({ id: 'project_garden', name: 'Garden', members: ['person_alex'] }),
      projectRecordFixture({ id: 'project_away', name: 'Plan away', members: ['person_other'] }),
      taskRecordFixture({ id: 'task_open', name: 'Open question', assignees: ['person_alex'] }),
      taskRecordFixture({ id: 'task_shop', name: 'Shopping', assignees: ['person_alex'] }),
      taskRecordFixture({ id: 'task_away', name: 'Open elsewhere', assignees: ['person_other'] }),
      noteRecordFixture({ id: 'note_memo', body: 'First memo', people: ['person_alex'] }),
      noteRecordFixture({ id: 'note_shop', body: 'Shopping list', people: ['person_alex'] }),
      noteRecordFixture({ id: 'note_away', body: 'Other memo', people: ['person_other'] }),
      transcriptRecordFixture({ id: 'transcript_call', name: 'Client call', participants: ['person_alex'] }),
      transcriptRecordFixture({ id: 'transcript_stand', name: 'Standup', participants: ['person_alex'] }),
      transcriptRecordFixture({ id: 'transcript_away', name: 'Other call', participants: ['person_other'] }),
      sourceRecord({ id: 'source_sheet', name: 'Price sheet', mediaType: 'text', people: ['person_alex'] }),
      sourceRecord({ id: 'source_misc', name: 'Misc', mediaType: 'other', people: ['person_alex'] }),
      sourceRecord({ id: 'source_away', name: 'Sheet away', mediaType: 'image', people: ['person_other'] }),
    ])
    const readModel = testReadModelView(index)

    const models = personRelatedSectionModels({
      personId: 'person_alex',
      filterKey: 'person:person_alex',
      readModel,
      filtersByKind: {
        task: { 'person:person_alex': 'open' },
        note: { 'person:person_alex': 'memo' },
        project: { 'person:person_alex': 'plan' },
        transcript: { 'person:person_alex': 'call' },
        source: { 'person:person_alex': 'sheet' },
      },
      configs: [
        { relatedKind: 'project', heading: 'Projects', filterLabel: 'Filter projects' },
        { relatedKind: 'task', heading: 'Tasks', filterLabel: 'Filter tasks' },
        { relatedKind: 'note', heading: 'Notes', filterLabel: 'Filter notes' },
        { relatedKind: 'transcript', heading: 'Transcripts', filterLabel: 'Filter transcripts' },
        { relatedKind: 'source', heading: 'Sources', filterLabel: 'Filter sources' },
      ],
    })

    expect(models.map((model) => [model.relatedKind, model.filterValue, model.records.map((record) => record.id), model.total])).toEqual([
      ['project', 'plan', ['project_plan'], 2],
      ['task', 'open', ['task_open'], 2],
      ['note', 'memo', ['note_memo'], 2],
      ['transcript', 'call', ['transcript_call'], 2],
      ['source', 'sheet', ['source_sheet'], 2],
    ])
    expect(models.find((model) => model.relatedKind === 'task')?.taskRows?.map((row) => row.id)).toEqual(['task_open'])
    expect(at(models, 0).records[0]).toMatchObject({ id: 'project_plan', name: 'Launch plan' })
    expect(personRelatedFiltersByKind({
      getRelatedFilters: (_parentKind, relatedKind) => ({ 'person:person_alex': relatedKind }),
    }).project).toEqual({ 'person:person_alex': 'project' })
    // Keyed by the panel's person key, never a name: two same-name people never share a search.
    expect(personRelatedFilterPatch('person:person_alex', 'next')({ 'person:person_alex': 'old', 'person:person_grace': 'keep' })).toEqual({ 'person:person_alex': 'next', 'person:person_grace': 'keep' })
    expect(personRelatedCreateAction('task', personRecord({ id: 'person_alex', firstName: 'Alex', lastName: 'Example', favorite: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z' }))).toEqual({ type: 'crud', kind: 'task', options: { assignees: ['person_alex'] } })
    expect(personRelatedCreateAction('project', personRecord({ id: 'person_alex', firstName: 'Alex', lastName: 'Example', favorite: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z' }))).toEqual({ type: 'projectDraft', participantId: 'person_alex' })
  })

  it('executes related create actions through a shared action runner', () => {
    const createObject = vi.fn()
    const openNamedObjectDraft = vi.fn(() => 'project_prov_a')
    const patchDraft = vi.fn()

    runPersonRelatedCreateAction({ type: 'crud', kind: 'task', options: { assignees: ['person_alex'] } }, {
      createObject,
      openNamedObjectDraft,
      patchDraft,
    })
    runPersonRelatedCreateAction({ type: 'projectDraft', participantId: 'person_alex' }, {
      createObject,
      openNamedObjectDraft,
      patchDraft,
    })

    expect(createObject).toHaveBeenCalledWith('task', { assignees: ['person_alex'] })
    expect(openNamedObjectDraft).toHaveBeenCalledWith('project')
    // The new project's people draft holds the person's id (KIND-3).
    expect(patchDraft).toHaveBeenCalledWith('project_prov_a', 'members', ['person_alex'])
  })
})


