import type { VaultBootApi } from './useVaultBoot'

/** The vault operations other hooks call through a ref; the missing-folder state reaches the chrome as a prop. */
export type VaultOpsHandle = Omit<VaultBootApi, 'unavailableVaultFolder'>
