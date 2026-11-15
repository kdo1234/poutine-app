import {
  isPersistedTabLayout,
  mergeSavedWindowSessions,
  normalizeAppSettingsWithVaultIdentity,
  savedWindowSessionFromTabLayout,
  tabLayoutFromSavedGroups,
  vaultActivationPatch,
  vaultRecordsFromRequest,
  type SavedWindowBounds,
  type SavedWindowSession,
  type VaultRecord,
} from '../src/platform/vaultIdentity'
import type { SaveWindowMountedVaultsRequest, SaveWindowTabLayoutRequest, SaveWindowTabLayoutResult } from '../src/platform/windowSessionTypes'
import { readSetting } from '../src/domain/settings/readSetting'
import { stringValue } from '../src/domain/unknownText.ts'

export type WindowBounds = SavedWindowBounds

/**
 * A tab layout save main checked. `vault` is the registry record of the folder the window opened
 * under `vaultId` (main builds it, never the renderer): a vault stamped since it was registered
 * is registered under its stamped id in the same update that makes it the active vault.
 */
export type WindowTabLayoutSave = SaveWindowTabLayoutRequest & { vault?: VaultRecord }

export type WindowSessionStoreDeps = {
  readSettings: () => Promise<Record<string, unknown>>
  updateSettings: (updater: (current: Record<string, unknown>) => Record<string, unknown>) => Promise<{ ok: true }>
  readSettingsSync: () => Record<string, unknown>
  writeSettingsSync: (patch: Record<string, unknown>) => void
}

function openWindowSessionIdsFromSettings(settings: Record<string, unknown>) {
  return [...readSetting(settings, 'openWindowSessionIds')]
}

/** Saved window sessions kept at most: every open window's, the last focused one's, and the most recent closed ones. */
export const maxSavedWindowSessions = 24

/**
 * `settings.windows` stays bounded (SEC-1, STORE-3): `written` moves to the end (the newest),
 * and beyond `max` the oldest closed sessions go. An open window's session, the last focused
 * one and `written` itself are never dropped.
 */
export function boundedWindowSessions(
  windows: Record<string, SavedWindowSession>,
  settings: Record<string, unknown>,
  written: string,
  max = maxSavedWindowSessions,
): Record<string, SavedWindowSession> {
  const { [written]: newest, ...others } = windows
  const ordered: Record<string, SavedWindowSession> = newest ? { ...others, [written]: newest } : { ...others }
  const keep = new Set([...openWindowSessionIdsFromSettings(settings), written, stringValue(readSetting(settings, 'lastFocusedWindowId')).trim()])
  let excess = Object.keys(ordered).length - max
  if (excess <= 0) return ordered
  const bounded: Record<string, SavedWindowSession> = {}
  for (const [id, session] of Object.entries(ordered)) {
    if (excess > 0 && !keep.has(id)) {
      excess -= 1
      continue
    }
    bounded[id] = session
  }
  return bounded
}

/** The settings patch that saves a window's frame; the rest of its session (tabs, sidebar, vaults) stays. */
function windowBoundsPatch(current: Record<string, unknown>, sessionId: string, bounds: WindowBounds) {
  const normalized = normalizeAppSettingsWithVaultIdentity(current, { windowId: sessionId })
  const existing = normalized.windows[sessionId]
  const session: Partial<SavedWindowSession> = {
    id: sessionId,
    vaultId: existing?.vaultId || normalized.lastActiveVaultId || '',
    bounds,
  }
  return {
    windows: boundedWindowSessions(mergeSavedWindowSessions(normalized.windows, { [sessionId]: session }), current, sessionId),
    lastFocusedWindowId: sessionId,
  }
}

