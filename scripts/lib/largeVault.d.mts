export type LargeVaultCounts = { people: number; projects: number; tasks: number; notes: number }
/** Splits `objects` into 5% people, 5% projects, 60% tasks and 30% notes. */
export function largeVaultCounts(objects: number): LargeVaultCounts
/** Seeds `objects` synthetic, cross-linked objects into an empty vault; returns the per-kind counts. */
export function seedLargeVault(vaultPath: string, options?: { objects?: number }): LargeVaultCounts
