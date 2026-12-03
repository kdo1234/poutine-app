import type { PersistedTabLayout, SavedWindowSidebar, WorkspacePanel, WorkspaceSection } from './workspacePanel'
import type { TaskEvalNavTab as TaskEvalViewerTab } from '../domain/taskEvalNavTabs'
import type { UtilityPanelType } from '../domain/workspacePanelChrome'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectPanelIdKey, objectPanelObjectId } from './objectPanelIdentity'
import { sameVaultRoot } from '../domain/vaultEventRouting'
import { vaultIdForPath, vaultNameFromPath } from '../domain/vaultPathIdentity'
import { isRecord, isFiniteNumber, isStringArray } from '../domain/unknownText'
import { registerSettingParser } from '../domain/settings/settingRegistries'

export { vaultIdForPath, vaultNameFromPath }

export type VaultRecord = {
  id: string
  name: string
  path: string
  lastOpenedAt?: string
}

type SavedTab = {
  id: string
  type: string
  objectId?: string
  /**
   * Owning vault (Phase 8 D2). Additive: tabs saved by older builds have no
   * vaultId and hydrate with the window's primary vault, so existing
   * sessions load unchanged; older builds ignore the field.
   */
  vaultId?: string
  state?: unknown
}

export type SavedTabGroup = {
  id: string
  /** The left group, or one of the right groups: a restore keeps every group on its side. */
  side?: 'left' | 'right'
  width: number
  activeTabId?: string
  tabs: SavedTab[]
}

export type SavedWindowSession = {
  id: string
  vaultId: string
  /**
   * The window's mounted vault set, primary (`vaultId`) first (multi-vault
   * D1). Additive and only present with more than one vault: a one-vault
   * session stays byte-identical and older builds keep opening `vaultId`.
   */
  vaultIds?: string[]
  bounds?: SavedWindowBounds
  /** The sidebar as this window left it (Y7): restored at boot, before the content measures it again. */
  sidebar?: SavedWindowSidebar
  groups: SavedTabGroup[]
  lastFocusedAt?: string
}

/** A window's frame; maximized and full screen (SM11) keep the frame they leave back to. */
export type SavedWindowBounds = {
  x: number
  y: number
  width: number
  height: number
  isMaximized?: boolean
  isFullScreen?: boolean
}

/** A saved frame as main restores it, or null when it is not one: whole pixels, at least 1 by 1. */
export function savedWindowBoundsFromValue(value: unknown): SavedWindowBounds | null {
  if (!isRecord(value)) return null
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.width) || !isFiniteNumber(value.height)) return null
  return {
    x: Math.round(value.x),
    y: Math.round(value.y),
    width: Math.max(1, Math.round(value.width)),
    height: Math.max(1, Math.round(value.height)),
    ...(value.isMaximized === true ? { isMaximized: true } : {}),
    ...(value.isFullScreen === true ? { isFullScreen: true } : {}),
  }
}

export function savedWindowSidebarFromValue(value: unknown): SavedWindowSidebar | undefined {
  if (!isRecord(value) || !isFiniteNumber(value.width) || value.width <= 0 || typeof value.collapsed !== 'boolean') return undefined
  return { width: Math.round(value.width), collapsed: value.collapsed }
}

export type AppSettingsWithVaultIdentity = {
  lastFocusedWindowId?: string
  lastActiveVaultId?: string
  vaults: Record<string, VaultRecord>
  windows: Record<string, SavedWindowSession>
}

export function vaultRecordForPath(path: string, now?: string): VaultRecord {
  const normalizedPath = path.trim()
  return {
    id: vaultIdForPath(normalizedPath),
    name: vaultNameFromPath(normalizedPath),
    path: normalizedPath,
    ...(now ? { lastOpenedAt: now } : {}),
  }
}

export function vaultRecordDisplayName(vault: VaultRecord | undefined) {
  if (!vault) return ''
  return vault.name?.trim() || vaultNameFromPath(vault.path)
}

function objectIdForPanel(panel: WorkspacePanel) {
  const objectId = objectPanelObjectId(panel)
  if (objectId !== null) return objectId
  if (panel.type === 'chat') return panel.chatId
  if (panel.type === 'date') return panel.date
  if (panel.type === 'list') return panel.section
  if (panel.type === 'utility') return panel.utility
  if (panel.type === 'eval') return panel.filePath ?? panel.evalTab
  if (panel.type === 'raw') return panel.sourceId
  return undefined
}

