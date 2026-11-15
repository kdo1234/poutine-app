import { vaultScopeSql, type ReadModelDb } from './vaultScope'
import { logRuntimeError } from '../logger'

/**
 * The index's own state per vault, not vault data (`index_state`): the vault commit every
 * change up to which the index holds (the boot's git catch-up, src/app/indexCatchUp.ts,
 * STORE-9). Writes stay with the index (`recordIndexedVaultCommit`, sqliteIndex.ts).
 */
export const indexedCommitKey = 'indexedCommit'

/** The vault commit the index holds every change of the read's vault up to, or null when it records none. */
export function indexedVaultCommitFromDb({ conn, scope }: ReadModelDb): string | null {
  try {
    const vaults = vaultScopeSql(scope)
    const value = conn.get(`select value from index_state where ${vaults.sql} and key = ?`, [...vaults.params, indexedCommitKey])?.value
    return typeof value === 'string' && value ? value : null
  } catch (error) {
    logRuntimeError('index.indexed_commit_read_failed', error)
    return null
  }
}
