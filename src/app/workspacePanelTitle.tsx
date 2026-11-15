import { BadgeInfo, GitCompare, Globe, Text } from 'lucide-react'
import { type ReactNode } from 'react'
import { AssistantChatTabIcon } from '../components/lazyChatChrome'
import { ObjectKindIcon, ObjectReferenceKindIcon } from '../components/ObjectKindIcon'
import { objectReferenceKindNativeSymbol } from '../components/objectReferenceKindNativeSymbol'
import { CompareVsIcon, ComparisonDiamondsIcon, EvalQuestionIcon } from '../components/SidebarWorkflowIcons'
import { ObjectStatusIcon } from '../components/TaskStatusIcon'
import { objectStatusField, objectStatusNativeSymbol } from '../components/objectStatusSymbols'
import { formatLocalDate } from '../domain/dateDisplay'
import type { AnyObjectSummary, ObjectKind } from '../domain/types'
import { utilityPanelIcon, utilityPanelTitles } from '../domain/workspacePanelChrome'
import { evalFileName, evalPanelKindLabel } from '../eval/taskEvalPanelIds'
import type { SidebarWorkspaceSectionMeta } from './sidebarRegistry'
import type { UtilityPanelType, WorkspacePanel, WorkspaceSection } from './types'
import { isObjectWorkspacePanel, objectPanelObjectId, type ObjectWorkspacePanel } from '../platform/objectPanelIdentity'
import { objectKindNativeSymbol } from '../domain/objectKindConfig'
import { generatedNavigationRegistry } from '../domain/poutineRules'
import { objectDisplayTitleForKind } from '../domain/objectCreation'
import { kindNewLabel } from '../domain/kindLabels'
import { objectSchemas } from '../domain/objectSchemas'
import { panelTitleFor, type WorkspacePanelTitleDeps } from './kindBehaviors'
import { uiHooks } from './kindHooks/uiHooks.generated'

void uiHooks

export type { WorkspacePanelTitleDeps }

function genericObjectPanelTitle(kind: ObjectKind, objectId: string, deps: WorkspacePanelTitleDeps): string {
  const field = objectSchemas[kind].displayField
  const draftTitle = deps.draftField(objectId, field, '')
  const drafted = typeof draftTitle === 'string' ? draftTitle.trim() : ''
  if (drafted) return objectDisplayTitleForKind(kind, { id: objectId, [field]: drafted })
  const summary = deps.objectSummary?.(kind, objectId)
  if (summary?.kind === kind) {
    const title = objectDisplayTitleForKind(kind, summary)
    if (title !== objectDisplayTitleForKind(kind, { id: summary.id })) return title
  }
  return kindNewLabel(kind)
}

function computeObjectWorkspacePanelTitle(panel: ObjectWorkspacePanel, deps: WorkspacePanelTitleDeps): string {
  const objectId = objectPanelObjectId(panel) ?? ''
  const computer = panelTitleFor(panel.type) ?? ((id) => genericObjectPanelTitle(panel.type, id, deps))
  return computer(objectId, panel, deps)
}

export function computeWorkspacePanelTitle(panel: WorkspacePanel, deps: WorkspacePanelTitleDeps): string | undefined {
  const {
    workspaceSectionMeta,
  } = deps
  // Chat tab/nav titles come from the live assistant-ui thread store via <AssistantChatTabTitle>
  // (desktop tab) and <PhoneChatNavTitle> (iPhone native nav) — both under AssistantRuntimeBoundary.
  // This pure function runs above that boundary, so it only provides a fallback for non-title uses.
  if (panel.type === 'chat') return 'Chat'
  if (panel.type === 'welcome') return 'Welcome'
  if (panel.type === 'list') {
    const title = workspaceSectionMeta[panel.section].title
    const instance = panel.id.match(/^list:[^:]+:(\d+)$/)?.[1]
    const baseTitle = panel.section === 'calendar' && deps.calendarAnchor
      ? `${title} · ${formatLocalDate(deps.calendarAnchor, 'monthYear')}`
      : title
    return instance ? `${baseTitle} ${instance}` : baseTitle
  }
  if (panel.type === 'eval') return panel.filePath ? `${evalPanelKindLabel(panel.evalTab)} · ${evalFileName(panel.filePath)}` : evalPanelKindLabel(panel.evalTab)
  if (panel.type === 'utility') return utilityPanelTitles[panel.utility]
  if (panel.type === 'date') return formatLocalDate(panel.date, 'weekdayDate')
  if (panel.type === 'raw') return panel.title
  if (panel.type === 'object-history') return panel.title
  if (panel.type === 'report-compare') return 'Compare runs'
  if (panel.type === 'browser') return panel.title || 'Browser'
  if (isObjectWorkspacePanel(panel)) return computeObjectWorkspacePanelTitle(panel, deps)
  return undefined
}

function computeWorkspacePanelTooltip(panel: WorkspacePanel, deps: WorkspacePanelTitleDeps): string | undefined {
  if (panel.type === 'eval' && panel.filePath) return `${evalPanelKindLabel(panel.evalTab)} · ${panel.filePath}`
  if (panel.type === 'raw' && panel.filePath) return `${panel.title} · ${panel.filePath}`
  if (panel.type === 'object-history') return `${panel.title} · ${panel.filePath}`
  const title = computeWorkspacePanelTitle(panel, deps)
  return typeof title === 'string' ? title : undefined
}

