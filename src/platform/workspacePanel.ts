import type { ObjectKind } from '../domain/types'
import type { ObjectListSection } from '../domain/kindTypes.generated'
import type { TaskEvalNavTab } from '../domain/taskEvalNavTabs'
import type { UtilityPanelType } from '../domain/workspacePanelChrome'

/** A list tab's section: the three non-kind ones, and each kind's plural id. */
export type WorkspaceSection = 'chats' | 'calendar' | 'search' | ObjectListSection

export type HistoryPanelKind = ObjectKind | 'file'

/** Each kind's open tab: its id under `<kind>Id`. The saved layout check reads the same shape (src/platform/objectPanelShapes.generated.ts). */
type ObjectKindPanel = { [K in ObjectKind]: { id: string; vaultId: string; type: K } & Record<`${K}Id`, string> }[ObjectKind]

/**
 * Every panel is keyed by (vaultId, type, objectId). `vaultId` is required:
 * a panel's vault scope must never be ambient state shared across panels.
 */
export type WorkspacePanel =
  | ObjectKindPanel
  | { id: string; vaultId: string; type: 'welcome' }
  | { id: string; vaultId: string; type: 'chat'; chatId: string }
  | { id: string; vaultId: string; type: 'list'; section: WorkspaceSection }
  | { id: string; vaultId: string; type: 'date'; date: string }
  | { id: string; vaultId: string; type: 'eval'; evalTab: TaskEvalNavTab; filePath?: string }
  | { id: string; vaultId: string; type: 'raw'; title: string; text: string; sourceId: string; filePath?: string; editable?: boolean }
  | { id: string; vaultId: string; type: 'object-history'; title: string; kind: HistoryPanelKind; objectId: string; filePath: string }
  | { id: string; vaultId: string; type: 'report-compare'; leftReportId: string; rightReportId: string }
  | { id: string; vaultId: string; type: 'utility'; utility: UtilityPanelType }
  | { id: string; vaultId: string; type: 'browser'; url?: string; title?: string }

/** A window's sidebar as it was left (Y7), saved in its window session. */
export type SavedWindowSidebar = { width: number; collapsed: boolean }

export type PersistedTabLayout = {
  activeWorkspaceTabId: string
  activeRightWorkspaceTabIds: string[]
  rightWorkspaceTabGroups: string[][]
  workspaceGroupShares?: number[]
  workspacePanels: WorkspacePanel[]
}
