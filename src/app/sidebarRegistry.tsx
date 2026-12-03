import type { ReactNode } from 'react'
import { dueFlashcardBadgeCount, type DueCardCountAnswer } from './flashcardReviewModel'
import {
  Paperclip,
  Bell,
  Wifi,
  LifeBuoy,
  BookText,
  Brain,
  CalendarClock,
  CalendarDays,
  FileText,
  Folder,
  Mic,
  User,
  Database,
  FolderTree,
  GitCommitVertical,
  Layers,
  Lightbulb,
  Repeat,
  MessageSquare,
  Search,
  Settings,
  ShieldCheck,
  SquarePen,
  TableProperties,
  Zap,
  GraduationCap,
  CalendarCheck,
  Package,
  ScrollText,
  FileChartColumn,
  Network,
} from 'lucide-react'
import { generatedSidebarContextMenuRules, generatedSidebarItems, type SidebarContextMenuRule } from '../domain/poutineRules'
import { getDeviceClass, type DeviceClass } from './deviceClass'
import { objectOpenMenuActions } from '../menu/objectOpen.gen'
import { openActionModes } from './openModeForClick'
import { platformCapabilities, platformUiPolicy, type PlatformCapabilities, type PlatformCapabilityName, type PlatformUiPolicy } from './platformPolicy'
import { objectKindDisplayName, objectKindDisplayNameForNewAction, objectKindForNewAction } from '../domain/objectKindConfig'
import { globalSearchKindOptions } from '../domain/objectListConfig'
import type { NewObjectActionId } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import type { WorkspaceSearchKind } from '../services/sqliteIndex'
import { TaskStatusIcon } from '../components/TaskStatusIcon'
import { CompareVsIcon, ComparisonDiamondsIcon, EvalQuestionIcon } from '../components/SidebarWorkflowIcons'
import type { TaskEvalViewerTab, UtilityPanelType, WorkspaceOpenMode, WorkspacePanel, WorkspaceSection } from './types'

// Action IDs are known at the time the YAML files were written; keep a union
// for type-safety at call sites while leaving `string` for forward-compat.
export type SidebarActionId =
  | 'navigate.chats' | 'navigate.people' | 'navigate.projects' | 'navigate.tasks'
  | 'navigate.notes' | 'navigate.transcripts' | 'navigate.papers' | 'navigate.calendar'
  | 'navigate.sources' | 'navigate.routines' | 'navigate.reports' | 'navigate.attachments' | 'navigate.cards' | 'navigate.studies' | 'navigate.teams' | 'navigate.learndays' | 'navigate.learnpacks' | 'navigate.search'
  | 'utility.settings' | 'utility.docs' | 'utility.history' | 'utility.sync'
  | 'utility.modelInfo' | 'utility.jobs' | 'utility.schema' | 'utility.sql' | 'utility.files' | 'utility.flashcards'
  | 'eval.pairs' | 'eval.extractor' | 'eval.models'
  | 'toggle.alerts'
  | (string & Record<never, never>)  // keep string-assignable for runtime values

export type SidebarNewActionId = NewObjectActionId

export type SidebarIconName =
  | 'bell' | 'folder' | 'mic' | 'task-status' | 'user' | 'brain' | 'calendar-clock' | 'calendar-days' | 'file-text' | 'paperclip'
  | 'book-text' | 'compare-sparkles' | 'compare-vs' | 'comparison-diamonds' | 'database' | 'eval-check' | 'eval-question'
  | 'folder-tree' | 'git-commit-vertical' | 'layers' | 'life-buoy' | 'lightbulb'
  | 'message-square' | 'none' | 'repeat' | 'search' | 'settings' | 'shield-check'
  | 'square-pen' | 'table-properties' | 'wifi' | 'zap'
 | 'graduation-cap' | 'calendar-check' | 'package' | 'scroll-text' | 'file-chart-column' | 'network'


export type SidebarUtilityItem = {
  id: string
  kind: 'utility' | 'eval'
  label: string
  iconName: SidebarIconName
  countKey?: string
  utility: string
  actionId: SidebarActionId
  view: UtilityPanelType | TaskEvalViewerTab
  advancedOnly: boolean
  sidebarOrder: number
  showInSidebar: boolean
  icon: ReactNode
}



export function utilityRowsForMode<T extends { advancedOnly?: boolean }>(
  rows: readonly (readonly T[])[],
  advancedOnly: boolean,
): T[][] {
  const items = rows.flat().filter((item) => Boolean(item.advancedOnly) === advancedOnly)
  const nextRows: T[][] = []
  for (let index = 0; index < items.length; index += 2) nextRows.push(items.slice(index, index + 2))
  return nextRows
}

