import { createDomainContext } from './createDomainContext'
import type { VaultSettingsApi } from './VaultSettingsContextTypes'

export const [VaultSettingsInnerProvider, useVaultSettings] = createDomainContext<VaultSettingsApi>('VaultSettingsProvider')
