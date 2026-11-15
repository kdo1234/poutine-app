import { useMemo } from 'react'
import { readModelScopeKey } from '../services/readModel/client/client'
import { readModelSessionScope, useMountedVaultReadModelSources, useReadModel } from './readModel/useReadModel'
import { useReadModelView } from './readModel/useReadModelView'
import { readModelSourcesFor, type MountedVaultRuntimesApi } from './mountedVaultRuntime'
import type { VaultSearchIndex } from './readModelGlobalSearchRows'

/**
 * The app shell's read model (READ-7): publishes every mounted vault to the window's
 * read-model client, and returns the shell's tracked render-time view of the primary vault,
 * the session view the main lists and search read (merged while several vaults have an
 * index), the primary vault's reader for event-time reads, and the vaults a merged search
 * resolves natural-language people in.
 */
export function useAppShellReadModel(runtimes: MountedVaultRuntimesApi) {
  const readModel = useReadModel()
  const sources = useMemo(() => readModelSourcesFor(runtimes), [runtimes])
  useMountedVaultReadModelSources(sources)
  const sessionScope = readModelSessionScope(readModel.primaryScope, sources.map((source) => source.vaultId))
  const sessionScopeKey = readModelScopeKey(sessionScope)
  const readModelView = useReadModelView()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sessionScopeKey is the identity of sessionScope
  const sessionView = useMemo(() => readModelView.withScope(sessionScope), [readModelView, sessionScopeKey])
  const searchVaults = useMemo<VaultSearchIndex[]>(() => sources.map(({ vaultId, currentUserId }) => ({ vaultId, ...(currentUserId ? { currentUserId } : {}) })), [sources])
  return { readModel, reader: readModel.primary, readModelView, sessionView, searchVaults }
}

// Re-exported for the app shell's event-time reads (one import there).
export { resolveReadModelView } from '../services/readModel/client/resolveView'
export { writeFollowUpReader } from '../services/readModel/client/writeFollowUpReader'
