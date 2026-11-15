import type { ReadModelView } from '../services/readModel/client/types'
import type { VaultSearchIndex } from './readModelGlobalSearchRows'
import type { MergedListPaging } from './useMergedListPaging'
import type { AppAction } from './appActions'

/**
 * The merged-list vault controls the list builders receive (multi-vault M2):
 * the mounted vaults, each list's vault filter, create-in-vault, the read-model view a
 * list reads through (its session scope, or its one filtered vault) and its cursor paging.
 * Absent / fewer than two vaults: lists behave as single-vault lists.
 */
export type ListVaultControls = {
  vaults: ReadonlyArray<{ vaultId: string; name: string }>
  primaryVaultId: string
  filterFor: (listId: string) => string
  setFilter: (listId: string, vaultId: string) => void
  /** Creates in the vault by running the app action there (data, so it runs with that vault's deps). */
  createIn: (vaultId: string, action: AppAction) => void
  /** The view a list reads: the session, or only the vault its filter names (rows still tagged). */
  viewFor: (listId: string) => ReadModelView
  /** Each mounted vault with an index, primary first, with the vault's own current user when its settings name one. */
  searchVaults: () => ReadonlyArray<VaultSearchIndex>
  paging: MergedListPaging
}
