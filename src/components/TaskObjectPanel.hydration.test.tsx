import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectHeaderActionsOptions, SchemaInputOptions } from './panelComposition'
import type { ObjectKind, TaskRecord, WorkspaceObject } from '../domain/types'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { TaskObjectPanel } from './TaskObjectPanel'
import { createActionRegistry } from '../app/actions/actionRegistry'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const task: TaskRecord = recordWithDefaults('task', {
    id: 'task_00000001',
    name: 'Persisted task',
    status: 'new',
    assignees: [],
    dueDate: '',
    urgent: false,
    projectId: '',
    parentTaskId: '',
    transcriptId: '',
    completedAt: '',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false,
    archived: false,
  })
  return {
    task,
    drafts: {} as Record<string, unknown>,
    lazyState: { current: { status: 'loading' } as ReturnType<typeof import('../app/useLazyWorkspaceObject').useLazyWorkspaceObject<TaskRecord>> },
    save: vi.fn(),
    delete: vi.fn(),
    clone: vi.fn(),
    updateTaskDraft: vi.fn(),
    upsertWorkspaceObject: vi.fn(),
    renderObjectHeaderActions: vi.fn((options: ObjectHeaderActionsOptions) => (
      <div>
        <button type="button" disabled={!options.saved} onClick={() => { void options.save?.() }}>Save</button>
        <button type="button" disabled={!options.saved} onClick={() => { void options.onDelete?.() }}>Delete</button>
      </div>
    )),
  }
})

// Only the loading hooks are faked; the mutation-ready rule the panel gates Save and Delete on is the real one.
vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => mocks.lazyState.current as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) {},
}))

vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    objectReferenceLabel: (id: string) => id,
    renderObjectHeaderActions: mocks.renderObjectHeaderActions,
    renderObjectHeaderMeta: () => null,
    renderPanelExpandAction: () => null,
    renderPanelFindBar: () => null,
    renderRelatedNewButton: (label: string, disabled: boolean, onClick: () => void) => (
      <button type="button" disabled={disabled} onClick={onClick}>{label}</button>
    ),
    renderRelatedSection: () => null,
    renderSchemaInput: ({ field, value, disabled, onChange, autoFocus }: SchemaInputOptions) => (
      <input
        aria-label={field.label}
        autoFocus={autoFocus}
        disabled={disabled}
        value={typeof value === 'boolean' ? String(value) : value}
        onChange={(event) => onChange?.(event.target.value)}
      />
    ),
  }),
}))

vi.mock('../app/contexts/WorkspaceContextHooks', () => ({
  useWorkspace: () => ({
    relatedFilters: { get: vi.fn(() => ({})) },
    objectRepository: {
      getObject: vi.fn(),
      getObjectResult: vi.fn(),
      invalidate: vi.fn(),
      clearCache: vi.fn(),
    },
  }),
}))

vi.mock('../app/contexts/NavigationContextHooks', () => ({
  useNavigation: () => ({
    openChatPanelAtMessage: vi.fn(),
    openRawObjectText: vi.fn(),
    setFocusedWorkspacePanelId: vi.fn(),
    navActions: createActionRegistry(),
  }),
}))

vi.mock('../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({
    draftField: <T,>(_objectKey: string, field: string, fallback: T) => (field in mocks.drafts ? mocks.drafts[field] as T : fallback),
    shouldShowObjectFieldError: vi.fn(() => false),
    markObjectFieldTouched: vi.fn(),
    patchDraft: vi.fn(),
    objectSaveErrors: {},
    editorStates: { task: vi.fn(() => ({ dirty: false, valid: true })) },
    markObjectSaveAttempted: vi.fn(),
  }),
}))

vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecordPanelHelpers: () => ({
    recordForPanel: vi.fn(() => mocks.task),
    taskEditorDraft: vi.fn((task: TaskRecord) => ({
      name: task.name,
      status: task.status,
      assignees: task.assignees,
      dueDate: task.dueDate ?? '',
      urgent: task.urgent,
      projectId: task.projectId ?? '',
      parentTaskId: task.parentTaskId ?? '',
      transcriptId: task.transcriptId ?? '',
      completedAt: task.completedAt ?? '',
      recurrence: task.recurrence ?? '',
    })),
    compareNotesByTaskSequence: vi.fn(() => 0),
    compareTasksBySequence: vi.fn(() => 0),
    rawPathForObject: vi.fn(() => '/vault/task/task_00000001.toml'),
    isWorkspaceObjectPersisted: vi.fn(() => true),
    records: { project: [] },
    projects: [],
  }),
}))

vi.mock('../app/contexts/RecordActionsContextHooks', () => ({
  useRecordActions: () => ({
    crud: {
      create: vi.fn(),
      save: mocks.save,
      delete: mocks.delete,
      clone: mocks.clone,
    },
    upsertWorkspaceObject: mocks.upsertWorkspaceObject,
    snoozeTaskToTomorrow: vi.fn(),
    updateTaskDraft: mocks.updateTaskDraft,
    toggleObjectPinned: vi.fn(),
    toggleObjectArchived: vi.fn(),
  }),
}))

vi.mock('../app/contexts/ReferencesContextHooks', () => ({
  useReferences: () => ({
    personCurrentId: vi.fn(() => ''),
  }),
}))

vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({
    workspaceReady: true,
    vaultPath: '/vault',
    vaultSettings: { currentUserId: '' },
  }),
}))

vi.mock('./ProjectBreadcrumbField', () => ({
  ProjectBreadcrumbField: ({ label }: { label: string }) => <input aria-label={label} readOnly />,
}))

vi.mock('./ObjectReferenceFields', () => ({
  SourceChatReferenceDisplay: () => null,
}))

vi.mock('./PeopleArrayField', () => ({
  PeopleArrayField: () => null,
}))

vi.mock('./RelatedObjectSection', () => ({
  RelatedObjectSection: () => null,
}))

vi.mock('./ReferenceField', () => ({
  ReferenceField: ({ field }: { field: { label: string } }) => <input aria-label={field.label} readOnly />,
}))

