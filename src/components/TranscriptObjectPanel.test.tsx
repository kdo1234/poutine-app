import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { TranscriptObjectPanel } from './TranscriptObjectPanel'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const transcript = recordWithDefaults('transcript', {
    id: 'transcript_00000001',
    name: 'Standup',
    date: '2026-06-01',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
  })
  return { transcript, patchDraft: vi.fn(), markObjectFieldTouched: vi.fn() }
})

vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => ({ status: 'loaded', object: mocks.transcript, path: '/vault/transcript/transcript_00000001.toml' }) as unknown as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) {},
}))
vi.mock('../app/useTranscriptionRetry', () => ({ useTranscriptionRetry: () => ({ count: 0, retrying: false, error: '', retry: vi.fn() }) }))
vi.mock('./FlashcardExtractionSection', () => ({ FlashcardExtractionSection: () => null }))
vi.mock('./PeopleArrayField', () => ({ PeopleArrayField: () => <div data-testid="people" /> }))

const mockLib = vi.hoisted(() => () => import('./objectPanelMocks.testkit'))
vi.mock('../app/contexts/PanelHelpersContextHooks', async () => (await mockLib()).panelKitMock({
  transcription: {
    liveTranscriptStateByTranscriptId: {},
    liveTaskExtractionByTranscriptId: {},
    liveTranscriptId: '',
    startLiveTranscript: vi.fn(),
    stopLiveTranscript: vi.fn(),
    placeRecoveredTranscriptText: vi.fn(),
    startTranscriptionJob: vi.fn(),
  },
}))
vi.mock('../app/contexts/WorkspaceContextHooks', async () => (await mockLib()).workspaceMock({ expandedTextareas: {}, setExpandedTextareas: vi.fn() }))
vi.mock('../app/contexts/NavigationContextHooks', async () => (await mockLib()).navigationMock())
vi.mock('../app/contexts/VaultDraftsContextHooks', async () => (await mockLib()).draftsMock('transcript', { markObjectFieldTouched: mocks.markObjectFieldTouched, patchDraft: mocks.patchDraft }))
vi.mock('../app/contexts/VaultRecordsHooks', async () => (await mockLib()).recordsMock(() => mocks.transcript, '/vault/transcript/transcript_00000001.toml'))
vi.mock('../app/contexts/RecordActionsContextHooks', async () => (await mockLib()).recordActionsMock({
  updateTranscriptTaskSuggestion: vi.fn(),
  createTaskAndRemoveSuggestion: vi.fn(),
  removeTranscriptTaskSuggestion: vi.fn(),
  publishLoadedWorkspaceObject: vi.fn(),
  invalidateWorkspaceObject: vi.fn(),
}))
vi.mock('../app/contexts/ReferencesContextHooks', () => ({ useReferences: () => ({ personReferenceLabel: (id: string) => id }) }))
vi.mock('../app/contexts/VaultSettingsContextHooks', async () => (await mockLib()).vaultSettingsMock())
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => null }))

const panel = { id: 'panel_1', type: 'transcript', transcriptId: 'transcript_00000001' } as const

describe('TranscriptObjectPanel form', () => {
  it('draws project, name, date, task, then people', () => {
    const { container } = render(<TranscriptObjectPanel panel={panel as never} />)
    const names = [...container.querySelectorAll('input, [data-testid="people"]')].map((el) => el.getAttribute('aria-label') ?? el.getAttribute('data-testid'))
    const at = (label: string) => names.findIndex((name) => name?.toLowerCase().includes(label))
    expect(screen.getByLabelText('Transcript Name')).toBeTruthy()
    expect(at('transcript name')).toBeLessThan(at('date'))
    expect(at('date')).toBeLessThan(at('task'))
    expect(at('task')).toBeLessThan(names.indexOf('people'))
  })

  it('transcript and suggestions are not form fields', () => {
    render(<TranscriptObjectPanel panel={panel as never} />)
    // The recorder section and suggestions draw their own markup; the form draws no input for them.
    expect(screen.queryByRole('textbox', { name: 'Transcript' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: /suggestions/i })).toBeNull()
    expect(screen.queryByRole('textbox', { name: /speech segments/i })).toBeNull()
    expect(screen.getByText('Task Suggestions')).toBeTruthy()
  })

  it('a name edit marks touched and patches name', () => {
    render(<TranscriptObjectPanel panel={panel as never} />)
    fireEvent.change(screen.getByLabelText('Transcript Name'), { target: { value: 'Retro' } })
    expect(mocks.markObjectFieldTouched).toHaveBeenCalledWith('transcript:transcript_00000001', 'name')
    expect(mocks.patchDraft).toHaveBeenCalledWith('transcript_00000001', 'name', 'Retro')
  })
})
