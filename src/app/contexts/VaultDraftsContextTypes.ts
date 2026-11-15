/**
 * The VaultDraftsContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { EditorStates } from '../objectStateHelperDeps'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { ObjectTouchedFields } from '../types'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../../components/panelComposition'
import type { ObjectDraftSnapshot, ObjectFieldUndoEntry } from '../objectEditHistory'
import type { PendingTargetStore } from '../pendingReferenceTargets'

/**
 * Core slice owned by the outer VaultDraftsProvider (lifted to outer AppShell).
 *
 * This is self-sourcing: the draft store comes from useObjectDrafts() called
 * inside the provider body, and the save-tracking triad state (errors,
 * attempts and touched fields) are useState here.
 * The triad mutation helpers (markObjectFieldTouched, markObjectSaveAttempted,
 * shouldShowObjectFieldError, discardObjectEditState) are defined inline since
 * they only read/write the triad slots.
 */
export interface VaultDraftsCoreApi {
  // Draft store — value + setter + ref
  objectFieldDrafts: Record<string, Record<string, unknown>>
  setObjectFieldDrafts: Dispatch<SetStateAction<Record<string, Record<string, unknown>>>>
  objectFieldDraftsRef: MutableRefObject<Record<string, Record<string, unknown>>>

  // Draft access
  draftField: <T>(objectKey: string, field: string, fallback: T) => T
  draftFieldRef: <T>(objectKey: string, field: string, fallback: T) => T
  patchDraft: (objectKey: string, field: string, value: unknown) => void
  patchDrafts: (objectKey: string, fields: Record<string, unknown>) => void
  clearDraft: (objectKey: string) => void
  clearDraftField: (objectKey: string, field: string) => void
  hasDraft: (objectKey: string, field: string) => boolean
  fieldUndoEntries: ObjectFieldUndoEntry[]
  undoLastFieldChange: (objectKey?: string) => ObjectFieldUndoEntry | undefined
  canUndoFieldChange: (objectKey?: string) => boolean
  restoreDraftSnapshot: (objectKey: string, snapshot: ObjectDraftSnapshot) => void

  // Save-tracking triad
  objectSaveErrors: Record<string, string>
  setObjectSaveErrors: Dispatch<SetStateAction<Record<string, string>>>
  objectSaveAttempts: Record<string, boolean>
  setObjectSaveAttempts: Dispatch<SetStateAction<Record<string, boolean>>>
  objectTouchedFields: ObjectTouchedFields
  setObjectTouchedFields: Dispatch<SetStateAction<ObjectTouchedFields>>
  markObjectFieldTouched: (objectKey: string, fieldKey: string) => void
  markObjectSaveAttempted: (objectKey: string) => void
  shouldShowObjectFieldError: (objectKey: string, fieldKey: string) => boolean
  discardObjectEditState: (keys: string[]) => void

  /** People-field targets waiting on a new-person draft panel, keyed by that panel's id (APP-2). */
  pendingPeopleArrayPersonTargets: PendingTargetStore<PeopleFieldTarget>
  /** Single-reference targets waiting on a created object's draft panel, keyed by that panel's id (APP-2). */
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
}

/**
 * Combined VaultDrafts API exposed to consumers. Includes the owned core slice
 * plus the editor-state validators injected by AppShellInner because they
 * close over AppShellInner-local state.
 */
export interface VaultDraftsApi extends VaultDraftsCoreApi {
  // Editor-state functions
  editorStates: EditorStates
  /** Keyed by the panel's project id (saved, or a new panel's provisional id: APP-2). */
}

/**
 * Bridge slice injected by AppShellInner. These all close over
 * AppShellInner-local state (knownPeople, person/project
 * resolution callbacks, projectParticipantIdsFor, transcriptProjectDraftValue,
 * transcriptTaskDraftValue) or downstream object mutation coordinator-backed
 * orchestrators. Once those callers are themselves lifted, this slice can be
 * folded back into the owning provider.
 */
export interface VaultDraftsBridgeSlice {
  editorStates: EditorStates
}
