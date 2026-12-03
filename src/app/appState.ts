import { catalogRemoteDefault, catalogRemoteModels, mlxModelCatalog } from '../config/appConfig'
import { isPersistedHarness } from '../domain/harnessRegistry'
import { pairedOllamaDeviceId } from '../domain/pairedOllama'
import { generatedSidebarItems } from '../domain/poutineRules'
import { settingFromRaw } from '../domain/settings/readSetting'
import { registerSettingParser } from '../domain/settings/settingRegistries'
import { densityForDeviceClass } from '../domain/uiDensity'
import { defaultOllamaBaseUrl, normalizedOllamaBaseUrl } from '../services/ai'
import type { ModelConfig, ObjectKind, TranscriptBackend, TranscriptLanguage, UsageRecord, UsageTotals } from '../domain/types'
import { isMobileDeviceClass, type DeviceClass } from './deviceClass'
import { defaultDesktopModelForMemory, defaultMobileMlxModelIdForDeviceClass } from './defaultModelPolicy'
import { hostSystemMemoryBytes } from '../platform/hostBridge'
import type { AppTheme, AppThemePreference, LayoutDensity, PersistedTabLayout, TaskEvalViewerTab, UtilityPanelType, WorkspacePanel, WorkspaceSection } from './types'
import { isPoutineId } from '../domain/ids'
import { isObjectWorkspacePanel, objectPanelObjectId } from '../platform/objectPanelIdentity'
import { isFiniteNumber } from '../domain/unknownText'
import { clamp } from '../domain/clamp'

export const minSidebarWidth = 112
export const maxSidebarWidth = 340
const sidebarDefaultWidthByDensity: Record<LayoutDensity, number> = {
  dense: 240,
  medium: 260,
  comfy: 280,
}
const sidebarAutoMaxWidthByDensity: Record<LayoutDensity, number> = {
  dense: 320,
  medium: 330,
  comfy: 340,
}
const defaultFontScaleByDeviceClass: Record<DeviceClass, number> = {
  mac: 1,
  windows: 1,
  linux: 1,
  ipad: 1.08,
  iphone: 1.16,
}
export const defaultSidebarWidth = sidebarDefaultWidthByDensity.dense
export const defaultWorkspaceSplitPercent = 50
const minWorkspaceSplitPercent = 25
const maxWorkspaceSplitPercent = 75
export const minWorkspaceGroupShare = 12

export const emptyUsageTotals: UsageTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  cachedTokenRecords: 0,
}

export function usageTotalsFromSettings(value: unknown): UsageTotals {
  if (!value || typeof value !== 'object') return emptyUsageTotals
  const totals = value as Partial<UsageTotals>
  return {
    inputTokens: isFiniteNumber(totals.inputTokens) ? totals.inputTokens : 0,
    outputTokens: isFiniteNumber(totals.outputTokens) ? totals.outputTokens : 0,
    cachedTokens: isFiniteNumber(totals.cachedTokens) ? totals.cachedTokens : 0,
    cachedTokenRecords: isFiniteNumber(totals.cachedTokenRecords) ? totals.cachedTokenRecords : 0,
  }
}

export function themeFromSettings(value: unknown): AppThemePreference {
  return settingFromRaw('theme', value)
}

export function resolveThemePreference(preference: AppThemePreference, systemTheme: AppTheme): AppTheme {
  return preference === 'system' ? systemTheme : preference
}

export function defaultLayoutDensityForDeviceClass(deviceClass: DeviceClass): LayoutDensity {
  return densityForDeviceClass(deviceClass)
}

export function layoutDensityFromSettings(value: unknown, deviceClass: DeviceClass): LayoutDensity {
  return settingFromRaw('layoutDensity', value, { deviceClass })
}

export function clampFontScalePercent(value: number) {
  return settingFromRaw('fontScalePercent', value)
}

export function fontScalePercentFromSettings(value: unknown) {
  return settingFromRaw('fontScalePercent', value)
}