function savedTabTypeForPanel(panel: WorkspacePanel) {
  if (panel.type === 'list') return `${panel.section}-list`
  return panel.type
}

function savedTabStateForPanel(panel: WorkspacePanel) {
  if (panel.type === 'raw') {
    return {
      title: panel.title,
      text: panel.text,
      ...(panel.filePath ? { filePath: panel.filePath } : {}),
      ...(panel.editable ? { editable: true } : {}),
    }
  }
  if (panel.type === 'eval' && panel.filePath) return { filePath: panel.filePath }
  return undefined
}

function savedTabFromPanel(panel: WorkspacePanel): SavedTab | null {
  const savedTab: SavedTab = {
    id: panel.id,
    type: savedTabTypeForPanel(panel),
    objectId: objectIdForPanel(panel),
    ...(panel.vaultId ? { vaultId: panel.vaultId } : {}),
    state: savedTabStateForPanel(panel),
  }
  return panelFromSavedTab(savedTab, panel.vaultId) ? savedTab : null
}

/** Hydrates a saved tab; tabs saved without a vaultId get the window's primary vault. */
function panelFromSavedTab(tab: SavedTab, fallbackVaultId: string): WorkspacePanel | null {
  const objectId = typeof tab.objectId === 'string' ? tab.objectId : ''
  const vaultId = typeof tab.vaultId === 'string' && tab.vaultId ? tab.vaultId : fallbackVaultId
  if (!objectId && !tab.type.endsWith('-list')) return null
  if (tab.type.endsWith('-list')) {
    const section = tab.type.slice(0, -'-list'.length)
    return { id: tab.id, vaultId, type: 'list', section: section as WorkspaceSection }
  }
  if (tab.type === 'chat') return { id: tab.id, vaultId, type: 'chat', chatId: objectId }
  if (isObjectKind(tab.type)) {
    return { id: tab.id, vaultId, type: tab.type, [objectPanelIdKey(tab.type)]: objectId } as WorkspacePanel
  }
  if (tab.type === 'utility') return { id: tab.id, vaultId, type: 'utility', utility: objectId as UtilityPanelType }
  if (tab.type === 'eval') {
    return {
      id: tab.id,
      vaultId,
      type: 'eval',
      evalTab: objectId as TaskEvalViewerTab,
      ...(isRecord(tab.state) && typeof tab.state.filePath === 'string' ? { filePath: tab.state.filePath } : {}),
    }
  }
  if (tab.type === 'date') return { id: tab.id, vaultId, type: 'date', date: objectId }
  if (tab.type === 'raw' && isRecord(tab.state)) {
    return {
      id: tab.id,
      vaultId,
      type: 'raw',
      title: typeof tab.state.title === 'string' ? tab.state.title : objectId,
      text: typeof tab.state.text === 'string' ? tab.state.text : '',
      sourceId: objectId,
      ...(typeof tab.state.filePath === 'string' ? { filePath: tab.state.filePath } : {}),
      ...(tab.state.editable === true ? { editable: true } : {}),
    }
  }
  return null
}

function groupWidthAt(layout: PersistedTabLayout, index: number) {
  const share = layout.workspaceGroupShares?.[index]
  return isFiniteNumber(share) && share > 0 ? share : 100
}

export function savedGroupsFromTabLayout(layout: PersistedTabLayout): SavedTabGroup[] {
  const rightIds = new Set(layout.rightWorkspaceTabGroups.flat())
  const leftTabs = layout.workspacePanels.filter((panel) => !rightIds.has(panel.id))
  const originalHasLeftGroup = leftTabs.length > 0
  const groups: SavedTabGroup[] = []
  const leftSavedTabs = leftTabs.map(savedTabFromPanel).filter((tab): tab is SavedTab => Boolean(tab))
  const [firstLeftTab] = leftSavedTabs
  if (firstLeftTab) {
    const leftSavedTabIds = new Set(leftSavedTabs.map((tab) => tab.id))
    groups.push({
      id: 'group_1',
      side: 'left',
      width: groupWidthAt(layout, 0),
      activeTabId: leftSavedTabIds.has(layout.activeWorkspaceTabId) ? layout.activeWorkspaceTabId : firstLeftTab.id,
      tabs: leftSavedTabs,
    })
  }
  layout.rightWorkspaceTabGroups.forEach((group, index) => {
    const tabs = group
      .map((id) => layout.workspacePanels.find((panel) => panel.id === id))
      .filter((panel): panel is WorkspacePanel => Boolean(panel))
      .map(savedTabFromPanel)
      .filter((tab): tab is SavedTab => Boolean(tab))
    if (tabs.length === 0) return
    const savedTabIds = new Set(tabs.map((tab) => tab.id))
    const activeTabId = layout.activeRightWorkspaceTabIds[index]
    groups.push({
      id: `group_${groups.length + 1}`,
      side: 'right',
      width: groupWidthAt(layout, originalHasLeftGroup ? index + 1 : index),
      activeTabId: activeTabId && savedTabIds.has(activeTabId) ? activeTabId : tabs.at(-1)?.id,
      tabs,
    })
  })
  return groups
}

