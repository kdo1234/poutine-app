import { vi } from 'vitest'
import { createPendingTargetStore } from '../app/pendingReferenceTargets'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../components/panelComposition'
import type { DiscardWorkspacePanelDraftsDeps } from '../app/discardWorkspacePanelDrafts'

/** `discardWorkspacePanelDrafts` deps as spies (every object persisted unless overridden). */
export function discardPanelDraftsDeps(overrides: Partial<DiscardWorkspacePanelDraftsDeps> = {}): DiscardWorkspacePanelDraftsDeps {
  return {
    setPanelFindState: vi.fn(),
    clearDraft: vi.fn(),
    clearDraftField: vi.fn(),
    setPendingReference: vi.fn(),
    pendingPeopleArrayPersonTargets: createPendingTargetStore<PeopleFieldTarget>(),
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    discardObjectEditState: vi.fn(),
    setExpandedTextareas: vi.fn(),
    relatedFilters: { set: vi.fn() },
    isWorkspaceObjectPersisted: vi.fn(() => true),
    discardUnsavedWorkspaceObject: vi.fn(),
    ...overrides,
  }
}
