import { createElement, type ReactNode } from 'react'
import { Brain, Database, FolderTree, GitCommitVertical, LifeBuoy, Lightbulb, Repeat, Settings, ShieldCheck, TableProperties, Wifi, Zap, type LucideIcon } from 'lucide-react'

export type UtilityPanelType = 'tabs' | 'jobs' | 'schema' | 'sql' | 'docs' | 'history' | 'lan-sync' | 'settings' | 'model-info' | 'files' | 'integrity' | 'flashcards' | 'learn'

export const utilityPanelTitles: Record<UtilityPanelType, string> = {
  tabs: 'Tabs',
  jobs: 'Jobs',
  schema: 'Schema',
  sql: 'SQL',
  'model-info': 'Models',
  history: 'History',
  docs: 'Guides',
  'lan-sync': 'Sync',
  settings: 'Settings',
  files: 'Files',
  integrity: 'Integrity',
  flashcards: 'Review',
  learn: 'Learn',
}

/** Utility panels whose content belongs to the open vault: their header names it. */
const vaultScopedUtilities = new Set<UtilityPanelType>(['lan-sync', 'history', 'files', 'integrity'])

/**
 * Header label naming the open vault on vault-scoped utility panels (passed
 * as the panel shell's `kindLabel`, so the phone header reads "Family · Sync"
 * while the panel's accessible title stays "Sync"). undefined otherwise.
 */
export function utilityPanelVaultLabel(utility: UtilityPanelType, vaultName: string): string | undefined {
  const name = vaultName.trim()
  return name && vaultScopedUtilities.has(utility) ? name : undefined
}

const lucideUtilityIcon = (Icon: LucideIcon) => (size: number): ReactNode => createElement(Icon, { size })

const utilityPanelIcons: Record<UtilityPanelType, (size: number) => ReactNode> = {
  tabs: (size) => createElement(TabsStackIcon, { size }),
  jobs: lucideUtilityIcon(Zap),
  schema: lucideUtilityIcon(TableProperties),
  sql: lucideUtilityIcon(Database),
  'model-info': lucideUtilityIcon(Brain),
  history: lucideUtilityIcon(GitCommitVertical),
  docs: lucideUtilityIcon(LifeBuoy),
  'lan-sync': lucideUtilityIcon(Wifi),
  settings: lucideUtilityIcon(Settings),
  files: lucideUtilityIcon(FolderTree),
  integrity: lucideUtilityIcon(ShieldCheck),
  flashcards: lucideUtilityIcon(Repeat),
  learn: lucideUtilityIcon(Lightbulb),
}

export function utilityPanelIcon(utility: UtilityPanelType, size: number): ReactNode {
  return utilityPanelIcons[utility](size)
}

function TabsStackIcon({ size = 16, strokeWidth = 1.75 }: { size?: number; strokeWidth?: number }) {
  return createElement(
    'svg',
    {
      'aria-hidden': 'true',
      fill: 'none',
      height: size,
      stroke: 'currentColor',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      strokeWidth,
      viewBox: '0 0 24 24',
      width: size,
    },
    createElement('rect', { x: '8', y: '4', width: '12', height: '12', rx: '2' }),
    createElement('rect', { x: '4', y: '8', width: '12', height: '12', rx: '2' }),
  )
}
