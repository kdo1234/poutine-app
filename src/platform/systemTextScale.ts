import { lazyModule } from '../domain/lazyModule'
import type { PoutineTextSizePluginContract, PoutineTextSizeTextScale } from './nativeContracts.generated'
import { isNativePluginAvailable } from './nativePluginAvailability'
import { clamp } from '../domain/clamp'

/**
 * The OS text size as a scale of its default (X7, SM6): the BASE of the app's type scale, with
 * Poutine's own Text Size setting as an offset on top (`effectiveFontScale`, src/app/appState.ts).
 *
 * - iOS / iPadOS: the Dynamic Type content-size category through the PoutineTextSize plugin,
 *   again on every change.
 * - macOS and Windows: Electron exposes no preferred body size or system text scale, so the
 *   base is 1 there (a recorded gap: docs/technical-guide.md, X7).
 *
 * The scale is held to [systemTextScaleMin, systemTextScaleMax]: the largest accessibility
 * sizes (up to 53 pt, 3.1×) would push panel chrome out of the window.
 */
const systemTextScaleMin = 14 / 17
export const systemTextScaleMax = 2

export function clampSystemTextScale(scale: unknown): number {
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) return 1
  return clamp(scale, systemTextScaleMin, systemTextScaleMax)
}

const pluginName = 'PoutineTextSize'

// Capacitor loads only on a native host, keeping it out of the desktop startup chunk. The plugin
// is boxed: a Capacitor proxy answers every property, `then` included. A rejection clears the
// memo so the next call tries again.
const loadTextSizePlugin = lazyModule(() => import('@capacitor/core').then(({ registerPlugin }) => ({
  plugin: registerPlugin<PoutineTextSizePluginContract>('PoutineTextSize'),
})))

/** Calls `listener` with the current scale and again whenever the OS text size changes. */
export function subscribeSystemTextScale(listener: (scale: number) => void): () => void {
  if (!isNativePluginAvailable(pluginName)) return () => undefined
  let disposed = false
  let remove: (() => void) | null = null
  const deliver = (value: PoutineTextSizeTextScale) => {
    if (!disposed) listener(clampSystemTextScale(value.scale))
  }
  void (async () => {
    try {
      const { plugin: native } = await loadTextSizePlugin()
      const handle = await native.addListener('textScaleChanged', deliver)
      if (disposed) void handle.remove()
      else remove = () => { void handle.remove() }
      deliver(await native.getTextScale())
    } catch {
      // best-effort: text scale stays at the web default when the native scale cannot be read
    }
  })()
  return () => {
    disposed = true
    remove?.()
  }
}
