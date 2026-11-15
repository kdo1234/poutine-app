// Flush reasons that persist drafts but must never stop an active recording.
//
// - vault refresh / reindex / reload: internal maintenance.
// - visibilitychange:hidden / freeze: the window was minimized, occluded,
//   moved to another Space, or the page was frozen; suspend: the Mac is going to sleep (MB-2). A meeting recorded while
//   the user works in another app must keep going (audit V-C1).
// - native:*WillResignActive: transient iOS interruptions (Control Center,
//   notification banners, app switcher peek).
// - native:*DidEnterBackground (E2): iOS keeps recording and
//   transcribing in the background (the app declares the `audio`
//   UIBackgroundMode and keeps its AVAudioSession active). The native speech
//   plugin alone ends a background recording: explicit Stop, an interruption
//   that ends without resume, or low storage. This deliberately replaces the
//   Phase 0 "stop on iOS background" behaviour.
const flushOnlyReasons = new Set([
  'vault-refresh',
  'manual-reindex',
  'reload-vault-from-disk',
  'visibilitychange:hidden',
  'freeze',
  'suspend',
  'native:willResignActive',
  'native:sceneWillResignActive',
  'native:didEnterBackground',
  'native:sceneDidEnterBackground',
])

export function shouldStopTranscriptionForFlushReason(reason: string): boolean {
  return !flushOnlyReasons.has(reason)
}

export function transcriptionStopMessageForFlushReason(_reason: string): string {
  return 'Recording stopped.'
}