export type SidebarCreateAction = {
  actionId: SidebarNewActionId
  ariaLabel: string
}

export type SidebarFilterKind = ObjectKind | 'search'

export type SidebarWorkspaceSectionMeta = {
  title: string
  icon: ReactNode
  searchLabel: string
  searchPlaceholder: string
}

export type SidebarSearchKindOption = {
  kind: WorkspaceSearchKind
  label: string
}

type SidebarPlatform = DeviceClass

/** The capability rows are per host family (platform-capabilities.yaml): mac, windows, ipad, iphone. */
function capabilityRowFor(platform: SidebarPlatform) {
  return platformUiPolicy(platform)
}

// Convenience type names for the runtime sidebar items
type SidebarRawItem = typeof generatedSidebarItems[number]
type SidebarRawObjectListItem = Extract<SidebarRawItem, { kind: 'objectList' }>
type SidebarRawUtilityItem = Extract<SidebarRawItem, { kind: 'utility' | 'eval' }>

/** Every object list section, including those with no sidebar row (Reports: "All runs" inside Routines). */
function sidebarObjectListItems() {
  return generatedSidebarItems
    .filter((item): item is SidebarRawObjectListItem => item.kind === 'objectList')
    .sort((left, right) => left.sidebarOrder - right.sidebarOrder)
    .map((item) => ({
      ...item,
      section: item.section as WorkspaceSection,
      icon: iconForSidebarName(item.iconName as SidebarIconName),
      newIcon: item.newIconName ? iconForSidebarName(item.newIconName as SidebarIconName) : null,
    }))
}

export function sidebarPrimaryItems() {
  return sidebarObjectListItems().filter((item) => item.showInSidebar)
}

/**
 * Utility panels whose sidebar entry requires a host capability. Entries with
 * no mapping are always shown. See `platformCapabilities()` in platformPolicy.
 */
const requiredCapabilityForUtilityView: Partial<Record<string, PlatformCapabilityName>> = {
  'lan-sync': 'lanSync',
}

export function sidebarUtilityRows(options: { advancedMode: boolean; activeBackgroundJobCount: number; dueFlashcardCount?: number | null | DueCardCountAnswer; capabilities?: PlatformCapabilities; remoteSync?: boolean }) {
  const capabilities = options.capabilities ?? platformCapabilities()
  const remoteSync = options.remoteSync ?? false
  const dueCount = dueFlashcardBadgeCount(options.dueFlashcardCount)
  const items = generatedSidebarItems
    .filter((item): item is SidebarRawUtilityItem => item.kind === 'utility' || item.kind === 'eval')
    .filter((item) => item.showInSidebar)
    .filter((item) => options.advancedMode || !item.advancedOnly)
    .filter((item) => item.id !== 'settings')
    .filter((item) => {
      if (String(item.view) === 'lan-sync') return Boolean(capabilities.lanSync) || remoteSync
      const required = requiredCapabilityForUtilityView[String(item.view)]
      return required === undefined || capabilities[required]
    })
    .sort((left, right) => left.sidebarOrder - right.sidebarOrder)
    .map((item): SidebarUtilityItem => ({
      ...item,
      view: item.view as UtilityPanelType | TaskEvalViewerTab,
      label: item.countKey === 'activeBackgroundJobCount'
        ? `${item.label} (${options.activeBackgroundJobCount})`
        : item.countKey === 'dueFlashcardCount' && (dueCount ?? 0) > 0
          ? `${item.label} (${dueCount})`
          : item.label,
      icon: iconForSidebarName(item.iconName as SidebarIconName),
      iconName: item.iconName as SidebarIconName,
    }))

  const rows: SidebarUtilityItem[][] = []
  for (let index = 0; index < items.length; index += 2) rows.push(items.slice(index, index + 2))
  return rows
}

export function sidebarSettingsItem() {
  const item = generatedSidebarItems.find((candidate) => candidate.id === 'settings')
  if (!item || item.kind !== 'utility') throw new Error('Generated sidebar registry is missing settings.')
  return {
    ...item,
    view: item.view as UtilityPanelType,
    icon: iconForSidebarName(item.iconName as SidebarIconName),
  }
}

export function sidebarWorkspaceSectionMeta(): Record<WorkspaceSection, SidebarWorkspaceSectionMeta> {
  return Object.fromEntries(sidebarObjectListItems().map((item) => [item.section, {
    title: item.label,
    icon: item.icon,
    searchLabel: sidebarSearchLabel(item.section),
    searchPlaceholder: 'Search',
  }])) as Record<WorkspaceSection, SidebarWorkspaceSectionMeta>
}

