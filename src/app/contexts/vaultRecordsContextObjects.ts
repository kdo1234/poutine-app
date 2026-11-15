import { createDomainContext } from './createDomainContext'
import type { VaultRecordsApi, VaultRecordsCoreApi, VaultRecordPanelHelpers } from './VaultRecordsContextTypes'

export const [CoreInnerProvider, useVaultRecordsCore] = createDomainContext<VaultRecordsCoreApi>('VaultRecordsCoreProvider')
export const [FullInnerProvider, useVaultRecords] = createDomainContext<VaultRecordsApi>('VaultRecordsProvider')
export const [PanelHelpersInnerProvider, useVaultRecordPanelHelpers] = createDomainContext<VaultRecordPanelHelpers>('VaultRecordPanelHelpersProvider')