export function tabLayoutFromSavedGroups(groups: SavedTabGroup[], vaultId = ''): PersistedTabLayout | null {
  // A group restores only on the side it was saved on; a group that names no side (an older
  // session) is not restored (session state is not vault data: no compatibility path).
  const sidedGroups = groups.filter((group) => group.side === 'left' || group.side === 'right')
  const panels = sidedGroups.flatMap((group) => group.tabs.map((tab) => panelFromSavedTab(tab, vaultId))).filter((panel): panel is WorkspacePanel => Boolean(panel))
  if (panels.length === 0) return null
  const leftGroup = sidedGroups.find((group) => group.side === 'left')
  const rightGroups = sidedGroups.filter((group) => group.side === 'right')
  return {
    activeWorkspaceTabId: leftGroup?.activeTabId || leftGroup?.tabs[0]?.id || '',
    activeRightWorkspaceTabIds: rightGroups.map((group) => group.activeTabId || group.tabs.at(-1)?.id || '').filter(Boolean),
    rightWorkspaceTabGroups: rightGroups.map((group) => group.tabs.map((tab) => tab.id)).filter((group) => group.length > 0),
    workspaceGroupShares: sidedGroups.map((group) => group.width).filter((width) => isFiniteNumber(width) && width > 0),
    workspacePanels: panels,
  }
}

/** Registry records from a mounted-vaults save request (well-formed only), keyed by id. */
export function vaultRecordsFromRequest(records: unknown): Record<string, VaultRecord> {
  const next: Record<string, VaultRecord> = {}
  if (!Array.isArray(records)) return next
  for (const record of records) {
    if (!isRecord(record) || typeof record.id !== 'string' || !record.id.trim() || typeof record.path !== 'string' || !record.path.trim()) continue
    next[record.id] = {
      id: record.id,
      name: typeof record.name === 'string' && record.name.trim() ? record.name.trim() : vaultNameFromPath(record.path),
      path: record.path,
    }
  }
  return next
}

/**
 * The registry with `record` as the one record of its folder (J1-1). A vault's record is keyed
 * by the id the window reads it under: the path-derived id until settings.yaml carries a
 * stamped `vaultId`, then that id. A record of the same folder under another id is the same
 * vault before it was stamped: it goes, and nothing is rewritten from it. `C:\Vault` and
 * `C:/Vault` are that same folder (PORT-1). A record already under `record.id` for a different
 * folder is kept as it is, so a copy can never take over another folder's record. When that id
 * already names this folder and no other id of the folder is dropped, the registry object is
 * unchanged.
 */
export function registryWithVaultRecord(vaults: Record<string, VaultRecord>, record: VaultRecord): Record<string, VaultRecord> {
  const path = record.path.trim()
  const existing = vaults[record.id]
  if (existing && !sameVaultRoot(existing.path, path)) return vaults
  const next: Record<string, VaultRecord> = {}
  let replaced: VaultRecord | undefined
  let dropped = false
  for (const [id, entry] of Object.entries(vaults)) {
    if (sameVaultRoot(entry.path, path)) {
      if (id !== record.id) dropped = true
      if (!replaced || id === record.id) replaced = entry
      continue
    }
    next[id] = entry
  }
  if (existing && !dropped) return vaults
  next[record.id] = existing ? existing : { ...replaced, ...record, path }
  return next
}

/**
 * The settings patch for a window that activates `vaultId` (its tab layout saves under it):
 * `lastActiveVaultId` follows only to an id with a registry record, registering `record` (the
 * folder the window opened under that id) first, so the active id always names a record. A
 * record that registration removes (the same folder before it was stamped) takes no window
 * session with it: every session that named it names `vaultId` in the same update, so a window
 * opened from one of them (`app:newWindow`) or on relaunch still finds its folder.
 */
