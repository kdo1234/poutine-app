import type { AppSettingsChange } from '../platform/appSettingsChange'
import type { AppSettingsPatchTracker } from '../services/appSettingsPatch'
import {
  embeddingModelFromSettings,
  fontScalePercentFromSettings,
  layoutDensityFromSettings,
  lockEnabledFromSettings,
  lockTimeoutFromSettings,
  modelFromSettings,
  notificationsEnabledFromSettings,
  ollamaBaseUrlFromSettings,
  themeFromSettings,
  transcriptBackendFromSettings,
  transcriptLanguageFromSettings,
  transcriptOnDeviceOnlyFromSettings,
  usageTotalsFromSettings,
} from './appState'
import type { DeviceClass } from './deviceClass'
import type { LayoutDensity, LockTimeout } from './types'

/** Where a settings change from another window lands in this window's state (the boot sinks). */
export type AppSettingsBroadcastSinks = {
  deviceClass: DeviceClass
  setUsageTotals: (totals: ReturnType<typeof usageTotalsFromSettings>) => void
  setTheme: (theme: ReturnType<typeof themeFromSettings>) => void
  setLayoutDensity: (density: LayoutDensity) => void
  setFontScalePercent: (percent: number) => void
  setSelectedModel: (model: ReturnType<typeof modelFromSettings>) => void
  setOllamaBaseUrl: (value: string) => void
  setEmbeddingModel: (value: string) => void
  setTranscriptBackend: (value: ReturnType<typeof transcriptBackendFromSettings>) => void
  setTranscriptLanguage: (value: ReturnType<typeof transcriptLanguageFromSettings>) => void
  setTranscriptOnDeviceOnly: (value: boolean) => void
  setNotificationsEnabled: (value: boolean) => void
  /** Another window changed the lock settings: applied without locking this window now. */
  setLockEnabled?: (value: boolean) => void
  setLockTimeout?: (value: LockTimeout) => void
}

type Applier = (value: unknown, values: Record<string, unknown>, sinks: AppSettingsBroadcastSinks) => void

/**
 * The shared preference keys, each applied through the same parser the boot read uses (ST1).
 * Per-window keys (vaultPath, the window session) are never taken from another window.
 */
const appliers: Record<string, Applier> = {
  theme: (value, _values, sinks) => sinks.setTheme(themeFromSettings(value)),
  layoutDensity: (value, _values, sinks) => sinks.setLayoutDensity(layoutDensityFromSettings(value, sinks.deviceClass)),
  fontScalePercent: (value, _values, sinks) => sinks.setFontScalePercent(fontScalePercentFromSettings(value)),
  selectedModel: (value, _values, sinks) => sinks.setSelectedModel(modelFromSettings(value, sinks.deviceClass)),
  ollamaBaseUrl: (value, _values, sinks) => sinks.setOllamaBaseUrl(ollamaBaseUrlFromSettings(value)),
  embeddingModel: (value, _values, sinks) => sinks.setEmbeddingModel(embeddingModelFromSettings(value)),
  transcriptBackend: (value, _values, sinks) => sinks.setTranscriptBackend(transcriptBackendFromSettings(value, sinks.deviceClass)),
  transcriptLanguage: (value, _values, sinks) => sinks.setTranscriptLanguage(transcriptLanguageFromSettings(value)),
  // Every window writes the user-set flag with the value, so an unchanged flag is still set.
  transcriptOnDeviceOnly: (value, values, sinks) => sinks.setTranscriptOnDeviceOnly(transcriptOnDeviceOnlyFromSettings(value)),
  notificationsEnabled: (value, _values, sinks) => sinks.setNotificationsEnabled(notificationsEnabledFromSettings(value)),
  lockEnabled: (value, _values, sinks) => sinks.setLockEnabled?.(lockEnabledFromSettings(value)),
  lockTimeout: (value, _values, sinks) => sinks.setLockTimeout?.(lockTimeoutFromSettings(value)),
  usageTotals: (value, _values, sinks) => sinks.setUsageTotals(usageTotalsFromSettings(value)),
}

/** The settings keys this window writes back: the shared preferences plus its own vault path. */
const persistedPreferenceKeys = [...Object.keys(appliers), 'vaultPath']

/** `settings` narrowed to the keys this window writes back, to seed its patch tracker at boot. */
export function persistedPreferenceValues(settings: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(persistedPreferenceKeys.filter((key) => settings && key in settings).map((key) => [key, settings?.[key]]))
}

/**
 * Applies another window's settings change here: each shared key through its parser, and the
 * tracker learns the values so this window's next save does not send them back.
 */
export function applyAppSettingsChange(change: AppSettingsChange, sinks: AppSettingsBroadcastSinks, tracker: AppSettingsPatchTracker) {
  const applied = change.keys.filter((key) => Object.prototype.hasOwnProperty.call(appliers, key))
  tracker.remember(Object.fromEntries(applied.map((key) => [key, change.values[key]])))
  for (const key of applied) appliers[key]?.(change.values[key], change.values, sinks)
}
