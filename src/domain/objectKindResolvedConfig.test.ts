import { describe, expect, it } from 'vitest'
import { objectKindConfig } from './objectKindResolvedConfig'
import { isObjectKind, objectKindPeopleReferenceField, objectKindReferenceFields, objectKindRelatedSection, objectKinds } from './objectKindConfig'
import { objectKindPeopleFields, resolvePeopleFieldConfig } from './objectKindPeopleConfig'
import { objectKindRelatedSections } from './objectKindRelatedSections'
import { at } from '../test/at';

describe('objectKindResolvedConfig', () => {
  it('declares one runtime config for every object kind', () => {
    for (const kind of objectKinds) {
      const config = objectKindConfig(kind)
      expect(config.kind).toBe(kind)
      expect(config.displayTitle).toBeTypeOf('function')
      expect(Array.isArray(config.peopleFields)).toBe(true)
      expect(config).not.toHaveProperty('peopleFieldUi')
      expect(Array.isArray(config.relatedSections)).toBe(true)
      expect(config.peopleFields).toEqual(objectKindPeopleFields(kind))
    }
  })

  it('keeps people-field input names in the focused owner', () => {
    expect(Object.fromEntries(objectKinds.map((kind) => [
      kind,
      objectKindPeopleFields(kind).map((field) => field.inputDraftField),
    ]))).toEqual({
      source: [],
      routine: [],
      card: [],
      study: [],
      team: [],
      learnday: [],
      learnpack: [],
      report: [],
      note: ['peopleInput'],
      paper: [],
      person: [],
      project: ['participantInput'],
      task: ['assigneeInput'],
      transcript: ['participantInput'],
    })
  })


  it('keeps schema-owned person/reference field facts out of resolved object config', () => {
    expect(objectKindReferenceFields('note').map((field) => field.field)).toEqual(['taskId', 'projectId', 'transcriptId', 'sourceId', 'sourcePaperId'])
    expect(objectKindReferenceFields('transcript').map((field) => field.field)).toEqual(['projectId', 'taskId'])

    for (const kind of objectKinds) {
      for (const fieldConfig of objectKindConfig(kind).peopleFields) {
        expect(objectKindPeopleReferenceField(kind, fieldConfig.field)).toBeTruthy()
        expect(fieldConfig).not.toHaveProperty('label')
        expect(fieldConfig).not.toHaveProperty('read')
        expect(fieldConfig).not.toHaveProperty('dictationIdFor')
        expect(fieldConfig).not.toHaveProperty('refKind')
        expect(fieldConfig).not.toHaveProperty('listLabel')
        expect(fieldConfig).not.toHaveProperty('emptyLabel')
        expect(fieldConfig).not.toHaveProperty('dictationLabel')
        expect(fieldConfig).not.toHaveProperty('removeLabel')
        expect(fieldConfig).not.toHaveProperty('addButtonLabel')
      }
      expect(objectKindConfig(kind)).not.toHaveProperty('referenceFields')
    }
  })

  it('derives people-array UI labels from object kind and schema field labels', () => {
    expect(resolvePeopleFieldConfig('task', at(objectKindConfig('task').peopleFields, 0))).toMatchObject({
      field: 'assignees',
      dictationEntrySuffix: 'assignee-entry',
      emptyLabel: 'Assignees',
      dictationLabel: 'task assignee',
    })
    expect(resolvePeopleFieldConfig('project', at(objectKindConfig('project').peopleFields, 0))).toMatchObject({
      field: 'members',
      dictationEntrySuffix: 'participant-entry',
      emptyLabel: 'Members',
      dictationLabel: 'project member',
    })
    expect(resolvePeopleFieldConfig('note', at(objectKindConfig('note').peopleFields, 0))).toMatchObject({
      field: 'people',
      dictationEntrySuffix: 'people-entry',
      emptyLabel: 'People',
      dictationLabel: 'note person',
    })
    expect(resolvePeopleFieldConfig('transcript', at(objectKindConfig('transcript').peopleFields, 0))).toMatchObject({
      dictationEntrySuffix: 'participant-entry',
    })
    expect(objectKindConfig('person').peopleFields).toEqual([])
    expect(objectKindConfig('source').peopleFields).toEqual([])
  })

  it('keeps related-section order in the related-section owner while deriving mechanical labels', () => {
    expect(objectKindConfig('task').relatedSections).toEqual(objectKindRelatedSections('task'))
    expect(objectKindConfig('person').relatedSections).toEqual(objectKindRelatedSections('person'))
    expect(objectKindConfig('task').relatedSections).toEqual([
      objectKindRelatedSection('task', { heading: 'Subtasks' }),
      objectKindRelatedSection('note', { heading: 'Notes about this task' }),
      objectKindRelatedSection('transcript'),
      objectKindRelatedSection('source'),
    ])
    expect(objectKindConfig('person').relatedSections).toEqual([
      objectKindRelatedSection('project'),
      objectKindRelatedSection('task'),
      objectKindRelatedSection('note'),
      objectKindRelatedSection('transcript'),
      objectKindRelatedSection('source'),
    ])
    // From kinds/project.kind.toml. The panel adds the count (Subprojects (n)) when the list has answered (A6).
    expect(objectKindConfig('project').relatedSections).toEqual([
      objectKindRelatedSection('project', { heading: 'Subprojects' }),
      objectKindRelatedSection('task'),
      objectKindRelatedSection('note'),
      objectKindRelatedSection('transcript'),
      objectKindRelatedSection('source'),
    ])
    expect(objectKindConfig('source').relatedSections).toEqual([
      objectKindRelatedSection('note'),
      objectKindRelatedSection('task'),
    ])
    expect(objectKindConfig('note').relatedSections).toEqual([])
  })

  it('treats object kinds as kinds and a chat as not one', () => {
    expect(isObjectKind('task')).toBe(true)
    expect(isObjectKind('chat')).toBe(false)
  })
})
