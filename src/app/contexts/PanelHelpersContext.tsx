import { useMemo, type ReactNode } from 'react'
import { PanelKitInnerProvider } from './PanelHelpersContextHooks'
import type { PanelKitApi } from './PanelHelpersContextTypes'

/**
 * Single PanelKit provider rendered inside AppShellInner. Receives the
 * closure-dependent render helpers as props and exposes them via context.
 */
export interface PanelKitProviderProps extends PanelKitApi {
  children: ReactNode
}

export function PanelKitProvider({ children, ...helpers }: PanelKitProviderProps) {
  const value = useMemo<PanelKitApi>(() => ({
    ...helpers,
  // Context value identity is intentionally keyed to the explicit helper props below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [
    helpers.renderObjectHeaderActions,
    helpers.renderObjectHeaderMeta,
    helpers.renderPanelExpandAction,
    helpers.renderPanelFindBar,
    helpers.rawButton,
    helpers.renderRelatedNewButton,
    helpers.renderRelatedSection,
    helpers.renderRelatedObjectsSection,
    helpers.renderSchemaInput,
    helpers.renderReferenceOpenButton,
    helpers.objectReferenceLabel,
    helpers.renderPeopleObjectReferenceInput,
    helpers.dictatePersonIntoField,
    helpers.addPeopleToField,
    helpers.removePersonFromField,
    helpers.transcription,
  ])
  return <PanelKitInnerProvider value={value}>{children}</PanelKitInnerProvider>
}