/**
 * The sidebar menu's rows. A row naming an open placement (`action: open.*`) takes its label, mode and
 * platform from the menu-actions registry (objectOpen surface), so the iPhone shows Open and Replace
 * only, as the object menu does (R26d, P2); the other rows are the navigation registry's own.
 */
function sidebarMenuRows(rules: readonly SidebarContextMenuRule[], platform: SidebarPlatform) {
  const capabilities = capabilityRowFor(platform)
  const menuPlatform = platform === 'iphone' ? 'phone' : 'desktop'
  return rules.flatMap((item) => {
    if (item.action) {
      const action = objectOpenMenuActions.find((candidate) => candidate.id === item.action)
      if (!action || (action.platform !== 'all' && action.platform !== menuPlatform)) return []
      return [{ id: action.id, label: action.label, mode: openActionModes[action.id], action: undefined, disabled: false }]
    }
    return [{
      id: item.id ?? '',
      label: item.label ?? '',
      mode: item.mode as WorkspaceOpenMode | undefined,
      action: item.handler === 'navigation.focusOpenTab' ? 'focus-open-tab' as const : undefined,
      disabled: !sidebarContextMenuRuleEnabled(item.enableWhen, capabilities),
    }]
  })
}

export function sidebarPlacementMenuOptions(platform: SidebarPlatform = getDeviceClass()) {
  return sidebarMenuRows(generatedSidebarContextMenuRules.placement, platform).map(({ id, label, mode, disabled }) => ({ id, label, mode, disabled }))
}

export function sidebarListMenuOptions(section: WorkspaceSection, panels: WorkspacePanel[], platform: SidebarPlatform = getDeviceClass()) {
  const openListPanel = panels.find((panel) => panel.type === 'list' && panel.section === section)
  const rules = openListPanel
    ? generatedSidebarContextMenuRules.objectList.opened
    : generatedSidebarContextMenuRules.objectList.unopened
  return { openListPanel, options: sidebarMenuRows(rules, platform) }
}

export function sidebarActionTarget(actionId: SidebarActionId) {
  const utilityItem = generatedSidebarItems.find((item): item is SidebarRawUtilityItem => (item.kind === 'utility' || item.kind === 'eval') && item.actionId === actionId)
  if (utilityItem?.kind === 'utility') return { kind: 'utility' as const, view: utilityItem.view as UtilityPanelType }
  if (utilityItem?.kind === 'eval') return { kind: 'eval' as const, view: utilityItem.view as TaskEvalViewerTab }
  if (actionId.startsWith('navigate.')) return { kind: 'navigate' as const, section: actionId.replace(/^navigate\./, '') as WorkspaceSection }
  return { kind: 'unknown' as const }
}

export function sidebarCreateActionForSection(section: WorkspaceSection): SidebarCreateAction | null {
  const item = generatedSidebarItems.find((candidate): candidate is SidebarRawObjectListItem => candidate.kind === 'objectList' && candidate.section === section)
  if (!item?.newActionId) return null
  return {
    actionId: item.newActionId as SidebarNewActionId,
    ariaLabel: `New ${objectKindDisplayNameForNewAction(item.newActionId).toLowerCase()}`,
  }
}

export function sidebarSectionForNewAction(actionId: SidebarNewActionId): WorkspaceSection | null {
  const item = generatedSidebarItems.find((candidate): candidate is SidebarRawObjectListItem => candidate.kind === 'objectList' && candidate.newActionId === actionId)
  return item ? item.section as WorkspaceSection : null
}

export function sidebarFilterKindForSection(section: WorkspaceSection): SidebarFilterKind | null {
  if (section === 'search') return 'search'
  return objectKindForSidebarSection(section)
}

export function objectKindForSidebarSection(section: WorkspaceSection): ObjectKind | null {
  const item = generatedSidebarItems.find((candidate) => candidate.kind === 'objectList' && candidate.section === section)
  if (!item || !('newActionId' in item) || !item.newActionId) return null
  return objectKindForNewAction(item.newActionId)
}

export function objectKindForSidebarLabel(label: string): ObjectKind | null {
  const normalized = label.trim().toLowerCase()
  const item = generatedSidebarItems.find((candidate) => candidate.kind === 'objectList' && candidate.label.toLowerCase() === normalized)
  if (!item || !('newActionId' in item) || !item.newActionId) return null
  return objectKindForNewAction(item.newActionId)
}

export function sidebarSearchLabel(section: WorkspaceSection) {
  const item = generatedSidebarItems.find((candidate) => candidate.kind === 'objectList' && candidate.section === section)
  if (section === 'calendar') return 'Filter calendar items'
  if (section === 'search') return 'Search vault'
  return `Search ${item?.label.toLowerCase() ?? section}`
}

