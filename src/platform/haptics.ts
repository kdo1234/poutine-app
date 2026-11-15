/** A tap the platform owner can play. Not Learn's mute switch. */
export type AppHaptic = 'selection' | 'success' | 'light' | 'medium'

/**
 * One haptic player (UI-2). Only this file imports `@capacitor/haptics`.
 * Off a native shell it does nothing; iOS System Haptics still applies on device.
 * Never throws and never blocks the gesture that asked. It does not import
 * src/app (platform-not-app): the native check is Capacitor's own.
 */
export function playHaptic(pattern: AppHaptic): void {
  void import('@capacitor/core')
    .then(async (capacitorCore) => {
      const capacitor = (capacitorCore as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
      if (!capacitor?.isNativePlatform?.()) return
      const { Haptics, ImpactStyle, NotificationType } = await import('@capacitor/haptics')
      if (pattern === 'selection') {
        await Haptics.selectionStart()
        await Haptics.selectionChanged()
        await Haptics.selectionEnd()
        return
      }
      if (pattern === 'success') return Haptics.notification({ type: NotificationType.Success })
      return Haptics.impact({ style: pattern === 'light' ? ImpactStyle.Light : ImpactStyle.Medium })
    })
    // best-effort: haptic feedback is optional
    .catch(() => undefined)
}