export function defaultFontScaleForDeviceClass(deviceClass: DeviceClass) {
  return defaultFontScaleByDeviceClass[deviceClass]
}

/**
 * The one type-scale owner (X7, SM6): the device's default scale times the OS text size
 * (`systemTextScale`, Dynamic Type on iOS) is the base, and the Text Size setting is an offset
 * on top of it.
 */
export function effectiveFontScale(deviceClass: DeviceClass, percent: number, systemTextScale = 1) {
  return Math.round(defaultFontScaleForDeviceClass(deviceClass) * systemTextScale * (1 + clampFontScalePercent(percent) / 100) * 10_000) / 10_000
}

export function transcriptBackendFromSettings(value: unknown, deviceClass: DeviceClass = 'mac'): TranscriptBackend {
  return settingFromRaw('transcriptBackend', value, { deviceClass })
}

export function transcriptLanguageFromSettings(value: unknown): TranscriptLanguage {
  return settingFromRaw('transcriptLanguage', value)
}

export function transcriptOnDeviceOnlyFromSettings(value: unknown) {
  return settingFromRaw('transcriptOnDeviceOnly', value)
}

export function notificationsEnabledFromSettings(value: unknown) {
  return settingFromRaw('notificationsEnabled', value)
}

export function lockEnabledFromSettings(value: unknown) {
  return settingFromRaw('lockEnabled', value)
}

export function lockTimeoutFromSettings(value: unknown): import('./types').LockTimeout {
  return settingFromRaw('lockTimeout', value)
}

/** First-run model: catalog fit on desktop RAM, and on mobile available memory (see defaultModelPolicy). */
export function defaultModelForDeviceClass(
  deviceClass: DeviceClass = 'mac',
  totalMemoryBytes: number | null = hostSystemMemoryBytes(),
  availableBytes?: number | null,
): ModelConfig {
  if (isMobileDeviceClass(deviceClass)) return { provider: 'mlx', model: defaultMobileMlxModelIdForDeviceClass(deviceClass, availableBytes) }
  return defaultDesktopModelForMemory(totalMemoryBytes)
}

export function ollamaBaseUrlFromSettings(value: unknown) {
  return settingFromRaw('ollamaBaseUrl', value)
}

/** '' is a valid stored value meaning semantic-search embeddings are disabled. */
export function embeddingModelFromSettings(value: unknown) {
  return settingFromRaw('embeddingModel', value)
}

/**
 * The curated default a saved remote model id resolves to when the catalog no longer lists it
 * (AI9: a stale id is a setting, so there is no mapping table), or null. A provider the catalog
 * curates no default for (an Azure deployment, an OpenAI-compatible endpoint) keeps any saved id.
 */
function catalogReplacementForSavedModel(saved: Pick<ModelConfig, 'provider' | 'model'>): ModelConfig | null {
  const fallback = catalogRemoteDefault(saved.provider)
  if (!fallback) return null
  return catalogRemoteModels.some((entry) => entry.provider === saved.provider && entry.model === saved.model) ? null : fallback
}

/** A saved selection whose id left the catalog: the saved id and its replacement (the one-time notice's facts). */
export function staleSavedModel(value: unknown): { saved: string; replacement: ModelConfig } | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<ModelConfig>
  const model = typeof candidate.model === 'string' ? candidate.model.trim() : ''
  if (!model || !isPersistedHarness(candidate.provider)) return null
  const replacement = catalogReplacementForSavedModel({ provider: candidate.provider, model })
  return replacement ? { saved: model, replacement } : null
}

