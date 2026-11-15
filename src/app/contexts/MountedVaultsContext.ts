import { useContext } from 'react'
import { createDomainContext } from './createDomainContext'
import type { MountedVaultsController } from '../useMountedVaultsController'

/** The window's mounted-vault controller (multi-vault M2; src/app/useMountedVaultsController.ts). */
const [MountedVaultsProvider, , MountedVaultsContext] = createDomainContext<MountedVaultsController>('MountedVaultsProvider')
export { MountedVaultsProvider }

/** The controller, or null outside an app shell (component tests, previews). */
export function useOptionalMountedVaults(): MountedVaultsController | null {
  return useContext(MountedVaultsContext)
}