export function sidebarSectionForSearchKind(kind: WorkspaceSearchKind): WorkspaceSection {
  if (kind === 'chat') return 'chats'
  const item = generatedSidebarItems.find((candidate): candidate is SidebarRawObjectListItem => candidate.kind === 'objectList' && candidate.newActionId === `new.${kind}`)
  return (item?.section ?? `${kind}s`) as WorkspaceSection
}

export function sidebarSearchKindOptions(): SidebarSearchKindOption[] {
  return globalSearchKindOptions()
}

export function sidebarSingularLabelForSearchKind(kind: WorkspaceSearchKind) {
  if (kind === 'chat') return 'Chat'
  return objectKindDisplayName(kind)
}

function sidebarContextMenuRuleEnabled(enableWhen: string | undefined, platform: PlatformUiPolicy) {
  if (!enableWhen || enableWhen === 'true') return true
  if (enableWhen === 'platform.supportsMultiplePanelGroups') return platform?.supportsMultiplePanelGroups ?? false
  throw new Error(`The sidebar menu condition "${enableWhen}" is not one this build understands (src/app/sidebarRegistry.tsx).`)
}

export function sidebarContextMenuRuleEnabledForTests(enableWhen: string | undefined, platform: PlatformUiPolicy): boolean {
  return sidebarContextMenuRuleEnabled(enableWhen, platform)
}

const DEFAULT_ICON_PROPS: { size: number; strokeWidth?: number } = { size: 16 }

/** An object kind's navigation icon (its descriptor's `lucideIcon`), e.g. for list meta items (KIND-2). */
export function iconForObjectKind(kind: ObjectKind, iconProps: { size: number; strokeWidth?: number } = DEFAULT_ICON_PROPS) {
  const item = generatedSidebarItems.find((entry) => 'newActionId' in entry && entry.newActionId === `new.${kind}`)
  return iconForSidebarName(item?.iconName as SidebarIconName | undefined, iconProps)
}

/** The one sidebar icon mapping, shared by the desktop sidebar and the iPhone slide-out menu. */
export function iconForSidebarName(name: SidebarIconName | 'plus' | undefined, iconProps: { size: number; strokeWidth?: number } = DEFAULT_ICON_PROPS) {
  if (!name || name === 'none' || name === 'plus') return null
  const symbolProps = { size: iconProps.size }
  switch (name) {
    case 'bell': return <Bell {...iconProps} />
    case 'life-buoy': return <LifeBuoy {...iconProps} />
    case 'book-text': return <BookText {...iconProps} />
    case 'brain': return <Brain {...iconProps} />
    case 'calendar-clock': return <CalendarClock {...iconProps} />
    case 'calendar-days': return <CalendarDays {...iconProps} />
    case 'folder': return <Folder {...iconProps} />
    case 'mic': return <Mic {...iconProps} />
    case 'user': return <User {...iconProps} />
    case 'task-status': return <TaskStatusIcon size={iconProps.size} />
    case 'file-text': return <FileText {...iconProps} />
    case 'paperclip': return <Paperclip {...iconProps} />
    case 'layers': return <Layers {...iconProps} />
    case 'lightbulb': return <Lightbulb {...iconProps} />
    case 'repeat': return <Repeat {...iconProps} />
    case 'graduation-cap': return <GraduationCap {...iconProps} />
    case 'calendar-check': return <CalendarCheck {...iconProps} />
    case 'package': return <Package {...iconProps} />
    case 'scroll-text': return <ScrollText {...iconProps} />
    case 'file-chart-column': return <FileChartColumn {...iconProps} />
    case 'network': return <Network {...iconProps} />
    case 'compare-sparkles':
    case 'compare-vs': return <CompareVsIcon {...symbolProps} />
    case 'comparison-diamonds': return <ComparisonDiamondsIcon {...symbolProps} />
    case 'database': return <Database {...iconProps} />
    case 'eval-check':
    case 'eval-question': return <EvalQuestionIcon {...symbolProps} />
    case 'folder-tree': return <FolderTree {...iconProps} />
    case 'git-commit-vertical': return <GitCommitVertical {...iconProps} />
    case 'message-square': return <MessageSquare {...iconProps} />
    case 'search': return <Search {...iconProps} />
    case 'settings': return <Settings {...iconProps} />
    case 'shield-check': return <ShieldCheck {...iconProps} />
    case 'square-pen': return <SquarePen {...iconProps} />
    case 'table-properties': return <TableProperties {...iconProps} />
    case 'wifi': return <Wifi {...iconProps} />
    case 'zap': return <Zap {...iconProps} />
  }
}