export function modelFromSettings(
  value: unknown,
  deviceClass: DeviceClass = 'mac',
  totalMemoryBytes: number | null = hostSystemMemoryBytes(),
  availableBytes?: number | null,
): ModelConfig {
  const defaultModel = defaultModelForDeviceClass(deviceClass, totalMemoryBytes, availableBytes)
  if (!value || typeof value !== 'object') return defaultModel
  const candidate = value as Partial<ModelConfig>
  if (isMobileDeviceClass(deviceClass)) {
    // A saved MLX id that left the phone catalog (E4 dropped Llama-3.2-1B and
    // Qwen2.5-1.5B) falls back to the device default instead of an unusable model.
    const savedMlxId = candidate.provider === 'mlx' && typeof candidate.model === 'string' ? candidate.model.trim() : ''
    if (savedMlxId && mlxModelCatalog.some((entry) => entry.id === savedMlxId)) {
      return { provider: 'mlx', model: savedMlxId }
    }
    // Other Ollama and coding-agent ids stay dropped. A paired Mac's (the encrypted LAN
    // relay, src/domain/pairedOllama.ts) does not: it is the only Ollama a phone uses.
    if (candidate.provider === 'ollama' && typeof candidate.model === 'string' && candidate.model.trim()) {
      const baseUrl = typeof candidate.baseUrl === 'string' && candidate.baseUrl.trim()
        ? normalizedOllamaBaseUrl(candidate.baseUrl)
        : ''
      if (pairedOllamaDeviceId(baseUrl)) {
        return { provider: 'ollama', model: candidate.model.trim(), baseUrl }
      }
    }
    return defaultModel
  }
  if (candidate.provider === 'ollama' && typeof candidate.model === 'string' && candidate.model.trim()) {
    const explicitBaseUrl = typeof candidate.baseUrl === 'string' && candidate.baseUrl.trim()
      ? normalizedOllamaBaseUrl(candidate.baseUrl)
      : ''
    return {
      provider: 'ollama',
      model: candidate.model.trim(),
      ...(explicitBaseUrl && explicitBaseUrl !== defaultOllamaBaseUrl ? { baseUrl: explicitBaseUrl } : {}),
    }
  }
  if (candidate.provider === 'mlx' && typeof candidate.model === 'string' && candidate.model.trim()) {
    return {
      provider: 'mlx',
      model: candidate.model.trim(),
    }
  }
  // Remote catalog entries, including the Mac-only coding agents and the
  // Python agent: match a catalog row when possible; a curated provider's id the
  // catalog no longer lists resolves to its default; otherwise keep the persisted
  // config. Phone and iPad return above, before this branch.
  if (isPersistedHarness(candidate.provider) && typeof candidate.model === 'string' && candidate.model.trim()) {
    const replacement = catalogReplacementForSavedModel({ provider: candidate.provider, model: candidate.model.trim() })
    if (replacement) return replacement
    const remoteMatch = catalogRemoteModels.find((model) => (
      model.provider === candidate.provider
      && model.model === candidate.model
      && (candidate.baseUrl === undefined || model.baseUrl === candidate.baseUrl)
    ))
    if (remoteMatch) return remoteMatch
    return {
      provider: candidate.provider,
      model: candidate.model.trim(),
      ...(typeof candidate.baseUrl === 'string' && candidate.baseUrl.trim() ? { baseUrl: candidate.baseUrl.trim() } : {}),
    }
  }
  return defaultModel
}

export function clampSidebarWidth(width: number) {
  return clamp(Math.round(width), minSidebarWidth, maxSidebarWidth)
}

export function defaultSidebarWidthForLayoutDensity(density: LayoutDensity) {
  return sidebarDefaultWidthByDensity[density]
}

export function sidebarAutoWidthFromContent(measuredWidth: number, density: LayoutDensity) {
  return Math.min(
    sidebarAutoMaxWidthByDensity[density],
    Math.max(defaultSidebarWidthForLayoutDensity(density), minSidebarWidth, Math.ceil(measuredWidth)),
  )
}

export function persistableWorkspaceListSections(): WorkspaceSection[] {
  return generatedSidebarItems
    .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'objectList' }> => item.kind === 'objectList')
    .filter((item) => item.showInSidebar)
    .map((item) => item.section as WorkspaceSection)
}

