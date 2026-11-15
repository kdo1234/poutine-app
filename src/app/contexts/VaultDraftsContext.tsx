import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { ObjectTouchedFields } from '../types'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../../components/panelComposition'
import { useObjectDrafts } from '../../components/useObjectDrafts'
import { withoutRecordKeys } from '../appHelpers'
import { uniqueInOrder } from '../../domain/references'
import { debugPeoplePickerFlow, peoplePickerTargetSummary } from '../peoplePickerFlowDebug'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import { VaultDraftsCoreInnerProvider, VaultDraftsInnerProvider, useVaultDraftsCore } from './VaultDraftsContextHooks'
import type { VaultDraftsCoreApi, VaultDraftsApi, VaultDraftsBridgeSlice } from './VaultDraftsContextTypes'

export interface VaultDraftsProviderProps {
  children: ReactNode
}

/**
 * Outer, self-sourcing core provider. Lifted to outer AppShell stack.
 */
export function VaultDraftsProvider({ children }: VaultDraftsProviderProps) {
  const draftStore = useObjectDrafts()
  const [objectSaveErrors, setObjectSaveErrors] = useState<Record<string, string>>({})
  const [objectSaveAttempts, setObjectSaveAttempts] = useState<Record<string, boolean>>({})
  const [objectTouchedFields, setObjectTouchedFields] = useState<ObjectTouchedFields>({})
  // Stable per-vault stores keyed by panel id; nothing renders from them.
  const [pendingPeopleArrayPersonTargets] = useState(() => createPendingTargetStore<PeopleFieldTarget>((panelId, previous, next) => {
    debugPeoplePickerFlow('pendingPeopleArrayPersonTarget:set', {
      panelId,
      previous: peoplePickerTargetSummary(previous),
      next: peoplePickerTargetSummary(next),
    })
  }))
  const [pendingSingleReferenceTargets] = useState(() => createPendingTargetStore<PendingSingleReferenceTarget>())

  const markObjectFieldTouched = useCallback((objectKey: string, fieldKey: string) => {
    setObjectTouchedFields((current) => {
      if (current[objectKey]?.[fieldKey]) return current
      return { ...current, [objectKey]: { ...(current[objectKey] ?? {}), [fieldKey]: true } }
    })
  }, [])

  const markObjectSaveAttempted = useCallback((objectKey: string) => {
    setObjectSaveAttempts((current) => current[objectKey] ? current : { ...current, [objectKey]: true })
  }, [])

  const shouldShowObjectFieldError = useCallback((objectKey: string, fieldKey: string) => {
    return Boolean(objectSaveAttempts[objectKey] || objectTouchedFields[objectKey]?.[fieldKey])
  }, [objectSaveAttempts, objectTouchedFields])

  const discardObjectEditState = useCallback((keys: string[]) => {
    const uniqueKeys = uniqueInOrder(keys)
    if (uniqueKeys.length === 0) return
    setObjectSaveErrors((current) => withoutRecordKeys(current, uniqueKeys))
    setObjectSaveAttempts((current) => withoutRecordKeys(current, uniqueKeys))
    setObjectTouchedFields((current) => withoutRecordKeys(current, uniqueKeys))
  }, [])

  const value = useMemo<VaultDraftsCoreApi>(() => ({
    objectFieldDrafts: draftStore.objectFieldDrafts,
    setObjectFieldDrafts: draftStore.setObjectFieldDrafts,
    objectFieldDraftsRef: draftStore.objectFieldDraftsRef,
    draftField: draftStore.draftField,
    draftFieldRef: draftStore.draftFieldRef,
    patchDraft: draftStore.patchDraft,
    patchDrafts: draftStore.patchDrafts,
    clearDraft: draftStore.clearDraft,
    clearDraftField: draftStore.clearDraftField,
    hasDraft: draftStore.hasDraft,
    fieldUndoEntries: draftStore.fieldUndoEntries,
    undoLastFieldChange: draftStore.undoLastFieldChange,
    canUndoFieldChange: draftStore.canUndoFieldChange,
    restoreDraftSnapshot: draftStore.restoreDraftSnapshot,
    objectSaveErrors,
    setObjectSaveErrors,
    objectSaveAttempts,
    setObjectSaveAttempts,
    objectTouchedFields,
    setObjectTouchedFields,
    markObjectFieldTouched,
    markObjectSaveAttempted,
    shouldShowObjectFieldError,
    discardObjectEditState,
    pendingPeopleArrayPersonTargets,
    pendingSingleReferenceTargets,
  }), [
    draftStore.objectFieldDrafts,
    draftStore.setObjectFieldDrafts,
    draftStore.objectFieldDraftsRef,
    draftStore.draftField,
    draftStore.draftFieldRef,
    draftStore.patchDraft,
    draftStore.patchDrafts,
    draftStore.clearDraft,
    draftStore.clearDraftField,
    draftStore.hasDraft,
    draftStore.fieldUndoEntries,
    draftStore.undoLastFieldChange,
    draftStore.canUndoFieldChange,
    draftStore.restoreDraftSnapshot,
    objectSaveErrors,
    objectSaveAttempts,
    objectTouchedFields,
    markObjectFieldTouched,
    markObjectSaveAttempted,
    shouldShowObjectFieldError,
    discardObjectEditState,
    pendingPeopleArrayPersonTargets,
    pendingSingleReferenceTargets,
  ])

  return <VaultDraftsCoreInnerProvider value={value}>{children}</VaultDraftsCoreInnerProvider>
}

/**
 * Bridge provider rendered inside AppShellInner. Merges the upstream core
 * slice (read via useVaultDraftsCore) with the closure-dependent helpers to
 * produce the combined VaultDraftsApi.
 */
export interface VaultDraftsBridgeProviderProps extends VaultDraftsBridgeSlice {
  children: ReactNode
}

export function VaultDraftsBridgeProvider({ children, ...helpers }: VaultDraftsBridgeProviderProps) {
  const data = useVaultDraftsCore()
  const value = useMemo<VaultDraftsApi>(() => ({
    ...data,
    ...helpers,
  // Context value identity is intentionally keyed to the core slice plus explicit editor-state helpers below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [
    data,
    helpers.editorStates,
  ])
  return <VaultDraftsInnerProvider value={value}>{children}</VaultDraftsInnerProvider>
}
