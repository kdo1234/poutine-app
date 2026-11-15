import { useMemo, type ReactNode } from 'react'
import { NavigationInnerProvider } from './NavigationContextHooks'
import type { NavigationApi } from './NavigationContextTypes'

/**
 * Single Navigation provider rendered inside AppShellInner. Receives the
 * closure-dependent navigation mutators as props and exposes them via context.
 */
export interface NavigationProviderProps extends NavigationApi {
  children: ReactNode
}

export function NavigationProvider({ children, ...helpers }: NavigationProviderProps) {
  const value = useMemo<NavigationApi>(() => ({
    ...helpers,
  // Context value identity is intentionally keyed to the explicit helper props below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [
    helpers.openObjectKindPanel,
    helpers.openObjectLinkMenu,
    helpers.openNamedObjectDraft,
    helpers.openRawObjectText,
    helpers.openReportComparePanel,
    helpers.navActions,
    helpers.setFocusedWorkspacePanelId,
  ])
  return <NavigationInnerProvider value={value}>{children}</NavigationInnerProvider>
}