export function persistableUtilityPanelTypes(): UtilityPanelType[] {
  return ['tabs', ...generatedSidebarItems
    .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'utility' | 'eval' }> => item.kind === 'utility')
    .map((item) => item.view as UtilityPanelType)]
}

export function persistableTaskEvalTabs(): TaskEvalViewerTab[] {
  const generatedEvalTabs = generatedSidebarItems
    .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'utility' | 'eval' }> => item.kind === 'eval')
    .map((item) => item.view as TaskEvalViewerTab)
  return ['test-gen', ...generatedEvalTabs]
}

export function clampWorkspaceSplitPercent(percent: number) {
  return clamp(Math.round(percent), minWorkspaceSplitPercent, maxWorkspaceSplitPercent)
}

function defaultWorkspaceGroupShares(groupCount: number, splitPercent: number) {
  if (groupCount <= 0) return []
  if (groupCount === 2) return [clampWorkspaceSplitPercent(splitPercent), 100 - clampWorkspaceSplitPercent(splitPercent)]
  return Array.from({ length: groupCount }, () => 100 / groupCount)
}

export function normalizeWorkspaceGroupShares(shares: number[], groupCount: number, splitPercent: number) {
  if (shares.length !== groupCount || shares.some((share) => !isFiniteNumber(share) || share <= 0)) {
    return defaultWorkspaceGroupShares(groupCount, splitPercent)
  }
  const total = shares.reduce((sum, share) => sum + share, 0)
  if (total <= 0) return defaultWorkspaceGroupShares(groupCount, splitPercent)
  return shares.map((share) => (share / total) * 100)
}

export function resizeWorkspaceGroupShares(startShares: number[], dividerIndex: number, deltaPercent: number) {
  const leftIndex = dividerIndex
  const rightIndex = dividerIndex + 1
  const leftStart = startShares[leftIndex] ?? 0
  const rightStart = startShares[rightIndex] ?? 0
  const pairTotal = leftStart + rightStart
  if (pairTotal <= 0) return startShares
  const minShare = Math.min(minWorkspaceGroupShare, pairTotal / 2)
  const nextLeft = Math.min(pairTotal - minShare, Math.max(minShare, leftStart + deltaPercent))
  const next = [...startShares]
  next[leftIndex] = nextLeft
  next[rightIndex] = pairTotal - nextLeft
  return next
}

function persistedWorkspaceGroupSharesFromLayout(value: unknown, groupCount: number) {
  if (!Array.isArray(value) || value.length !== groupCount) return undefined
  if (value.some((share) => !isFiniteNumber(share) || share <= 0)) return undefined
  const shares = value.filter(isFiniteNumber)
  return normalizeWorkspaceGroupShares(shares, groupCount, defaultWorkspaceSplitPercent)
}

export function persistedTabLayoutFromSettings(value: unknown): PersistedTabLayout | null {
  if (!value || typeof value !== 'object') return null
  const layout = value as Partial<PersistedTabLayout>
  if (!Array.isArray(layout.workspacePanels)) return null
  const workspacePanels = layout.workspacePanels.filter(isPersistableWorkspacePanel).map(withoutBacklinkHighlight)
  const panelIds = new Set(workspacePanels.map((panel) => panel.id))
  const rightWorkspaceTabGroups = Array.isArray(layout.rightWorkspaceTabGroups)
    ? layout.rightWorkspaceTabGroups
      .map((group) => Array.isArray(group) ? group.filter((id): id is string => typeof id === 'string' && panelIds.has(id)) : [])
      .filter((group) => group.length > 0)
    : []
  const activeRightWorkspaceTabIds = Array.isArray(layout.activeRightWorkspaceTabIds)
    ? layout.activeRightWorkspaceTabIds.filter((id): id is string => typeof id === 'string' && panelIds.has(id))
    : []
  const [firstPanel] = workspacePanels
  if (!firstPanel) return null
  const activeWorkspaceTabId = typeof layout.activeWorkspaceTabId === 'string' && panelIds.has(layout.activeWorkspaceTabId)
    ? layout.activeWorkspaceTabId
    : firstPanel.id
  const sanitizedLayout = {
    activeWorkspaceTabId,
    activeRightWorkspaceTabIds,
    rightWorkspaceTabGroups,
    workspacePanels,
  }
  const workspaceGroupShares = persistedWorkspaceGroupSharesFromLayout(layout.workspaceGroupShares, tabGroupCountForLayout(sanitizedLayout))
  return {
    ...sanitizedLayout,
    ...(workspaceGroupShares ? { workspaceGroupShares } : {}),
  }
}

