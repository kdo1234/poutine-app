import { useCallback, useMemo, type ReactNode } from 'react'
import { useVaultRecordsCore } from './VaultRecordsHooks'
import { personDisplayName } from '../appHelpers'
import { personNameForIdFromReadModel } from '../personReferenceReadModel'
import { useReadModelView } from '../readModel/useReadModelView'
import { useReadModel } from '../readModel/useReadModel'
import { resolvePersonReferencesOverReader } from '../personDirectory'
import { chooseReferences, referenceChoiceDraftValue } from '../referenceChoosing'
import type { ObjectKind } from '../../domain/types'
import { useVaultSettings } from './VaultSettingsContextHooks'
import { ReferencesCoreInnerProvider, ReferencesInnerProvider, useReferencesCore } from './ReferencesContextHooks'
import type { ReferencesCoreApi, ReferencesApi, ReferencesBridgeSlice } from './ReferencesContextTypes'

export interface ReferencesProviderProps {
  children: ReactNode
}

/**
 * Outer, self-sourcing core provider. Lifted to outer AppShell stack.
 */
export function ReferencesProvider({ children }: ReferencesProviderProps) {
  const { byId: { person: personById } } = useVaultRecordsCore()
  // The provider's own tracked view: consumers call these while rendering; an answer arriving re-renders the provider (READ-7).
  const readModelView = useReadModelView()

  const personNamesForIds = useCallback((ids: readonly string[]) => ids.map((id) => {
    const person = personById.get(id)
    if (person) return personDisplayName(person)
    return personNameForIdFromReadModel(readModelView, id)
  }), [personById, readModelView])

  const { primary } = useReadModel()
  const { vaultSettings } = useVaultSettings()
  const currentUserId = vaultSettings.currentUserId
  const resolvePersonReferences = useCallback(
    (texts: readonly string[]) => resolvePersonReferencesOverReader(primary, texts, { personRecords: [...personById.values()], currentUserId }),
    [currentUserId, personById, primary],
  )

  const chooseReferenceDraftValue = useCallback(
    async (kind: ObjectKind, text: string, mode: 'exact' | 'closest' = 'closest') => {
      const [choice] = await chooseReferences(primary, kind, [text], { mode, personRecords: [...personById.values()], currentUserId })
      return referenceChoiceDraftValue(choice ?? { status: 'none' }, text)
    },
    [currentUserId, personById, primary],
  )

  const value = useMemo<ReferencesCoreApi>(() => ({
    personNamesForIds,
    resolvePersonReferences,
    chooseReferenceDraftValue,
  }), [personNamesForIds, resolvePersonReferences, chooseReferenceDraftValue])

  return <ReferencesCoreInnerProvider value={value}>{children}</ReferencesCoreInnerProvider>
}

/**
 * Bridge provider rendered inside AppShellInner. Merges the upstream core
 * slice (read via useReferencesCore) with the closure-dependent helpers to
 * produce the combined ReferencesApi.
 */
export interface ReferencesBridgeProviderProps extends ReferencesBridgeSlice {
  children: ReactNode
}

export function ReferencesBridgeProvider({ children, ...helpers }: ReferencesBridgeProviderProps) {
  const data = useReferencesCore()
  const value = useMemo<ReferencesApi>(() => ({
    ...data,
    ...helpers,
  // Context value identity is intentionally keyed to the core slice plus explicit bridge helpers below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [
    data,
    helpers.personCurrentId,
    helpers.personReferenceLabel,
    helpers.personLookupUnavailableMessage,
  ])
  return <ReferencesInnerProvider value={value}>{children}</ReferencesInnerProvider>
}
