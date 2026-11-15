/** The owning vault of a session read-model row (undefined = the primary: single-vault rows carry no tag). */
export function rowVaultId(row: object): string | undefined {
  const vaultId = (row as { vaultId?: unknown }).vaultId
  return typeof vaultId === 'string' && vaultId ? vaultId : undefined
}
