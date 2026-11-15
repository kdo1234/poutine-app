import { useMemo } from 'react'
import type { ReadModelView } from '../services/readModel/client/types'
import type { ListVaultControls } from './listVaultControls'
import type { VaultSearchIndex } from './readModelGlobalSearchRows'
import type { MountedVaultsController } from './useMountedVaultsController'
import type { MergedListPaging } from './useMergedListPaging'

/**
 * The merged lists' vault controls (M2 step 7), or undefined while fewer than two vaults
 * are mounted with an index (`sessionView` reads one vault): each list's view honours its
 * vault filter (a one-vault session scope), creation goes through createInVault, paging
 * through the merged-list pager.
 */
export function useListVaultControls(input: {
  mountedVaults: Pick<MountedVaultsController, 'mounted' | 'vaultFilters' | 'setVaultFilter' | 'createInVault'>
  primaryVaultId: string
  /** The session-scoped view the main lists read (merged while several vaults have an index). */
  sessionView: ReadModelView
  /** Mounted vaults with an index, primary first (session order). */
  searchVaults: readonly VaultSearchIndex[]
  paging: MergedListPaging
}): ListVaultControls | undefined {
  const { mountedVaults: { mounted, vaultFilters, setVaultFilter, createInVault }, primaryVaultId, sessionView, searchVaults, paging } = input
  const merged = Array.isArray(sessionView.scope)
  return useMemo(() => {
    if (mounted.length < 2 || !merged) return undefined
    return {
      vaults: mounted.filter((vault) => vault.status === 'ready').map((vault) => ({ vaultId: vault.vaultId, name: vault.name })),
      primaryVaultId,
      filterFor: (listId) => vaultFilters[listId] ?? '',
      setFilter: setVaultFilter,
      createIn: createInVault,
      viewFor: (listId) => (vaultFilters[listId] ? sessionView.withScope([vaultFilters[listId]]) : sessionView),
      searchVaults: () => searchVaults,
      paging,
    }
  }, [createInVault, merged, mounted, paging, primaryVaultId, searchVaults, sessionView, setVaultFilter, vaultFilters])
}
