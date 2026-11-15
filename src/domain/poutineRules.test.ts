import fs from 'node:fs'
import { taskMatchesListFiltersOracle } from '../test/taskListFilterOracle'
import path from 'node:path'
import { kindPreviews } from './kindData'
import { describe, expect, it } from 'vitest'
import { objectSchemas } from './objectSchemas'
import type { ObjectSchema } from './objectSchemas'
import {
  applyGeneratedSaveTransforms,
  generatedObjectActionState,
  generatedPlatformCapabilities,
  generatedPreviewItems,
  generatedRuleDefinitions,
  generatedNavigationRegistry,
  generatedSidebarContextMenuRules,
  generatedSidebarItems,
} from './poutineRules'
import { at } from '../test/at';

const repoRoot = process.cwd()

describe('generated Poutine rules shadow layer', () => {
  it('matches task list filter fixtures without replacing runtime task filters', () => {
    const fixtures = readFixture<Array<{
      task: Record<string, unknown>
      filters: { status: 'all' | 'notDone' | 'new' | 'open' | 'done'; priority: 'all' | 'urgent'; due: 'all' | 'overdue' | 'today' | 'upcoming' | 'none' }
      today: string
      expected: boolean
    }>>('task-list.json')

    for (const fixture of fixtures) {
      expect(taskMatchesListFiltersOracle(fixture.task, fixture.filters, fixture.today)).toBe(fixture.expected)
    }
  })

  it('applies generated task save transform fixtures', () => {
    const fixtures = readFixture<Array<{
      record: Record<string, unknown>
      context: { today: string; currentUserId: string }
      expected: Record<string, unknown>
    }>>('task-save-transforms.json')

    for (const fixture of fixtures) {
      expect(applyGeneratedSaveTransforms('task', fixture.record, fixture.context)).toEqual(fixture.expected)
    }
  })

  it('evaluates generated object action and preview predicates', () => {
    expect(generatedObjectActionState('delete', {
      record: { id: 'task_one' },
      canDelete: false,
      capabilities: { chat: true },
    })).toEqual({ show: true, enabled: false })
    expect(generatedObjectActionState('chat', {
      record: { id: 'task_one' },
      capabilities: { chat: true },
    })).toEqual({ show: true, enabled: true })
    expect(generatedPreviewItems('task', {
      status: 'open',
      urgent: true,
      dueDate: '2026-05-25',
      assignees: ['person_alex'],
      projectId: 'project_one',
    })).toEqual(['status', 'dueDate', 'urgent', 'assignees', 'project'])
  })

  it('only reads schema fields of the kind in preview-metadata predicates', () => {
    const previewYaml = { preview: kindPreviews() } as {
      preview: Record<string, { items?: Array<{ id: string; when?: string }> }>
    }
    const unknown: string[] = []
    for (const [kind, config] of Object.entries(previewYaml.preview)) {
      const schema = objectSchemas[kind as keyof typeof objectSchemas] as ObjectSchema | undefined
      if (!schema) continue
      const keys = new Set(schema.fields.map((field) => field.key))
      for (const item of config.items ?? []) {
        for (const match of (item.when ?? '').matchAll(/\brecord\.([A-Za-z0-9_]+)/gu)) {
          const field = at(match, 1)
          if (!keys.has(field)) unknown.push(`${kind}.${item.id}: record.${field}`)
        }
      }
    }
    expect(unknown).toEqual([])
  })

  it('shows the project participants preview item when the project has members', () => {
    expect(generatedPreviewItems('project', { members: ['person_alex'], ownerId: '', parentProjectId: '' })).toContain('participants')
    expect(generatedPreviewItems('project', { members: [], ownerId: '', parentProjectId: '' })).not.toContain('participants')
  })

  it('exposes generated platform capabilities', () => {
    expect(generatedPlatformCapabilities('iphone')).toEqual(expect.objectContaining({
      supportsMultiplePanelGroups: false,
    }))
    expect(generatedPlatformCapabilities('ipad')).toEqual(expect.objectContaining({
      supportsMultiplePanelGroups: true,
      canEditPaperInk: true,
    }))
  })

  it('defines valid sidebar registry actions and create affordances', () => {
    const knownActions = new Set<string>()
    for (const item of Object.values(generatedNavigationRegistry.objects)) {
      knownActions.add(item.navigation.listAction)
      if (item.navigation.newAction) knownActions.add(item.navigation.newAction)
    }
    for (const item of Object.values(generatedNavigationRegistry.utilities)) knownActions.add(item.navigation.action)

    for (const item of generatedSidebarItems) {
      expect(knownActions.has(item.actionId)).toBe(true)
      if (item.kind === 'objectList' && !['calendar', 'search'].includes(item.section)) {
        expect(item.newActionId).toBeTruthy()
        expect(knownActions.has(item.newActionId ?? '')).toBe(true)
      }
    }

    expect(generatedSidebarContextMenuRules.objectList.unopened.map((item) => item.action)).toEqual(['open.newGroup', 'open.sameGroup', 'open.replace'])
    expect(generatedSidebarContextMenuRules.objectList.opened.map((item) => item.label)).toEqual([
      'Focus open tab',
      'Open new instance in new group',
      'Open new instance in same group',
    ])
  })

  it('generates object panel related section metadata', () => {
    expect(at(generatedRuleDefinitions.objectPanels, 'person').relatedSections.map((section: { id: string }) => section.id)).toEqual(['projects', 'tasks', 'notes', 'transcripts', 'sources'])
    expect(at(generatedRuleDefinitions.objectPanels, 'task').relatedSections).toContainEqual({
      id: 'tasks',
      title: 'Subtasks',
      objectType: 'task',
    })
    expect(at(generatedRuleDefinitions.objectPanels, 'note').relatedSections).toEqual([])
  })
})

function readFixture<T>(filename: string): T {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'shared/poutine-rules/fixtures', filename), 'utf8')) as T
}
