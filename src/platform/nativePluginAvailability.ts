/**
 * APP-3: the single owner of "did the native host register this Capacitor
 * plugin?". Capability reports (src/app/platformPolicy.ts), the Capacitor
 * platform adapter and native feature wrappers (e.g. the listening player)
 * all ask here instead of reading `Capacitor.isPluginAvailable` themselves.
 *
 * It reads the `globalThis.Capacitor` bridge rather than importing
 * `@capacitor/core`, so the desktop bundle's eager graph stays free of it.
 * Importing `@capacitor/core` anywhere installs that same global, so the
 * answer matches `Capacitor.isPluginAvailable` wherever Capacitor is loaded.
 *
 * Default: a host with no bridge — or a bridge that cannot answer, or throws —
 * has no native plugins, so the answer is `false`. Callers hide or degrade
 * the owning capability rather than call a plugin that is not there.
 */
type CapacitorPluginBridge = {
  isPluginAvailable?: (pluginName: string) => boolean
  isNativePlatform?: () => boolean
}

/** The one read of `Capacitor.isNativePlatform()`. Renderer code asks the re-export in `src/app/platformPolicy.ts`. */
export function isNativePlatformAvailable(): boolean {
  const bridge = (globalThis as { Capacitor?: CapacitorPluginBridge }).Capacitor
  return Boolean(bridge?.isNativePlatform?.())
}

export function isNativePluginAvailable(pluginName: string): boolean {
  const bridge = (globalThis as { Capacitor?: CapacitorPluginBridge }).Capacitor
  if (typeof bridge?.isPluginAvailable !== 'function') return false
  try {
    return Boolean(bridge.isPluginAvailable(pluginName))
  } catch {
    // best-effort: a plugin probe that throws means the plugin is not available
    return false
  }
}