export function isPersistableWorkspacePanel(value: unknown): value is WorkspacePanel {
  if (!value || typeof value !== 'object') return false
  const panel = value as Partial<WorkspacePanel>
  if (typeof panel.id !== 'string' || typeof panel.type !== 'string') return false
  if (panel.type === 'welcome') return false
  if (panel.type === 'chat') {
    const chatId = (panel as { chatId?: unknown }).chatId
    return typeof chatId === 'string' && isPoutineId(chatId, 'chat') && panel.id === `chat:${chatId}`
  }
  if (panel.type === 'list') return persistableWorkspaceListSections().includes(String((panel as { section?: unknown }).section) as WorkspaceSection)
  if (isObjectWorkspacePanel(panel as WorkspacePanel)) {
    // An object tab is restored by its object's id only. A tab naming anything else (a project
    // panel saved under the project's name by an older build) is dropped, never resolved by name.
    // Its panel id is its kind and object id, as every opener builds it: a tab saved under
    // another id is dropped, never restored as a second panel of the object.
    const objectId = objectPanelObjectId(panel as WorkspacePanel)
    return objectId !== null && isPoutineId(objectId, (panel as WorkspacePanel).type as ObjectKind) && panel.id === `${panel.type}:${objectId}`
  }
  if (panel.type === 'date') return typeof (panel as { date?: unknown }).date === 'string'
  if (panel.type === 'eval') return persistableTaskEvalTabs().includes(String((panel as { evalTab?: unknown }).evalTab) as TaskEvalViewerTab)
  if (panel.type === 'raw') return typeof (panel as { title?: unknown }).title === 'string' && typeof (panel as { sourceId?: unknown }).sourceId === 'string'
  if (panel.type === 'utility') return persistableUtilityPanelTypes().includes(String((panel as { utility?: unknown }).utility) as UtilityPanelType)
  if (panel.type === 'browser') {
    const url = (panel as { url?: unknown }).url
    const title = (panel as { title?: unknown }).title
    return (url === undefined || typeof url === 'string') && (title === undefined || typeof title === 'string')
  }
  return false
}

/** "Show in note" marks a line on the open note panel. The saved tab layout does not keep it. */
function withoutBacklinkHighlight(panel: WorkspacePanel): WorkspacePanel {
  if (!('highlightLine' in panel)) return panel
  const { highlightLine: _line, ...rest } = panel
  return rest
}

/**
 * The layout a window session saves: without the tab of an object the vault does not hold
 * yet (a "New project" panel's provisional project), whose draft a restore could not bring
 * back. Groups, active tabs and widths are laid out as after closing it.
 */
export function persistableTabLayout(layout: PersistedTabLayout, isUnsavedObjectPanel: (panel: WorkspacePanel) => boolean): PersistedTabLayout {
  const workspacePanels = layout.workspacePanels.map(withoutBacklinkHighlight)
  const base = workspacePanels.every((panel, index) => panel === layout.workspacePanels[index]) ? layout : { ...layout, workspacePanels }
  const dropIds = new Set(base.workspacePanels.filter((panel) => objectPanelObjectId(panel) && isUnsavedObjectPanel(panel)).map((panel) => panel.id))
  if (dropIds.size === 0) return base
  const next = layoutAfterClosing({ ...base, focusedWorkspacePanelId: '' }, dropIds)
  const shares = layout.workspaceGroupShares
  const sameGroupCount = tabGroupCountForLayout(next) === tabGroupCountForLayout(layout)
  return currentTabLayout({
    activeWorkspaceTabId: next.activeWorkspaceTabId,
    activeRightWorkspaceTabIds: next.activeRightWorkspaceTabIds,
    rightWorkspaceTabGroups: next.rightWorkspaceTabGroups,
    workspacePanels: next.workspacePanels,
    ...(shares && sameGroupCount ? { workspaceGroupShares: shares } : {}),
  })
}

