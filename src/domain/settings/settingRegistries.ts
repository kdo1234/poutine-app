import { catalogModelRoles, normalizedOllamaBaseUrl } from '../../config/appConfig'
import { setWeekStartOverride } from '../appLocale'
import { connectOrigin } from '../connectOrigin'
import { setLearnDayStartHour } from '../learnDayStart'
import { densityForDeviceClass } from '../uiDensity'
import { isRecord } from '../unknownText'
import type { SettingContext } from './settingContext'
import { settingEntry } from './settingsTable'
import { uniqueSorted } from '../uniqueSorted'

/** The Settings choices for the first day of the week. `system` follows the OS locale. */
export const weekStartOptions = ['system', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
export type WeekStart = (typeof weekStartOptions)[number]

/** The setting as a `Date.getDay()` number (0 Sunday … 6 Saturday), or null to follow the OS and locale. */
export function weekStartDay(weekStart: WeekStart): number | null {
  const index = weekStartOptions.indexOf(weekStart) - 1
  return index >= 0 ? index : null
}

export const computedDefaults: Readonly<Record<string, (context: SettingContext) => unknown>> = {
  layoutDensityForDeviceClass: (context) => densityForDeviceClass(context.deviceClass),
  embeddingModelFromCatalog: () => catalogModelRoles.embedding,
}
export const normalizers: Readonly<Record<string, (raw: unknown) => unknown>> = {
  ollamaBaseUrl: (raw) => (typeof raw === 'string' ? normalizedOllamaBaseUrl(raw) : raw),
  trimmedText: (raw) => (typeof raw === 'string' ? raw.trim() : raw),
  trimmedTextOrNull: (raw) => (typeof raw === 'string' ? (raw.trim() || null) : raw),
  positiveEpochMs: (raw) => {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN
    return Number.isFinite(n) && n > 0 ? n : null
  },
  connectOriginList: (raw) => (Array.isArray(raw)
    ? uniqueSorted(raw.flatMap((item) => (typeof item === 'string' ? [connectOrigin(item)] : [])).filter((origin): origin is string => origin !== null))
    : raw),
}
/** A custom setting's parser: the raw value of its key, the context and the whole snapshot (a cross-key rule needs it; it is undefined when only the raw value is known). */
export type SettingParser = (raw: unknown, context: SettingContext, snapshot: unknown) => unknown
const registeredParsers = new Map<string, SettingParser>()
/** The module that owns a custom setting's logic registers its parser once, at load (its logic needs app-layer code the domain may not import). */
export function registerSettingParser(name: string, parser: SettingParser): void {
  if (registeredParsers.has(name)) throw new Error(`The setting parser "${name}" is registered twice.`)
  registeredParsers.set(name, parser)
}
export function settingParser(name: string): SettingParser | undefined {
  return registeredParsers.get(name)
}
// A stored non-boolean falls back to the table default for that field (the same rule as Swift).
registerSettingParser('ipadPowerDim', (raw) => {
  const value = isRecord(raw) ? raw : {}
  const defaults = settingEntry('ipadPowerDim').default as { enabled: boolean; pauseWhileDrawingOrRecording: boolean }
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : defaults.enabled,
    pauseWhileDrawingOrRecording: typeof value.pauseWhileDrawingOrRecording === 'boolean' ? value.pauseWhileDrawingOrRecording : defaults.pauseWhileDrawingOrRecording,
  }
})
export const changeEffects: Readonly<Record<string, (value: unknown) => void>> = {
  setWeekStartOverride: (value) => setWeekStartOverride(weekStartDay(value as WeekStart)),
  setLearnDayStartHour: (value) => setLearnDayStartHour(value as number),
}
