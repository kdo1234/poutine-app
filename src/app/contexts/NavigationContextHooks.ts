import { useContext } from 'react'
import { createDomainContext } from './createDomainContext'
import type { NavigationApi } from './NavigationContextTypes'

const [NavigationInnerProvider, useNavigation, NavigationContext] = createDomainContext<NavigationApi>('NavigationProvider')
export { NavigationInnerProvider, useNavigation }

/** Null outside NavigationProvider. A view rendered in a note round-trip has no shell. */
export function useOptionalNavigation(): NavigationApi | null {
  return useContext(NavigationContext)
}
