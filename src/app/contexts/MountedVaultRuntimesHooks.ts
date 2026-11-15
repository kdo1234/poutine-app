import { createDomainContext } from './createDomainContext'
import { type MountedVaultRuntimesApi } from '../mountedVaultRuntime'

export const [MountedVaultRuntimesInnerProvider, useMountedVaultRuntimes] = createDomainContext<MountedVaultRuntimesApi>('MountedVaultRuntimesProvider')