export interface WorkspacePanelIconDeps {
  workspaceSectionMeta: Record<WorkspaceSection, SidebarWorkspaceSectionMeta>
  draftField: (id: string, field: string, fallback: unknown) => unknown
  objectSummary?: (kind: ObjectKind, id: string) => AnyObjectSummary | null
}

/** An object panel's status (its kind's status field): the draft's, else the indexed object's; undefined when the kind has none. */
function objectPanelStatus(panel: ObjectWorkspacePanel, deps: WorkspacePanelIconDeps): { status: string } | undefined {
  const field = objectStatusField(panel.type)
  if (!field) return undefined
  const objectId = objectPanelObjectId(panel) ?? ''
  const summary = deps.objectSummary?.(panel.type, objectId) as Record<string, unknown> | null | undefined
  const status = deps.draftField(objectId, field.key, undefined) ?? summary?.[field.key]
  return { status: typeof status === 'string' ? status : '' }
}

export function computeWorkspacePanelIcon(panel: WorkspacePanel, deps: WorkspacePanelIconDeps): ReactNode {
  const { workspaceSectionMeta } = deps
  if (panel.type === 'chat') return <AssistantChatTabIcon size={14} />
  if (panel.type === 'welcome') return <BadgeInfo size={14} />
  if (panel.type === 'list') return workspaceSectionMeta[panel.section].icon
  if (panel.type === 'eval') {
    if (panel.evalTab === 'model-comparison') return <CompareVsIcon size={14} />
    if (panel.evalTab === 'eval') return <EvalQuestionIcon size={14} />
    return <ComparisonDiamondsIcon size={14} />
  }
  if (panel.type === 'utility') return utilityPanelIcon(panel.utility, 14)
  if (panel.type === 'date') return <ObjectReferenceKindIcon kind="day" size={14} />
  if (panel.type === 'browser') return <Globe size={14} />
  if (panel.type === 'raw') return <Text size={14} />
  if (panel.type === 'object-history' || panel.type === 'report-compare') return <GitCompare size={14} />
  const status = isObjectWorkspacePanel(panel) ? objectPanelStatus(panel, deps) : undefined
  if (status && isObjectWorkspacePanel(panel)) return <ObjectStatusIcon kind={panel.type} status={status.status} size={14} />
  return <ObjectKindIcon kind={panel.type} size={14} />
}

export function computeWorkspacePanelNativeIcon(panel: WorkspacePanel, deps: WorkspacePanelIconDeps): string {
  if (panel.type === 'chat') return objectReferenceKindNativeSymbol('chat')
  if (panel.type === 'welcome') return 'info.circle'
  if (panel.type === 'list') return nativeSymbolForWorkspaceSection(panel.section)
  if (panel.type === 'eval') {
    if (panel.evalTab === 'model-comparison') return 'vs'
    if (panel.evalTab === 'eval') return 'questionmark'
    return 'diamond'
  }
  if (panel.type === 'utility') return nativeSymbolForUtilityPanel(panel.utility)
  if (panel.type === 'date') return objectReferenceKindNativeSymbol('day')
  if (panel.type === 'browser') return 'globe'
  if (panel.type === 'raw') return 'text.alignleft'
  if (panel.type === 'object-history' || panel.type === 'report-compare') return 'square.split.2x1'
  const status = isObjectWorkspacePanel(panel) ? objectPanelStatus(panel, deps) : undefined
  const statusSymbol = status && isObjectWorkspacePanel(panel) ? objectStatusNativeSymbol(panel.type, status.status) : ''
  return statusSymbol || objectKindNativeSymbol(panel.type)
}

function nativeSymbolForUtilityPanel(utility: UtilityPanelType): string {
  if (utility === 'jobs') return 'bolt'
  if (utility === 'schema') return 'tablecells'
  if (utility === 'sql') return 'cylinder'
  if (utility === 'model-info') return 'brain'
  if (utility === 'history') return 'arrow.trianglehead.branch'
  if (utility === 'docs') return 'lifepreserver'
  if (utility === 'lan-sync') return 'wifi'
  if (utility === 'settings') return 'gearshape'
  if (utility === 'tabs') return 'poutine.tabs.stack'
  if (utility === 'files') return 'list.bullet.indent'
  if (utility === 'integrity') return 'checkmark.shield'
  if (utility === 'flashcards') return 'repeat'
  if (utility === 'learn') return 'lightbulb'
  return 'square'
}

/** The list section's SF Symbol: the navigation registry's `listSymbol` (descriptor `[navigation] listSfSymbol`, default the kind's `sfSymbol`). */
function nativeSymbolForWorkspaceSection(section: WorkspaceSection): string {
  const registered = (generatedNavigationRegistry.objects as Partial<Record<string, { display: { listSymbol?: string } }>>)[section]?.display.listSymbol
  return registered || 'square'
}

/**
 * Bundle title/tooltip/icon computers with a shared deps closure.
 * Caller-side AppShell wires once, then passes the trio to WorkspaceTabs/etc.
 */
export function makeWorkspacePanelChrome(deps: WorkspacePanelTitleDeps & WorkspacePanelIconDeps) {
  return {
    workspacePanelTitle: (panel: WorkspacePanel) => computeWorkspacePanelTitle(panel, deps),
    workspacePanelTooltip: (panel: WorkspacePanel) => computeWorkspacePanelTooltip(panel, deps),
    workspacePanelIcon: (panel: WorkspacePanel) => computeWorkspacePanelIcon(panel, deps),
    workspacePanelNativeIcon: (panel: WorkspacePanel) => computeWorkspacePanelNativeIcon(panel, deps),
  }
}