export function createWindowSessionStore(deps: WindowSessionStoreDeps) {
  async function replaceWindowTabLayout(request: WindowTabLayoutSave): Promise<SaveWindowTabLayoutResult> {
    const sessionId = stringValue(request.sessionId).trim()
    const vaultId = stringValue(request.vaultId).trim()
    if (!sessionId) throw new Error('Missing window session id.')
    if (!vaultId) throw new Error('Missing vault id.')
    if (!isPersistedTabLayout(request.layout)) throw new Error('Invalid tab layout.')
    await deps.updateSettings((current) => {
      const normalized = normalizeAppSettingsWithVaultIdentity(current, { windowId: sessionId })
      const existing = normalized.windows[sessionId]
      const session = savedWindowSessionFromTabLayout({
        id: sessionId,
        vaultId,
        tabLayout: request.layout,
        existing,
        sidebar: request.sidebar,
      })
      const { windows, ...activation } = vaultActivationPatch(normalized, vaultId, request.vault)
      return {
        ...activation,
        windows: boundedWindowSessions(mergeSavedWindowSessions(windows, { [sessionId]: session }), current, sessionId),
        lastFocusedWindowId: sessionId,
      }
    })
    return { ok: true }
  }

  /**
   * The window's mounted vault set, primary first (multi-vault M2); one vault clears the field.
   * `request.vaults` are registry records main already checked (`vaultRecordsToRegister`):
   * a vault mounted from the folder chooser joins the registry in the same update.
   */
  async function replaceWindowMountedVaults(request: SaveWindowMountedVaultsRequest): Promise<SaveWindowTabLayoutResult> {
    const sessionId = stringValue(request.sessionId).trim()
    if (!sessionId) throw new Error('Missing window session id.')
    const vaultIds = Array.isArray(request.vaultIds) ? request.vaultIds.map(stringValue).filter(Boolean) : []
    const records = vaultRecordsFromRequest(request.vaults)
    await deps.updateSettings((current) => {
      const registered = Object.keys(records).length > 0
        ? { ...current, vaults: { ...normalizeAppSettingsWithVaultIdentity(current).vaults, ...records } }
        : current
      const normalized = normalizeAppSettingsWithVaultIdentity(registered, { windowId: sessionId })
      return {
        ...(registered === current ? {} : { vaults: normalized.vaults }),
        windows: boundedWindowSessions(mergeSavedWindowSessions(normalized.windows, { [sessionId]: { id: sessionId, vaultIds } }), current, sessionId),
      }
    })
    return { ok: true }
  }

  function patchWindowBounds(sessionIdInput: string, bounds: WindowBounds) {
    const sessionId = stringValue(sessionIdInput).trim()
    if (!sessionId) return Promise.resolve({ ok: true as const })
    return deps.updateSettings((current) => windowBoundsPatch(current, sessionId, bounds))
  }

  function patchWindowBoundsSync(sessionIdInput: string, bounds: WindowBounds) {
    const sessionId = stringValue(sessionIdInput).trim()
    if (!sessionId) return
    const current = deps.readSettingsSync()
    deps.writeSettingsSync(windowBoundsPatch(current, sessionId, bounds))
  }

  async function markWindowOpen(sessionIdInput: string) {
    const sessionId = stringValue(sessionIdInput).trim()
    if (!sessionId) return { ok: true as const }
    return deps.updateSettings((current) => {
      const ids = openWindowSessionIdsFromSettings(current)
      return { openWindowSessionIds: ids.includes(sessionId) ? ids : [...ids, sessionId] }
    })
  }

  async function markWindowClosed(sessionIdInput: string) {
    const sessionId = stringValue(sessionIdInput).trim()
    if (!sessionId) return { ok: true as const }
    return deps.updateSettings((current) => ({
      openWindowSessionIds: openWindowSessionIdsFromSettings(current).filter((id) => id !== sessionId),
    }))
  }

  function markWindowFocused(sessionIdInput: string) {
    const sessionId = stringValue(sessionIdInput).trim()
    if (!sessionId) return Promise.resolve({ ok: true as const })
    return deps.updateSettings((current) => {
      const normalized = normalizeAppSettingsWithVaultIdentity(current, { windowId: sessionId })
      return {
        windows: boundedWindowSessions(normalized.windows, current, sessionId),
        lastFocusedWindowId: sessionId,
      }
    })
  }

  async function readStartupWindowSessions() {
    const current = await deps.readSettings()
    const normalized = normalizeAppSettingsWithVaultIdentity(current)
    return normalized.windows
  }

  function currentTabLayout(sessionIdInput: string) {
    const sessionId = stringValue(sessionIdInput).trim()
    if (!sessionId) return null
    const current = deps.readSettingsSync()
    const normalized = normalizeAppSettingsWithVaultIdentity(current, { windowId: sessionId })
    return tabLayoutFromSavedGroups(normalized.windows[sessionId]?.groups ?? [], normalized.windows[sessionId]?.vaultId ?? '')
  }

  return {
    readStartupWindowSessions,
    markWindowOpen,
    markWindowClosed,
    markWindowFocused,
    patchWindowBounds,
    patchWindowBoundsSync,
    replaceWindowTabLayout,
    replaceWindowMountedVaults,
    currentTabLayout,
  }
}
