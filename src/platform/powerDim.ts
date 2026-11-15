import type { IPadPowerDimEvent, IPadPowerDimSettings } from './capacitorPlatformApi'
import { isNativePlatformAvailable } from './nativePluginAvailability'

export type {   IPadPowerDimEvent, IPadPowerDimSettings, IPadPowerDimState } from './capacitorPlatformApi'

type NativePowerDimPlugin = typeof import('./capacitorPlatformApi').PoutinePowerDim
type PowerDimSubscription = { remove(): void }
type PowerDimListenerName = 'stateChanged' | 'settingsChanged' | 'settingsChangeRequested'
type PowerDimListenerPayload = {
  stateChanged: IPadPowerDimEvent
  settingsChanged: IPadPowerDimSettings
  settingsChangeRequested: Partial<IPadPowerDimSettings>
}

export const defaultPowerDimSettings: IPadPowerDimSettings = {
  enabled: false,
  pauseWhileDrawingOrRecording: true,
}

export const unavailablePowerDimState: IPadPowerDimEvent = {
  state: 'active',
  lowPowerMode: false,
  dimAfterMs: 30000,
  suppressionReasons: [],
  brightnessManaged: false,
  availability: { available: false, reason: 'not-ipad' },
}

async function withPowerDim<T>(fn: (plugin: NativePowerDimPlugin) => T | Promise<T>): Promise<T> {
  const plugin = (await import('./capacitorPlatformApi')).PoutinePowerDim
  return fn(plugin)
}

export async function getPowerDimState(): Promise<IPadPowerDimEvent> {
  if (!isNativePlatformAvailable()) return unavailablePowerDimState
  try {
    return await withPowerDim((plugin) => plugin.getState())
  } catch {
    // best-effort: power dim is optional; an unanswered plugin reports the unavailable state
    return unavailablePowerDimState
  }
}

export async function getPowerDimSettings(): Promise<IPadPowerDimSettings> {
  if (!isNativePlatformAvailable()) return defaultPowerDimSettings
  try {
    return await withPowerDim((plugin) => plugin.getSettings())
  } catch {
    // best-effort: power dim is optional; an unanswered plugin keeps the default dim settings
    return defaultPowerDimSettings
  }
}

/** The settings file was saved by the web view's settings writer: native reads it again and applies it. */
export async function notifyPowerDimSettingsWritten(): Promise<IPadPowerDimSettings> {
  return withPowerDim((plugin) => plugin.settingsWritten())
}

export async function notifyPowerDimInteraction(): Promise<void> {
  if (!isNativePlatformAvailable()) return
  // best-effort: a dim-reset ping is optional
  await withPowerDim((plugin) => plugin.userDidInteract()).catch(() => undefined)
}

export async function acquirePowerDimSuppression(reason: string, owner?: string): Promise<string | null> {
  if (!isNativePlatformAvailable()) return null
  try {
    const result = await withPowerDim((plugin) => plugin.acquireSuppression({ reason, owner }))
    return typeof result.token === 'string' && result.token ? result.token : null
  } catch {
    // best-effort: dim suppression is optional; a refused acquire leaves the screen free to dim
    return null
  }
}

export async function releasePowerDimSuppression(token: string | null | undefined): Promise<void> {
  if (!token || !isNativePlatformAvailable()) return
  // best-effort: releasing a dim suppression is cleanup
  await withPowerDim((plugin) => plugin.releaseSuppression({ token })).catch(() => undefined)
}

export function onPowerDimStateChanged(listener: (event: IPadPowerDimEvent) => void): () => void {
  return onPowerDimEvent('stateChanged', listener)
}

export function onPowerDimSettingsChanged(listener: (event: IPadPowerDimSettings) => void): () => void {
  return onPowerDimEvent('settingsChanged', listener)
}

/** A native surface (the paper editor's bar item) asks the web view to save a settings change. */
export function onPowerDimSettingsChangeRequested(listener: (patch: Partial<IPadPowerDimSettings>) => void): () => void {
  return onPowerDimEvent('settingsChangeRequested', listener)
}

function onPowerDimEvent<K extends PowerDimListenerName>(
  eventName: K,
  listener: (event: PowerDimListenerPayload[K]) => void,
): () => void {
  let active = true
  let subscription: PowerDimSubscription | undefined
  void (async () => {
    try {
      const native = isNativePlatformAvailable()
      if (!active || !native) return
      subscription = await withPowerDim((plugin) => plugin.addListener(eventName, listener))
    } catch {
      // best-effort: a dim-state listener is optional; the screen still follows the plugin
    }
  })()
  return () => {
    active = false
    subscription?.remove()
  }
}
