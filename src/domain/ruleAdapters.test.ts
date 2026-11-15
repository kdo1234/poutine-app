import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { applyObjectSaveTransforms, getCreationContextDefaults, getGeneratedContextMenuActions, getGeneratedObjectActions, getGeneratedPlatformCapabilities, getGeneratedPreviewItems, previewItemAllowed } from './ruleAdapters'
import type { TaskRecord } from './types'

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_one',
    name: 'Review',
    status: 'open',
    assignees: [],
    urgent: false,
    createdAt: '2026-05-20T10:00:00.000Z',
    updatedAt: '2026-05-20T10:00:00.000Z',
    ...overrides,
  })
}

describe('generated rule adapters', () => {
  it('normalizes generated object action state for object action bars', () => {
    const actions = getGeneratedObjectActions('task', {
      record: { id: 'task_one', filePath: 'task/task_one.toml' },
      canDelete: false,
      capabilities: { chat: true, gitHistory: true, undoField: true },
      disabledReason: 'Delete is blocked.',
    })

    expect(actions.map((action) => action.id)).toEqual(['pin', 'archive', 'id', 'copyLink', 'undoField', 'snoozeTomorrow', 'history', 'chat', 'clone', 'raw', 'delete'])
    expect(actions.find((action) => action.id === 'delete')).toEqual(expect.objectContaining({
      show: true,
      enabled: false,
      disabledReason: 'Delete is blocked.',
      role: 'destructive',
    }))
    expect(actions.find((action) => action.id === 'history')).toEqual(expect.objectContaining({ show: true, enabled: true }))
    expect(actions.find((action) => action.id === 'undoField')).toEqual(expect.objectContaining({ show: true, enabled: true }))
  })

  it('declares the report Copy to note command in the report action bar, enabled by its capability', () => {
    const actions = (capabilities: Record<string, boolean>) => getGeneratedObjectActions('report', {
      record: { id: 'report_one', filePath: 'report/report_one.md' },
      canDelete: true,
      capabilities,
    })

    expect(actions({}).map((action) => action.id)).toEqual(['pin', 'archive', 'id', 'copyLink', 'undoField', 'copyToNote', 'openRoutine', 'compare', 'history', 'chat', 'raw', 'delete'])
    expect(actions({}).find((action) => action.id === 'copyToNote')).toEqual(expect.objectContaining({ label: 'Copy to note', icon: 'file-plus', show: true, enabled: false }))
    expect(actions({ copyToNote: true }).find((action) => action.id === 'copyToNote')).toEqual(expect.objectContaining({ enabled: true }))
    expect(getGeneratedObjectActions('note', { record: { id: 'note_one' }, capabilities: { copyToNote: true } }).map((action) => action.id)).not.toContain('copyToNote')
  })

  it('normalizes generated context menu actions', () => {
    expect(getGeneratedContextMenuActions('note', {
      record: { id: 'note_one' },
      canDelete: true,
      capabilities: { chat: true },
    }).map((action) => [action.id, action.show, action.enabled])).toEqual([
      ['open', true, true],
      ['copyLink', true, true],
      ['pin', true, true],
      ['archive', true, true],
      ['chat', true, true],
      ['merge', true, true],
      ['delete', true, true],
    ])
    expect(getGeneratedContextMenuActions('task', {
      record: { id: 'task_one' },
      canDelete: true,
      capabilities: { chat: true },
    }).map((action) => action.id)).toContain('snoozeTomorrow')
  })

  it('applies generated save transforms through the stable object interface', () => {
    expect(applyObjectSaveTransforms('task', task({ status: 'done', completedAt: undefined }), {
      today: '2026-05-25',
      currentUserId: 'person_alex',
    })).toEqual(expect.objectContaining({ completedAt: '2026-05-25' }))
  })

  it('leaves kinds without save transforms unchanged', () => {
    const note = recordWithDefaults('note', { id: 'note_one', body: 'Body', people: [], createdAt: '2026-05-20T10:00:00.000Z', updatedAt: '2026-05-20T10:00:00.000Z' })
    expect(applyObjectSaveTransforms('note', note, { today: '2026-05-25', currentUserId: 'person_alex' })).toBe(note)
  })

  it('returns generated preview item ids for records', () => {
    expect(getGeneratedPreviewItems('task', {
      id: 'task_one',
      status: 'open',
      urgent: true,
      dueDate: '2026-05-25',
      assignees: ['person_alex'],
      projectId: 'project_one',
      updatedAt: '2026-05-20T10:00:00.000Z',
    })).toEqual(['status', 'dueDate', 'updatedAt', 'urgent', 'assignees', 'project'])
  })

  it('hides a declared preview pill when its when fails and keeps an undeclared one (KIND-2)', () => {
    const project = { pinned: true, ownerId: '', parentProjectId: 'project_parent', members: [] as string[] }
    expect(previewItemAllowed('project', project, 'owner')).toBe(false)
    expect(previewItemAllowed('project', project, 'parentProject')).toBe(true)
    expect(previewItemAllowed('project', project, 'participants')).toBe(false)
    expect(previewItemAllowed('project', project, 'pinned')).toBe(true)
    expect(previewItemAllowed('note', { pinned: false, taskId: 'task_one', people: [], projectId: '', transcriptId: '' }, 'updated')).toBe(true)
    expect(previewItemAllowed('note', { pinned: false, taskId: '', people: ['person_a'], projectId: '', transcriptId: '' }, 'task')).toBe(false)
    expect(previewItemAllowed('note', { pinned: false, taskId: '', people: ['person_a'], projectId: '', transcriptId: '' }, 'people')).toBe(true)
  })

  it('returns generated platform capabilities through the stable adapter', () => {
    expect(getGeneratedPlatformCapabilities('iphone')).toEqual(expect.objectContaining({
      supportsMultiplePanelGroups: false,
    }))
  })

  it('does not seed person-context defaults into object relationship fields', () => {
    expect(getCreationContextDefaults('project', {
      personId: 'person_alex',
    } as never)).toEqual({})
    expect(getCreationContextDefaults('task', {
      projectId: 'project_one',
      personId: 'person_alex',
    } as never)).toEqual({ projectId: 'project_one' })
    expect(getCreationContextDefaults('note', {
      projectId: 'project_one',
      taskId: 'task_one',
      transcriptId: 'transcript_one',
      personId: 'person_alex',
    } as never)).toEqual({
      projectId: 'project_one',
      taskId: 'task_one',
      transcriptId: 'transcript_one',
    })
    expect(getCreationContextDefaults('transcript', {
      projectId: 'project_one',
      taskId: 'task_one',
      personId: 'person_alex',
    } as never)).toEqual({ projectId: 'project_one', taskId: 'task_one' })
    expect(getCreationContextDefaults('paper', {
      projectId: 'project_one',
      taskId: 'task_one',
      personId: 'person_alex',
    } as never)).toEqual({ projectId: 'project_one', taskId: 'task_one' })
  })
})

describe('platform capabilities rows', () => {
  it('has its own windows row: a desktop with right-click and several panel groups', () => {
    expect(getGeneratedPlatformCapabilities('windows')).toMatchObject({ supportsMultiplePanelGroups: true })
  })
})
