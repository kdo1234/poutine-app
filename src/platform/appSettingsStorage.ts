import { readSetting } from '../domain/settings/readSetting'
import { settingsTable } from '../domain/settings/settingsTable'
import { isRecord } from '../domain/unknownText'
import './vaultIdentity'

const volatileAppSettingKeys = new Set(Object.values(settingsTable.settings).filter((entry) => entry.store === 'session').map((entry) => entry.key))

export function isVolatileAppSettingKey(key: string) {
  return volatileAppSettingKeys.has(key)
}

export function sanitizeDurableAppSettings(settings: Record<string, unknown>) {
  const sanitized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(settings)) {
    if (volatileAppSettingKeys.has(key)) continue
    sanitized[key] = value
  }
  return sanitized
}

export function sanitizeSessionState(settings: Record<string, unknown>) {
  const sanitized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(settings)) {
    if (volatileAppSettingKeys.has(key)) sanitized[key] = value
  }
  return sanitized
}

export function splitAppSettingsByDurability(settings: Record<string, unknown>) {
  return {
    durable: sanitizeDurableAppSettings(settings),
    session: sanitizeSessionState(settings),
  }
}

export function mergeAppSettingsWithSessionState(settings: Record<string, unknown>, sessionState: Record<string, unknown>) {
  return {
    ...sanitizeDurableAppSettings(settings),
    ...sanitizeSessionState(sessionState),
  }
}

export function startupWindowSessionIdsFromSettings(settings: Record<string, unknown>) {
  const windows = readSetting(settings, 'windows')
  const openWindowSessionIds = [...readSetting(settings, 'openWindowSessionIds')]
  const savedOpenWindowSessionIds = openWindowSessionIds.filter((id) => isRecord(windows[id]))
  if (savedOpenWindowSessionIds.length > 0) return savedOpenWindowSessionIds

  const lastFocusedWindowId = readSetting(settings, 'lastFocusedWindowId') ?? ''
  if (lastFocusedWindowId && isRecord(windows[lastFocusedWindowId])) return [lastFocusedWindowId]

  const firstWindowId = Object.keys(windows).find((id) => isRecord(windows[id]))
  if (firstWindowId) return [firstWindowId]
  return openWindowSessionIds
}

/**
 * The window to open when none is open (Dock, tray, a second launch, an app command): the first
 * saved session, so its tabs come back; a new session only when none is saved (SM10).
 */
export function savedSessionWindowOptions(settings: Record<string, unknown>): { sessionId?: string } {
  const [sessionId] = startupWindowSessionIdsFromSettings(settings)
  return sessionId ? { sessionId } : {}
}