export function vaultActivationPatch(
  settings: Pick<AppSettingsWithVaultIdentity, 'vaults' | 'windows'>,
  vaultId: string,
  record?: VaultRecord,
): { vaults?: Record<string, VaultRecord>; windows: Record<string, SavedWindowSession>; lastActiveVaultId?: string } {
  const next = record && record.id === vaultId ? registryWithVaultRecord(settings.vaults, record) : settings.vaults
  if (!next[vaultId]) return { windows: settings.windows }
  if (next === settings.vaults) return { windows: settings.windows, lastActiveVaultId: vaultId }
  const removed = new Set(Object.keys(settings.vaults).filter((id) => !next[id]))
  return { vaults: next, windows: windowsRepointed(settings.windows, removed, vaultId), lastActiveVaultId: vaultId }
}

/** `windows` with every session's vault ids in `removed` replaced by `vaultId` (mounted sets deduped). */
function windowsRepointed(windows: Record<string, SavedWindowSession>, removed: Set<string>, vaultId: string) {
  const repoint = (id: string) => (removed.has(id) ? vaultId : id)
  const next: Record<string, SavedWindowSession> = {}
  for (const [id, session] of Object.entries(windows)) {
    const primary = repoint(session.vaultId)
    const { vaultIds, ...rest } = session
    next[id] = withMountedVaultIds({ ...rest, vaultId: primary }, normalizedMountedVaultIds(primary, vaultIds?.map(repoint)))
  }
  return next
}

/**
 * The vault a window opened from `sourceWindowId` (`app:newWindow`) opens: the source window's
 * vault when its id names a record, else the active vault. Never an id without a record.
 */
export function newWindowVaultId(settings: Record<string, unknown> | undefined, sourceWindowId: string): string {
  const normalized = normalizeAppSettingsWithVaultIdentity(settings)
  const sourceVaultId = sourceWindowId ? normalized.windows[sourceWindowId]?.vaultId ?? '' : ''
  return sourceVaultId && normalized.vaults[sourceVaultId] ? sourceVaultId : normalized.lastActiveVaultId ?? ''
}

/** The window's mounted vaults, primary first (a one-vault session has no `vaultIds`). */
export function windowMountedVaultIds(session: Pick<SavedWindowSession, 'vaultId' | 'vaultIds'> | undefined): string[] {
  if (!session) return []
  return normalizedMountedVaultIds(session.vaultId, session.vaultIds) ?? (session.vaultId ? [session.vaultId] : [])
}

/** `[primary, ...others]` deduped, or undefined when only the primary remains (the field is omitted). */
function normalizedMountedVaultIds(primary: string, vaultIds: unknown, keep: (id: string) => boolean = () => true): string[] | undefined {
  if (!Array.isArray(vaultIds)) return undefined
  const ids = primary ? [primary] : []
  for (const id of vaultIds) {
    if (typeof id !== 'string' || !id || ids.includes(id) || !keep(id)) continue
    ids.push(id)
  }
  return ids.length > 1 ? ids : undefined
}

function withMountedVaultIds<T extends { vaultId: string }>(session: T, vaultIds: string[] | undefined): T & { vaultIds?: string[] } {
  return vaultIds ? { ...session, vaultIds } : session
}

/** The shape a saved window tab layout must have (both platforms' session saves check it): the whole layout. */
export function isPersistedTabLayout(value: unknown): value is PersistedTabLayout {
  if (!isRecord(value)) return false
  return typeof value.activeWorkspaceTabId === 'string'
    && isStringArray(value.activeRightWorkspaceTabIds)
    && Array.isArray(value.rightWorkspaceTabGroups)
    && value.rightWorkspaceTabGroups.every(isStringArray)
    && (value.workspaceGroupShares === undefined || (Array.isArray(value.workspaceGroupShares) && value.workspaceGroupShares.every((share) => typeof share === 'number')))
    && Array.isArray(value.workspacePanels)
}

