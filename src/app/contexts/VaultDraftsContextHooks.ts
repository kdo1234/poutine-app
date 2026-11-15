import { createDomainContext } from './createDomainContext'
import type { VaultDraftsApi, VaultDraftsCoreApi } from './VaultDraftsContextTypes'

export const [VaultDraftsCoreInnerProvider, useVaultDraftsCore] = createDomainContext<VaultDraftsCoreApi>('VaultDraftsCoreProvider')
export const [VaultDraftsInnerProvider, useVaultDrafts] = createDomainContext<VaultDraftsApi>('VaultDraftsProvider')
