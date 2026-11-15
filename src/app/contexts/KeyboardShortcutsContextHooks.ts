import { createDomainContext } from './createDomainContext'
import type { KeyboardShortcutsApi } from './KeyboardShortcutsContextTypes'

export const [KeyboardShortcutsInnerProvider, ] = createDomainContext<KeyboardShortcutsApi>('KeyboardShortcutsProvider')