export function savedWindowSessionFromTabLayout(options: {
  id: string
  vaultId: string
  tabLayout?: PersistedTabLayout | null
  existing?: SavedWindowSession
  /** The window's sidebar now; without one the saved sidebar stays. */
  sidebar?: SavedWindowSidebar
  now?: string
}): SavedWindowSession {
  const sidebar = options.sidebar ?? options.existing?.sidebar
  return withMountedVaultIds({
    id: options.id,
    vaultId: options.vaultId,
    bounds: options.existing?.bounds,
    ...(sidebar ? { sidebar } : {}),
    groups: options.tabLayout === undefined ? options.existing?.groups ?? [] : options.tabLayout ? savedGroupsFromTabLayout(options.tabLayout) : [],
    ...(options.now || options.existing?.lastFocusedAt ? { lastFocusedAt: options.now ?? options.existing?.lastFocusedAt } : {}),
  }, normalizedMountedVaultIds(options.vaultId, options.existing?.vaultIds))
}

export function mergeSavedWindowSessions(
  current: Record<string, SavedWindowSession>,
  patch: Record<string, Partial<SavedWindowSession>>,
): Record<string, SavedWindowSession> {
  const next = { ...current }
  for (const [id, session] of Object.entries(patch)) {
    const existing = current[id]
    const existingGroups = existing?.groups ?? []
    const sessionGroups = Array.isArray(session.groups) ? session.groups : undefined
    const vaultId = session.vaultId || existing?.vaultId || ''
    // An explicit `vaultIds` (the mounted-set save) replaces the set; any other patch keeps it.
    const vaultIds = Object.prototype.hasOwnProperty.call(session, 'vaultIds') ? session.vaultIds : existing?.vaultIds
    next[id] = withMountedVaultIds({
      id: session.id || existing?.id || id,
      vaultId,
      groups: sessionGroups ?? existingGroups,
      ...(session.bounds || existing?.bounds ? { bounds: session.bounds ?? existing?.bounds } : {}),
      ...(session.sidebar || existing?.sidebar ? { sidebar: session.sidebar ?? existing?.sidebar } : {}),
      ...(session.lastFocusedAt || existing?.lastFocusedAt ? { lastFocusedAt: session.lastFocusedAt ?? existing?.lastFocusedAt } : {}),
    }, normalizedMountedVaultIds(vaultId, vaultIds))
  }
  return next
}

function vaultRegistryFromSettings(settings: Record<string, unknown>) {
  const vaults = isRecord(settings.vaults) ? settings.vaults : {}
  const nextVaults: Record<string, VaultRecord> = {}
  for (const [id, value] of Object.entries(vaults)) {
    if (!isRecord(value) || typeof value.path !== 'string' || !value.path.trim()) continue
    nextVaults[id] = {
      id: typeof value.id === 'string' && value.id.trim() ? value.id : id,
      name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : vaultNameFromPath(value.path),
      path: value.path,
      ...(typeof value.lastOpenedAt === 'string' ? { lastOpenedAt: value.lastOpenedAt } : {}),
    }
  }
  return nextVaults
}

function windowRegistryFromSettings(
  settings: Record<string, unknown>,
  vaultId: string,
  knownVault: (id: string) => boolean,
) {
  const windows = isRecord(settings.windows) ? settings.windows : {}
  const nextWindows: Record<string, SavedWindowSession> = {}
  for (const [id, value] of Object.entries(windows)) {
    if (!isRecord(value)) continue
    const windowVaultId = typeof value.vaultId === 'string' && value.vaultId ? value.vaultId : vaultId
    const mountedIds = Array.isArray(value.vaultIds)
      ? value.vaultIds.filter((item): item is string => typeof item === 'string')
      : undefined
    const bounds = savedWindowBoundsFromValue(value.bounds)
    const sidebar = savedWindowSidebarFromValue(value.sidebar)
    nextWindows[id] = withMountedVaultIds({
      id,
      vaultId: windowVaultId,
      groups: Array.isArray(value.groups) ? value.groups as SavedTabGroup[] : [],
      ...(bounds ? { bounds } : {}),
      ...(sidebar ? { sidebar } : {}),
      ...(typeof value.lastFocusedAt === 'string' ? { lastFocusedAt: value.lastFocusedAt } : {}),
    }, normalizedMountedVaultIds(windowVaultId, mountedIds, knownVault))
  }
  return nextWindows
}

