import { describe, expect, it } from 'vitest'
import { objectActionDefinition, objectPanelDefinition, objectUiDefinition } from './objectPanelDefinitions'
import type { ObjectKind } from './types'

const OBJECT_KINDS: ObjectKind[] = ['task', 'person', 'project', 'note', 'transcript', 'paper', 'source']

describe('object panel definitions', () => {
  it('uses one canonical action-bar baseline with task-specific task actions', () => {
    const common = ['pin', 'archive', 'id', 'copyLink', 'undoField', 'history', 'chat', 'raw', 'delete']
    expect(objectPanelDefinition('task').actionIds).toEqual(['pin', 'archive', 'id', 'copyLink', 'undoField', 'snoozeTomorrow', 'history', 'chat', 'clone', 'raw', 'delete'])
    // Clone shows only on tasks and notes.
    expect(objectPanelDefinition('note').actionIds).toEqual(common.flatMap((id) => (id === 'raw' ? ['clone', id] : [id])))
    for (const kind of OBJECT_KINDS.filter((item) => item !== 'task' && item !== 'note')) {
      expect(objectPanelDefinition(kind).actionIds).toEqual(common)
    }
  })

  it('derives panel fields and actions from generated schema and action metadata', () => {
    const person = objectPanelDefinition('person')

    expect(person.label).toBe('Person')
    expect(person.pluralLabel).toBe('People')
    expect(person.icon).toBe('user')
    expect(person.displayField).toBe('firstName')
    expect(person.fields.map((field) => field.key)).toEqual(['firstName', 'lastName', 'favorite', 'emails'])
    expect(person.actionIds).toEqual(['pin', 'archive', 'id', 'copyLink', 'undoField', 'history', 'chat', 'raw', 'delete'])
    expect(person.sections.map((section) => section.id)).toEqual(['projects', 'tasks', 'notes', 'transcripts', 'sources'])
  })

  it('exposes project favorite as a normal editable project field', () => {
    const project = objectPanelDefinition('project')

    expect(project.fields.map((field) => field.key)).toEqual(['name', 'description', 'favorite', 'ownerId', 'members', 'parentProjectId'])
  })

  it('exposes one object UI definition for panel, preview, and navigation decisions', () => {
    const task = objectUiDefinition('task')

    expect(task.panel).toEqual(expect.objectContaining({
      titleField: 'name',
      bodyRole: 'form',
      actions: task.actionIds,
    }))
    expect(task.panel.fieldGroups).toEqual([{
      id: 'main',
      label: 'Main',
      fieldKeys: task.fields.map((field) => field.key),
    }])
    expect(task.panel.relatedSections.map((section) => section.id)).toEqual(['tasks', 'notes', 'in-notes', 'transcripts', 'sources'])
    expect(task.preview).toEqual(expect.objectContaining({
      titleField: 'name',
      metadata: expect.arrayContaining([
        expect.objectContaining({ id: 'status' }),
        expect.objectContaining({ id: 'dueDate' }),
        expect.objectContaining({ id: 'assignees' }),
      ]),
    }))
    expect(task.navigation).toEqual({
      canOpenOnMac: true,
      canOpenOnIpad: true,
      canOpenOnIphone: true,
    })
  })

  it('keeps object action copy and grouping canonical', () => {
    expect(objectActionDefinition('id')).toEqual(expect.objectContaining({
      id: 'id',
      label: 'Copy ID',
      tooltip: 'Copy ID',
      icon: 'number',
      menuGroup: 'inspect',
      visibleWhen: "record.id != ''",
      enabledWhen: "record.id != ''",
    }))
    expect(objectActionDefinition('delete')).toEqual(expect.objectContaining({
      label: 'Delete',
      menuGroup: 'danger',
    }))
    expect(objectActionDefinition('archive')).toEqual(expect.objectContaining({
      id: 'archive',
      label: 'Archive',
      tooltip: 'Archive',
      icon: 'archive',
      menuGroup: 'primary',
    }))
    expect(objectActionDefinition('snoozeTomorrow')).toEqual(expect.objectContaining({
      id: 'snoozeTomorrow',
      label: 'Snooze',
      tooltip: 'Snooze',
      icon: 'calendar-clock',
      menuGroup: 'primary',
    }))
  })

  it('keeps page definitions available while leaving page-specific rendering to callers', () => {
    const page = objectPanelDefinition('paper')

    // rows is panelHidden in paper.kind.toml (F8): the custom rows preview draws it, not the form field list
    expect(page.fields.map((field) => field.key)).toEqual(expect.arrayContaining(['name', 'date', 'layout']))
    expect(page.fields.map((field) => field.key)).not.toContain('rows')
    expect(page.sections.map((section) => section.objectType)).toEqual(['task', 'note'])
  })
})
