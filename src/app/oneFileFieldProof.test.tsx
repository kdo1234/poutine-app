import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { TaskObjectPanel } from '../components/TaskObjectPanel'
import { taskToEditorDraft } from './appHelpers'
import { assembleSavedRecord, kindSaveFields } from './orchestrators/kindSave'
import { readSaveFieldDrafts } from '../domain/kindDraftFields'
import { taskEditorState } from '../domain/objectEditorState'
import { objectSchemas } from '../domain/objectSchemas'
import { kindMergePolicy, mergeObjectFields } from '../domain/objectThreeWayMerge'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import type { TaskRecord } from '../domain/types'
import { describeOptIn, optedIn } from '../test/skipPolicy'
import { unavailableReferenceResolution } from '../test/referenceResolutionFixtures'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const task: TaskRecord = recordWithDefaults('task', {
    id: 'task_00000001',
    name: 'Persisted task',
    status: 'new',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
  })
  return { task, drafts: {} as Record<string, unknown>, updateTaskDraft: vi.fn() }
})

// Only the loading hooks are faked, as in TaskObjectPanel.hydration.test.tsx.
vi.mock(import('./useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: () => ({ status: 'loaded', object: mocks.task, path: '/vault/task/task_00000001.toml', fromCache: false }) as never,
  usePublishLoadedWorkspaceObject() {},
}))
const mockLib = vi.hoisted(() => () => import('../components/objectPanelMocks.testkit'))
vi.mock('./contexts/PanelHelpersContextHooks', async () => (await mockLib()).panelKitMock())
vi.mock('./contexts/WorkspaceContextHooks', async () => (await mockLib()).workspaceMock())
vi.mock('./contexts/NavigationContextHooks', async () => (await mockLib()).navigationMock())
vi.mock('./contexts/VaultSettingsContextHooks', async () => (await mockLib()).vaultSettingsMock())
vi.mock('./contexts/VaultDraftsContextHooks', async () => (await mockLib()).draftsMock('task', {
  draftField: <T,>(_id: string, field: string, fallback: T) => (field in mocks.drafts ? mocks.drafts[field] as T : fallback),
}))
vi.mock('./contexts/VaultRecordsHooks', () => ({
  useVaultRecordPanelHelpers: () => ({
    recordForPanel: () => mocks.task,
    taskEditorDraft: vi.fn(),
    compareNotesByTaskSequence: () => 0,
    compareTasksBySequence: () => 0,
    rawPathForObject: () => '/vault/task/task_00000001.toml',
    isWorkspaceObjectPersisted: () => true,
  }),
}))
vi.mock('./contexts/RecordActionsContextHooks', async () => (await mockLib()).recordActionsMock({
  updateTaskDraft: mocks.updateTaskDraft,
  publishLoadedWorkspaceObject: vi.fn(),
  invalidateWorkspaceObject: vi.fn(),
  snoozeTaskToTomorrow: vi.fn(),
}))
vi.mock('./contexts/ReferencesContextHooks', () => ({ useReferences: () => ({ personCurrentId: () => '' }) }))
vi.mock('../components/PeopleArrayField', () => ({ PeopleArrayField: () => null }))
vi.mock('../components/RelatedObjectSection', () => ({ RelatedObjectSection: () => null }))

const proof = optedIn('POUTINE_FIELD_PROOF')
const task = mocks.task
const panel = { id: 'p', vaultId: 'vault_test', type: 'task', taskId: task.id } as const

/** The task's dirty check with `drafts` applied, through the same dependencies objectEditorState.test.ts gives it. */
function taskDirtyWith(drafts: Record<string, unknown>) {
  return taskEditorState(task, {
    taskRecords: [task],
    references: unavailableReferenceResolution(),
    objectFieldDrafts: {},
    taskEditorDraft: () => taskToEditorDraft(task),
    draftField: ((_id: string, field: string, fallback: unknown) => (field in drafts ? drafts[field] : fallback)) as never,
  })
}

describeOptIn(proof, 'run scripts/dev/one-file-field-proof.mjs (it sets POUTINE_FIELD_PROOF=1)')('a field added only in kinds/task.kind.toml', () => {
  it('shows in the task panel', () => {
    render(<TaskObjectPanel panel={panel} />)
    expect(screen.getByLabelText('Proof note')).toBeInTheDocument()
  })

  it('patches its own draft when edited', async () => {
    render(<TaskObjectPanel panel={panel} />)
    await userEvent.type(screen.getByLabelText('Proof note'), 'x')
    expect(mocks.updateTaskDraft).toHaveBeenLastCalledWith(expect.anything(), { proofNote: 'x' })
  })

  it('an edit to it alone is dirty', () => {
    expect(taskDirtyWith({}).dirty).toBe(false)
    expect(taskDirtyWith({ proofNote: 'typed' }).dirty).toBe(true)
  })

  it('saves to the file and reads back', () => {
    const fields = kindSaveFields('task')
    expect(fields.map((field) => field.key)).toContain('proofNote')
    const draftField = (_id: string, field: string, fallback: unknown) => (field === 'proofNote' ? 'typed' : fallback)
    const saved = assembleSavedRecord(fields, task, readSaveFieldDrafts(fields, task, draftField, task.id), '2026-11-01T09:00:00.000Z')
    const text = serializeWorkspaceObject('task', saved, { preserveUnknownFrom: null })
    expect(text).toContain('proofNote = "typed"')
    expect(parseWorkspaceObjectForKind(text, 'task')).toMatchObject({ proofNote: 'typed' })
  })

  it('merges by the same rule as a plain text field', () => {
    const policy = kindMergePolicy('task')
    const oneSide = mergeObjectFields(policy, { proofNote: 'a', urgent: false }, { proofNote: 'b', urgent: false }, { proofNote: 'a', urgent: true })
    expect(oneSide.merged).toMatchObject({ proofNote: 'b', urgent: true })
    expect(oneSide.conflicts).toEqual([])
    const bothSides = mergeObjectFields(policy, { proofNote: 'a', recurrence: 'a' }, { proofNote: 'b', recurrence: 'b' }, { proofNote: 'c', recurrence: 'c' })
    expect(bothSides.conflicts.includes('proofNote')).toBe(bothSides.conflicts.includes('recurrence'))
  })
})

it('runs only under scripts/dev/one-file-field-proof.mjs', () => {
  expect(proof || !objectSchemas.task.fields.some((field) => field.key === 'proofNote')).toBe(true)
})
