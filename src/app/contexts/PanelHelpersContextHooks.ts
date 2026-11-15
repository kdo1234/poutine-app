import { createDomainContext } from './createDomainContext'
import type { PanelKitApi } from './PanelHelpersContextTypes'

export const [PanelKitInnerProvider, usePanelKit] = createDomainContext<PanelKitApi>('PanelKitProvider')