export function normalizeAppSettingsWithVaultIdentity(settings: Record<string, unknown> | undefined, options: { windowId?: string; now?: string } = {}): Record<string, unknown> & AppSettingsWithVaultIdentity {
  const source = settings ?? {}
  const vaults = vaultRegistryFromSettings(source)
  const lastActiveCandidate = typeof source.lastActiveVaultId === 'string' ? source.lastActiveVaultId : ''
  const lastActiveVaultId = lastActiveCandidate && vaults[lastActiveCandidate]
    ? lastActiveCandidate
    : Object.keys(vaults)[0] || ''
  const windows = windowRegistryFromSettings(source, lastActiveVaultId, (id) => Boolean(vaults[id]))
  if (options.windowId && lastActiveVaultId && !windows[options.windowId]) {
    windows[options.windowId] = {
      id: options.windowId,
      vaultId: lastActiveVaultId,
      groups: [],
      ...(options.now ? { lastFocusedAt: options.now } : {}),
    }
  }
  return {
    ...source,
    lastFocusedWindowId: typeof source.lastFocusedWindowId === 'string' ? source.lastFocusedWindowId : options.windowId,
    lastActiveVaultId,
    vaults,
    windows,
  }
}

export function windowSessionFromSettings(settings: Record<string, unknown> | undefined, windowId: string) {
  const normalized = normalizeAppSettingsWithVaultIdentity(settings, { windowId })
  return normalized.windows[windowId]
}

/**
 * The filesystem path of the vault a given window is showing — the window's
 * own session vaultId when it has one, else `lastActiveVaultId`. Multi-window
 * main-process handlers (e.g. the in-app browser's Clip) must resolve the
 * SENDER window's vault this way rather than always reading the last-active
 * one, or a clip from window A can land in window B's vault (B11).
 */
export function vaultPathForWindowSession(settings: Record<string, unknown> | undefined, windowId: string, destinationVaultId?: string): string {
  const normalized = normalizeAppSettingsWithVaultIdentity(settings, { windowId: windowId || undefined })
  // A requested destination (M2: the capture's "Save to" vault) must be mounted in the
  // sending window; anything else is refused rather than swapped for another vault.
  const vaultId = destinationVaultId
    ? (windowId && windowMountedVaultIds(normalized.windows[windowId]).includes(destinationVaultId) ? destinationVaultId : '')
    : (windowId && normalized.windows[windowId]?.vaultId) || normalized.lastActiveVaultId || ''
  const path = vaultId ? normalized.vaults[vaultId]?.path : ''
  return typeof path === 'string' && path.trim() ? path : ''
}

/**
 * App-settings patch that removes the vault `vaultId` from the known-vault list ("Remove from
 * list" on the Vault folder not found screen, SE2). Only the registry entry goes: the folder,
 * wherever it is, is not touched. Null when the vault is not listed.
 */
export function vaultForgetPatch(settings: Record<string, unknown> | null | undefined, vaultId: string): Record<string, unknown> | null {
  const source = settings ?? {}
  const vaults = isRecord(source.vaults) ? source.vaults : {}
  if (!vaultId || !isRecord(vaults[vaultId])) return null
  const remaining = Object.fromEntries(Object.entries(vaults).filter(([id]) => id !== vaultId))
  const path = (vaults[vaultId]).path
  return {
    vaults: remaining,
    ...(source.lastActiveVaultId === vaultId ? { lastActiveVaultId: '' } : {}),
    ...(Array.isArray(source.recentVaults) ? { recentVaults: source.recentVaults.filter((entry) => entry !== path) } : {}),
  }
}

declare module '../domain/settings/settingTypes' {
  interface CustomSettingValues {
    vaults: ReturnType<typeof normalizeAppSettingsWithVaultIdentity>['vaults']
    lastActiveVaultId: ReturnType<typeof normalizeAppSettingsWithVaultIdentity>['lastActiveVaultId']
    windows: ReturnType<typeof normalizeAppSettingsWithVaultIdentity>['windows']
  }
}

function asSettings(snapshot: unknown): Record<string, unknown> | undefined {
  return isRecord(snapshot) ? snapshot : undefined
}

registerSettingParser('vaults', (_raw, _context, snapshot) => normalizeAppSettingsWithVaultIdentity(asSettings(snapshot)).vaults)
registerSettingParser('lastActiveVaultId', (_raw, _context, snapshot) => normalizeAppSettingsWithVaultIdentity(asSettings(snapshot)).lastActiveVaultId)
registerSettingParser('windows', (_raw, _context, snapshot) => normalizeAppSettingsWithVaultIdentity(asSettings(snapshot)).windows)
