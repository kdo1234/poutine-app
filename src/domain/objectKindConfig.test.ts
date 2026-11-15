import { describe, expect, it } from 'vitest'
import { objectSchemas } from './objectSchemas'
import {
  isObjectKind,
  objectKindDisplayName,
  objectKindDisplayNameForNewAction,
  objectKindForNewAction,
  objectKindPeopleReferenceField,
  objectKindPeopleReferenceFields,
  objectKindReferenceFields,
  objectKindRelatedSection,
  objectKindSchemaConfig,
  objectKindSchemaConfigs,
  objectKindIdPrefixes,
  objectKindUiLabel,
  objectKinds,
} from './objectKindConfig'

describe('objectKindConfig', () => {
  it('derives object kind iteration and schema facts from objectSchemas', () => {
    expect(objectKinds).toEqual(Object.keys(objectSchemas))

    for (const schema of Object.values(objectSchemas)) {
      const idField = schema.fields.find((field) => field.key === 'id')
      expect(objectKindSchemaConfig(schema.kind)).toMatchObject({
        kind: schema.kind,
        tableName: schema.tableName,
        vaultDirectory: schema.vaultDirectory,
        fileExtension: schema.fileExtension,
        displayField: schema.displayField,
        idPrefix: idField?.idPrefix,
      })
    }

    expect(Object.keys(objectKindSchemaConfigs)).toEqual(Object.keys(objectSchemas))
  })

  it('recognizes only configured object kinds', () => {
    expect(isObjectKind('task')).toBe(true)
    expect(isObjectKind('paper')).toBe(true)
    expect(isObjectKind('chat')).toBe(false)
    expect(isObjectKind('page')).toBe(false)
  })

  it('derives new-action object kinds and display names mechanically', () => {
    expect(objectKindForNewAction('new.task')).toBe('task')
    expect(objectKindForNewAction('new.paper')).toBe('paper')
    expect(objectKindForNewAction('new.chat')).toBeNull()
    expect(objectKindDisplayName('person')).toBe('Person')
    expect(objectKindDisplayName('project')).toBe('Project')
    expect(objectKindDisplayName('transcript')).toBe('Transcript')
    expect(objectKindUiLabel('paper')).toBe('Paper')
    expect(objectKindUiLabel('task')).toBe('Task')
    expect(objectKindDisplayNameForNewAction('new.person')).toBe('Person')
    expect(objectKindDisplayNameForNewAction('new.chat')).toBe('Chat')
  })

  it('derives ID prefixes from schema id fields', () => {
    expect(objectKindIdPrefixes('person')).toEqual(['person_'])
    expect(objectKindIdPrefixes('project')).toEqual(['project_'])
    expect(objectKindIdPrefixes('transcript')).toEqual(['transcript_'])
    expect(objectKindIdPrefixes('note')).toEqual(['note_'])
    expect(objectKindIdPrefixes(undefined)).toEqual([])
    for (const kind of objectKinds) {
      expect(objectKindIdPrefixes(kind)).toEqual([`${objectKindSchemaConfig(kind).idPrefix}_`])
    }
  })

  it('derives related-section display labels from the related object kind', () => {
    expect(objectKindRelatedSection('task')).toEqual({
      relatedKind: 'task',
      heading: 'Tasks',
      filterLabel: 'Filter tasks',
    })
    expect(objectKindRelatedSection('transcript')).toEqual({
      relatedKind: 'transcript',
      heading: 'Transcripts',
      filterLabel: 'Filter transcripts',
    })
    expect(objectKindRelatedSection('task', { heading: 'Subtasks' })).toEqual({
      relatedKind: 'task',
      heading: 'Subtasks',
      filterLabel: 'Filter subtasks',
    })
  })

  it('derives reference fields from schema metadata', () => {
    expect(objectKindReferenceFields('task').map(({ field, refKind, label }) => ({ field, refKind, label }))).toEqual([
      { field: 'projectId', refKind: 'project', label: 'Project' },
      { field: 'parentTaskId', refKind: 'task', label: 'Parent task' },
      { field: 'transcriptId', refKind: 'transcript', label: 'Transcript' },
      { field: 'sourceId', refKind: 'source', label: 'Source' },
      { field: 'sourcePaperId', refKind: 'paper', label: 'Source paper' },
      { field: 'recurrenceSourceId', refKind: 'task', label: 'Recurrence source' },
    ])
    expect(objectKindReferenceFields('project').map(({ field, refKind, label }) => ({ field, refKind, label }))).toContainEqual(
      { field: 'ownerId', refKind: 'person', label: 'Owner' },
    )
  })

  it('derives people-array fields from person reference-list schema fields', () => {
    expect(objectKindPeopleReferenceFields('task').map(({ field, refKind, label }) => ({ field, refKind, label }))).toEqual([
      { field: 'assignees', refKind: 'person', label: 'Assignees' },
    ])
    expect(objectKindPeopleReferenceField('project', 'members')?.label).toBe('Members')
    expect(objectKindPeopleReferenceField('source', 'members')).toBeUndefined()
  })
})
