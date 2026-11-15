import { cleanup, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectHeaderActionsOptions } from './panelComposition'
import type { NoteRecord } from '../domain/types'
import { NoteObjectPanel } from './NoteObjectPanel'
import { createActionRegistry } from '../app/actions/actionRegistry'
import { shownAppError } from '../test/shownAppError'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const note: NoteRecord = recordWithDefaults('note', { id: 'note_00000001', body: '# Persisted', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' })
  return {
    note,
    chrome: { current: 'toolbar' as 'toolbar' | 'notes' },
    patchDraft: vi.fn(),
    markObjectFieldTouched: vi.fn(),
    showAppError: vi.fn(),
    bodyField: { current: null as null | { onEditorError?: (message: string) => void } },
    formCalls: [] as Array<{ slots: readonly string[] | undefined; disabled: boolean | undefined }>,
    formChange: { current: null as null | ((key: string, value: unknown) => void) },
  }
})

vi.mock('../app/platformPolicy', () => ({ usePlatformUiPolicy: () => ({ noteEditorChrome: mocks.chrome.current }) }))
vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    objectReferenceLabel: (id: string) => id,
    renderObjectHeaderActions: (_options: ObjectHeaderActionsOptions) => null,
    renderObjectHeaderMeta: () => null,
    renderPanelExpandAction: () => null,
    renderPanelFindBar: () => null,
  }),
}))
vi.mock('../app/contexts/WorkspaceContextHooks', () => ({ useWorkspace: () => ({ objectRepository: {} }) }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({
  useNavigation: () => ({ openNoteSelectionChatMenu: vi.fn(), openRawObjectText: vi.fn(), setFocusedWorkspacePanelId: vi.fn(), navActions: createActionRegistry() }),
}))
vi.mock('../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({
    draftField: <T,>(_id: string, _field: string, fallback: T) => fallback,
    draftFieldRef: { current: () => undefined },
    markObjectFieldTouched: mocks.markObjectFieldTouched,
    patchDraft: mocks.patchDraft,
    objectSaveErrors: {},
    editorStates: { note: () => ({ dirty: false, valid: true }) },
    markObjectSaveAttempted: vi.fn(),
  }),
}))
vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecords: () => ({ recordForPanel: () => mocks.note, rawPathForObject: () => '/vault/note.md', isWorkspaceObjectPersisted: () => false }),
}))
vi.mock('../app/contexts/RecordActionsContextHooks', () => ({
  useRecordActions: () => ({ crud: { save: vi.fn(), delete: vi.fn(), clone: vi.fn() }, sourceCreateFromFile: vi.fn(), publishLoadedWorkspaceObject: vi.fn(), invalidateWorkspaceObject: vi.fn(), toggleObjectPinned: vi.fn(), toggleObjectArchived: vi.fn() }),
}))
vi.mock('../app/contexts/ReferencesContextHooks', () => ({ useReferences: () => ({ personNamesForIds: () => [] }) }))
vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({ workspaceReady: true, vaultPath: '/vault', showAppError: mocks.showAppError, vaultSettings: { currentUserId: '' } }),
}))
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => ({}) }))
vi.mock('../app/readModel/useReadModel', () => ({ useReadModel: () => ({ primary: {} }) }))
vi.mock('../app/readModelListRows', () => ({ objectRecordForIdFromReadModel: () => undefined }))
vi.mock('../app/useObjectReferenceResolution', () => ({
  useObjectReferenceResolution: () => ({ error: '', forKind: () => ({ labelFor: (id: string) => id }) }),
}))
vi.mock('../app/projectBreadcrumbRecords', () => ({ projectBreadcrumbReference: () => ({ linkedProjectId: '', resolver: { labelFor: (id: string) => id } }) }))
vi.mock('../app/useNoteCheckboxTaskMirror', () => ({ useNoteCheckboxTaskMirror: () => ({ missingTaskIds: new Set(), linkedTaskLines: new Map() }) }))
vi.mock('../app/noteLineHighlight', () => ({ noteBodyLineHighlight: () => undefined, notePanelHighlightLine: () => undefined }))
vi.mock('../app/useLazyWorkspaceObject', () => ({
  useLastLoadedWorkspaceObject: () => ({ object: null, observe: () => undefined }),
  useLazyWorkspaceObject: () => ({ status: 'idle' }),
  usePublishLoadedWorkspaceObject: () => undefined,
}))
vi.mock('./ObjectFormFields', () => ({
  ObjectFormFields: (props: { slots?: readonly string[]; disabled?: boolean; onChange: (key: string, value: unknown) => void }) => {
    mocks.formCalls.push({ slots: props.slots, disabled: props.disabled })
    mocks.formChange.current = props.onChange
    return <div data-testid="note-details">details</div>
  },
}))
vi.mock('./widgets/MarkdownBodyField', () => ({ MarkdownBodyField: (props: { onEditorError?: (message: string) => void }) => { mocks.bodyField.current = props; return <div data-testid="note-body">body</div> } }))
vi.mock('./NoteEmbeddedObjects', () => ({ NoteEmbeddedObjectsRail: () => null, NoteEmbeddedObjectsToggle: () => null }))
vi.mock('./FlashcardExtractionSection', () => ({ FlashcardExtractionSection: () => null }))

const panel = { id: 'panel_1', type: 'note', noteId: 'note_00000001' } as Parameters<typeof NoteObjectPanel>[0]['panel']

beforeEach(() => {
  cleanup()
  mocks.chrome.current = 'toolbar'
  mocks.formCalls.length = 0
  mocks.patchDraft.mockClear()
  mocks.showAppError.mockClear()
  mocks.markObjectFieldTouched.mockClear()
})

describe('NoteObjectPanel', () => {
  it('details draw once, in the grid on a Mac', () => {
    render(<NoteObjectPanel panel={panel} />)
    expect(screen.getAllByTestId('note-details')).toHaveLength(1)
    expect(screen.getByTestId('note-body')).toBeInTheDocument()
    expect(mocks.formCalls.every((call) => call.slots?.join() === 'location,after')).toBe(true)
  })

  it('details draw in the sheet with Notes chrome, only once it opens', () => {
    mocks.chrome.current = 'notes'
    render(<NoteObjectPanel panel={panel} />)
    expect(screen.queryByTestId('note-details')).toBeNull()
    expect(screen.getByTestId('note-body')).toBeInTheDocument()
  })

  it('a body editor error replaces the editor error the note showed before (supersedes)', () => {
    render(<NoteObjectPanel panel={panel} />)
    mocks.bodyField.current?.onEditorError?.('Editor crashed')
    expect(mocks.showAppError).toHaveBeenCalledWith(shownAppError({ message: 'Editor crashed' }), { supersedes: 'editor' })
  })

  it('a new note draws and writes nothing', () => {
    render(<NoteObjectPanel panel={panel} />)
    expect(screen.getAllByTestId('note-details')).toHaveLength(1)
    expect(mocks.patchDraft).not.toHaveBeenCalled()
    expect(mocks.markObjectFieldTouched).not.toHaveBeenCalled()
  })

  it('tags write the tags draft', () => {
    render(<NoteObjectPanel panel={panel} />)
    mocks.formChange.current?.('tags', ['idea'])
    expect(mocks.markObjectFieldTouched).toHaveBeenCalledWith('note:note_00000001', 'tags')
    expect(mocks.patchDraft).toHaveBeenCalledWith('note_00000001', 'tags', ['idea'])
  })
})
