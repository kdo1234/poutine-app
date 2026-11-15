import Foundation
import PoutineMobileCore
import PoutinePlugins
import PoutineWatchHandoff

/// Starts the iPhone end of the Apple Watch quick-capture handoff (Q2): Watch
/// captures arrive over WatchConnectivity into the shared capture outbox, the
/// quick-capture runtime (Q1) transcribes them on device and writes the
/// tasks, and the Watch hears back (sent → in Poutine). The logic lives in
/// PoutineWatchHandoff; this only connects it to the runtime. The same
/// session also carries the Learn listening player's Watch commands.
@MainActor
final class PoutineWatchQuickCaptureBridge {
  static let shared = PoutineWatchQuickCaptureBridge()

  private var storedObserver: NSObjectProtocol?
  private var runtimeListener: UUID?

  private init() {}

  @MainActor
  func start() {
    #if canImport(WatchConnectivity)
    guard storedObserver == nil else { return }
    let runtime = QuickCaptureRuntime.shared
    // A Watch capture is in the outbox: process it now.
    storedObserver = NotificationCenter.default.addObserver(
      forName: WatchCapturePhoneBridge.captureStoredNotification,
      object: nil,
      queue: nil
    ) { _ in
      runtime.processSoon()
    }
    // Captures were saved: tell the Watch which of its captures are in Poutine.
    runtimeListener = runtime.addListener { event in
      if case .capturesChanged = event {
        WatchCapturePhoneBridge.shared.sendPendingReceipts()
      }
    }
    // Learn listening: Watch play/pause/next/previous/Got it… reach the same
    // player as the lock screen, over this one WCSession (no second delegate).
    WatchCapturePhoneBridge.shared.setOtherMessageHandler { payload in
      ListeningPlayerRuntime.handleWatchMessage(payload)
    }
    // …and the player's state goes back to the Watch Listening screen.
    ListeningPlayerRuntime.publishWatchState { payload in
      WatchCapturePhoneBridge.shared.sendListeningState(payload)
    }
    WatchCapturePhoneBridge.shared.start(appGroupId: QuickCaptureRules.appGroupId)
    #endif
  }
}