describe('TaskObjectPanel lazy hydration mutation guard', () => {
  beforeEach(() => {
    mocks.lazyState.current = { status: 'loading' }
    mocks.drafts = {}
    mocks.save.mockReset()
    mocks.delete.mockReset()
    mocks.clone.mockReset()
    mocks.updateTaskDraft.mockReset()
    mocks.upsertWorkspaceObject.mockReset()
    mocks.renderObjectHeaderActions.mockClear()
  })

  it.each([
    ['loading', { status: 'loading' }],
    ['missing', { status: 'missing', path: '/vault/task/task_00000001.toml', error: 'Missing task' }],
    ['error', { status: 'error', path: '/vault/task/task_00000001.toml', error: 'Unable to load task' }],
  ] as const)('disables save and delete while canonical task hydration is %s', async (_label, lazyState) => {
    const user = userEvent.setup()
    mocks.lazyState.current = lazyState

    render(<TaskObjectPanel panel={{ id: 'panel_task', vaultId: 'vault_test', type: 'task', taskId: mocks.task.id }} />)

    const save = screen.getByRole('button', { name: 'Save' })
    const deleteButton = screen.getByRole('button', { name: 'Delete' })
    expect(save).toBeDisabled()
    expect(deleteButton).toBeDisabled()
    await user.click(save)
    await user.click(deleteButton)
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.delete).not.toHaveBeenCalled()
    expect(mocks.renderObjectHeaderActions).toHaveBeenCalledWith(expect.objectContaining({
      saved: false,
    }))
  })

  it('enables persisted task save and delete after canonical hydration loads', () => {
    mocks.lazyState.current = {
      status: 'loaded',
      object: mocks.task,
      path: '/vault/task/task_00000001.toml',
      fromCache: false,
    }

    render(<TaskObjectPanel panel={{ id: 'panel_task', vaultId: 'vault_test', type: 'task', taskId: mocks.task.id }} />)

    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Delete' })).not.toBeDisabled()
    expect(mocks.renderObjectHeaderActions).toHaveBeenCalledWith(expect.objectContaining({
      saved: true,
    }))
    expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: 'Name' }))
  })

  it('leaves focus alone while a saved task loads, even with no name to show yet', () => {
    const previousName = mocks.task.name
    mocks.task.name = ''
    try {
      render(<TaskObjectPanel panel={{ id: 'panel_task', vaultId: 'vault_test', type: 'task', taskId: mocks.task.id }} />)
      expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: 'Name' }))
    } finally {
      mocks.task.name = previousName
    }
  })

  it('focuses Name on a new task, and the project location line comes before Name', async () => {
    const previousName = mocks.task.name
    mocks.task.name = ''
    mocks.lazyState.current = {
      status: 'loaded',
      object: { ...mocks.task },
      path: '/vault/task/task_00000001.toml',
      fromCache: false,
    }
    try {
      render(<TaskObjectPanel panel={{ id: 'panel_task', vaultId: 'vault_test', type: 'task', taskId: mocks.task.id }} />)
      const name = screen.getByRole('textbox', { name: 'Name' })
      const project = screen.getByRole('textbox', { name: 'Project' })
      expect(project.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
      await waitFor(() => expect(document.activeElement).toBe(name))
    } finally {
      mocks.task.name = previousName
    }
  })

  const panel = { id: 'panel_task', vaultId: 'vault_test', type: 'task', taskId: mocks.task.id } as const
  const loaded = (object: TaskRecord) => { mocks.lazyState.current = { status: 'loaded', object, path: '/vault/task/task_00000001.toml', fromCache: false } }

  it('name takes focus only on a new or loaded empty task', async () => {
    loaded({ ...mocks.task, name: '' })
    render(<TaskObjectPanel panel={panel} />)
    const emptyName = screen.getByRole('textbox', { name: 'Name' })
    await waitFor(() => expect(document.activeElement).toBe(emptyName))
    cleanup()
    loaded(mocks.task)
    render(<TaskObjectPanel panel={panel} />)
    expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: 'Name' }))
  })

  it('changing status patches through the transforms', () => {
    loaded(mocks.task)
    render(<TaskObjectPanel panel={panel} />)
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'done' } })
    expect(mocks.updateTaskDraft).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ status: 'done', completedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}/u) }))
  })

  it('hidden keeps its draft', () => {
    loaded(mocks.task)
    mocks.drafts = { status: 'done', completedAt: '2026-06-02' }
    render(<TaskObjectPanel panel={panel} />)
    expect(screen.getByLabelText('Completed')).toBeInTheDocument()
    cleanup()
    mocks.drafts = { ...mocks.drafts, status: 'open' }
    render(<TaskObjectPanel panel={panel} />)
    expect(screen.queryByLabelText('Completed')).toBeNull()
    expect(mocks.drafts.completedAt).toBe('2026-06-02')
    expect(mocks.updateTaskDraft).not.toHaveBeenCalled()
  })

  it('transcript shows only with a value', () => {
    loaded(mocks.task)
    render(<TaskObjectPanel panel={panel} />)
    expect(screen.queryByLabelText('Transcript')).toBeNull()
    cleanup()
    loaded({ ...mocks.task, transcriptId: 'transcript_00000001' })
    render(<TaskObjectPanel panel={panel} />)
    expect(screen.getByLabelText('Transcript')).toBeInTheDocument()
  })

  it('tags draw once', () => {
    loaded(mocks.task)
    render(<TaskObjectPanel panel={panel} />)
    expect(screen.getAllByRole('group', { name: 'Tags' })).toHaveLength(1)
  })
})
