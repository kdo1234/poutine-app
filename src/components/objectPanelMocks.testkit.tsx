import { vi } from 'vitest'
import type { SchemaInputOptions } from './panelComposition'
import { TextInput } from './TextInput'
import { createActionRegistry } from '../app/actions/actionRegistry'

// Factories for the context mocks a whole-panel test needs (paper, transcript). A test passes them to
// `vi.mock(path, async () => (await import('./objectPanelTestMocks')).workspaceMock())`.

export function panelKitMock(extra: Record<string, unknown> = {}) {
  return {
    usePanelKit: () => ({
      objectReferenceLabel: (id: string) => id,
      renderObjectHeaderActions: () => null,
      renderObjectHeaderMeta: () => null,
      renderPanelExpandAction: () => null,
      renderPanelFindBar: () => null,
      renderRelatedNewButton: () => null,
      renderRelatedSection: () => null,
      renderRelatedObjectsSection: () => null,
      renderSchemaInput: ({ field, value, disabled, onChange }: SchemaInputOptions) => (
        <TextInput label={field.label} disabled={disabled} value={typeof value === 'boolean' ? String(value) : value} onChange={(next) => onChange(next)} />
      ),
      ...extra,
    }),
  }
}

export function workspaceMock(extra: Record<string, unknown> = {}) {
  return {
    useWorkspace: () => ({
      relatedFilters: { get: vi.fn(() => ({})), set: vi.fn() },
      objectRepository: { getObject: vi.fn(), getObjectResult: vi.fn(), invalidate: vi.fn(), clearCache: vi.fn() },
      ...extra,
    }),
  }
}

export function navigationMock() {
  return {
    useNavigation: () => ({ openObjectKindPanel: vi.fn(), openRawObjectText: vi.fn(), setFocusedWorkspacePanelId: vi.fn(), navActions: createActionRegistry() }),
  }
}

export function draftsMock(kind: string, overrides: Record<string, unknown> = {}) {
  return {
    useVaultDrafts: () => ({
      draftField: <T,>(_id: string, _field: string, fallback: T) => fallback,
      shouldShowObjectFieldError: vi.fn(() => false),
      markObjectFieldTouched: vi.fn(),
      patchDraft: vi.fn(),
      objectSaveErrors: {},
      editorStates: { [kind]: vi.fn(() => ({ dirty: false, valid: true })) },
      markObjectSaveAttempted: vi.fn(),
      ...overrides,
    }),
  }
}

export function recordsMock(recordForPanel: () => unknown, rawPath: string) {
  return {
    useVaultRecords: () => ({ recordForPanel, rawPathForObject: vi.fn(() => rawPath), isWorkspaceObjectPersisted: vi.fn(() => true) }),
  }
}

export function recordActionsMock(extra: Record<string, unknown> = {}) {
  return {
    useRecordActions: () => ({
      crud: { create: vi.fn(), save: vi.fn(), delete: vi.fn(), clone: vi.fn() },
      upsertWorkspaceObject: vi.fn(),
      toggleObjectPinned: vi.fn(),
      toggleObjectArchived: vi.fn(),
      ...extra,
    }),
  }
}

export function vaultSettingsMock() {
  return { useVaultSettings: () => ({ workspaceReady: true, vaultPath: '/vault', vaultSettings: { currentUserId: '' } }) }
}