function currentTabLayout(input: PersistedTabLayout): PersistedTabLayout {
  return {
    activeWorkspaceTabId: input.activeWorkspaceTabId,
    activeRightWorkspaceTabIds: input.activeRightWorkspaceTabIds,
    rightWorkspaceTabGroups: input.rightWorkspaceTabGroups,
    ...(input.workspaceGroupShares && input.workspaceGroupShares.length > 0 ? { workspaceGroupShares: input.workspaceGroupShares } : {}),
    workspacePanels: input.workspacePanels,
  }
}

export function tabGroupCountForLayout(layout: Pick<PersistedTabLayout, 'rightWorkspaceTabGroups' | 'workspacePanels'>) {
  const rightIds = new Set(layout.rightWorkspaceTabGroups.flat())
  const hasLeftGroup = layout.workspacePanels.some((panel) => !rightIds.has(panel.id))
  return (hasLeftGroup ? 1 : 0) + layout.rightWorkspaceTabGroups.length
}

export function persistedTabCount(layout: PersistedTabLayout) {
  return layout.workspacePanels.length
}

export function defaultRightTabGroupsForLayout(layout: Pick<PersistedTabLayout, 'rightWorkspaceTabGroups' | 'workspacePanels'>) {
  const explicitIds = uniqueInOrder(layout.rightWorkspaceTabGroups.flat())
  const fallbackIds = uniqueInOrder([
    ...explicitIds,
    ...layout.workspacePanels
      .filter((panel) => panel.type !== 'list')
      .map((panel) => panel.id),
  ])
  return (explicitIds.length > 0 ? layout.rightWorkspaceTabGroups : fallbackIds.map((id) => [id]))
    .map((group) => uniqueInOrder(group))
    .filter((group) => group.length > 0)
}

export function defaultLeftTabIdForLayout(layout: Pick<PersistedTabLayout, 'workspacePanels'>, rightGroups: string[][], preferredId?: string) {
  const rightIds = rightGroups.flat()
  const rightIdSet = new Set(rightIds)
  const leftPanels = layout.workspacePanels.filter((panel) => !rightIdSet.has(panel.id))
  if (preferredId && leftPanels.some((panel) => panel.id === preferredId)) return preferredId
  return leftPanels[0]?.id ?? ''
}

/** The open tabs and their arrangement: the slice of workspace state closing tabs changes. */
export type WorkspaceTabLayoutState = {
  workspacePanels: WorkspacePanel[]
  rightWorkspaceTabGroups: string[][]
  activeWorkspaceTabId: string
  activeRightWorkspaceTabIds: string[]
  focusedWorkspacePanelId: string
}

/** Right tab groups without `ids` (one id or a set), empty groups dropped. */
export function tabGroupsWithout(groups: readonly (readonly string[])[], ids: string | ReadonlySet<string>): string[][] {
  const removed = typeof ids === 'string' ? (id: string) => id === ids : (id: string) => ids.has(id)
  return groups.map((group) => group.filter((id) => !removed(id))).filter((group) => group.length > 0)
}

/**
 * Each surviving right group's active tab after closing `closeIds`: the group's active
 * tab while it stays open, else the group's last tab. Active ids stay aligned with the
 * groups they belonged to when a group closes entirely.
 */
