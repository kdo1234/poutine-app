import { PenLine, RefreshCw, Share2, type LucideIcon } from 'lucide-react'

/**
 * The one Edit, Share and Refresh icons (E5: one icon, one meaning). Every panel draws
 * these actions with these; the no-restricted-imports block for lucide-react in
 * eslint.config.js bans importing the lucide originals anywhere else.
 */
export const EditActionIcon: LucideIcon = PenLine
export const ShareActionIcon: LucideIcon = Share2
export const RefreshActionIcon: LucideIcon = RefreshCw