export function activeRightTabIdsAfterClosing(groups: readonly (readonly string[])[], activeIds: readonly string[], closeIds: ReadonlySet<string>): string[] {
  return groups
    .map((group, index) => ({ group: group.filter((id) => !closeIds.has(id)), active: activeIds[index] }))
    .filter(({ group }) => group.length > 0)
    .map(({ group, active }) => active && group.includes(active) ? active : group.at(-1) ?? '')
}

/**
 * The tab layout after closing `closeIds` (one owner for every close path: the tab menu,
 * the panel close button, the group close menus). The left group keeps its active tab
 * unless it closed (then its last remaining tab); each right group keeps its active tab
 * or falls back to its last. Focus stays on a surviving focused tab; when the focused
 * tab closes it moves to the tab that became active in the same group, then to any
 * active tab, then to the last open tab.
 */
export function layoutAfterClosing(layout: WorkspaceTabLayoutState, closeIds: ReadonlySet<string>): WorkspaceTabLayoutState {
  const workspacePanels = layout.workspacePanels.filter((panel) => !closeIds.has(panel.id))
  const rightWorkspaceTabGroups = tabGroupsWithout(layout.rightWorkspaceTabGroups, closeIds)
  const rightIds = new Set(rightWorkspaceTabGroups.flat())
  const leftPanelIds = workspacePanels.filter((panel) => !rightIds.has(panel.id)).map((panel) => panel.id)
  const activeWorkspaceTabId = closeIds.has(layout.activeWorkspaceTabId) ? leftPanelIds.at(-1) ?? '' : layout.activeWorkspaceTabId
  const activeRightWorkspaceTabIds = activeRightTabIdsAfterClosing(layout.rightWorkspaceTabGroups, layout.activeRightWorkspaceTabIds, closeIds)
  const focused = layout.focusedWorkspacePanelId
  const lastPanelId = workspacePanels.at(-1)?.id ?? ''
  if (focused && workspacePanels.some((panel) => panel.id === focused)) {
    return { workspacePanels, rightWorkspaceTabGroups, activeWorkspaceTabId, activeRightWorkspaceTabIds, focusedWorkspacePanelId: focused }
  }
  const focusedGroup = layout.rightWorkspaceTabGroups.find((group) => group.includes(focused))
  const sameGroupActive = focusedGroup
    ? activeRightWorkspaceTabIds.find((id) => focusedGroup.includes(id)) ?? ''
    : layout.workspacePanels.some((panel) => panel.id === focused) ? activeWorkspaceTabId : ''
  const focusedWorkspacePanelId = sameGroupActive || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId || lastPanelId
  return { workspacePanels, rightWorkspaceTabGroups, activeWorkspaceTabId, activeRightWorkspaceTabIds, focusedWorkspacePanelId }
}

/** What one usage record adds to the usage totals: the entries a window adds in main's settings queue (ST1). */
export function usageRecordTotalsDelta(record: UsageRecord): UsageTotals {
  return {
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    cachedTokens: record.cachedTokens ?? 0,
    cachedTokenRecords: record.cachedTokens === undefined ? 0 : 1,
  }
}

export function addUsageRecordToTotals(totals: UsageTotals, record: UsageRecord): UsageTotals {
  const delta = usageRecordTotalsDelta(record)
  return {
    inputTokens: totals.inputTokens + delta.inputTokens,
    outputTokens: totals.outputTokens + delta.outputTokens,
    cachedTokens: totals.cachedTokens + delta.cachedTokens,
    cachedTokenRecords: totals.cachedTokenRecords + delta.cachedTokenRecords,
  }
}

function uniqueInOrder(values: string[]) {
  return Array.from(new Set(values))
}

declare module '../domain/settings/settingTypes' {
  interface CustomSettingValues {
    selectedModel: ModelConfig
    usageTotals: UsageTotals
  }
}

registerSettingParser('selectedModel', (raw, context) => modelFromSettings(raw, context.deviceClass))
registerSettingParser('usageTotals', (raw) => usageTotalsFromSettings(raw))
