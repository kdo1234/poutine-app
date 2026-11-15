import BackgroundTasks
import Foundation
@preconcurrency import PoutineSyncCore

/// L2: a manual "Sync now" keeps running after the user leaves the app, as an iOS 26
/// `BGContinuedProcessingTask` — progress and a Cancel button in the system UI. The
/// identifier uses the wildcard iOS requires (`<bundle id>.lan-sync-now.*`, permitted
/// in Info.plist); each sync gets its own suffix and its own (post-launch) registration.
@available(iOS 26.0, *)
enum LanContinuedSync {
  static var identifierPrefix: String { "\(Bundle.main.bundleIdentifier ?? "app.poutine.mobile").lan-sync-now" }

  /// Submit a continued-processing request that must start now (`.fail`). Returns false
  /// when iOS won't run one right now — the caller then syncs in the foreground as before.
  static func start(title: String, subtitle: String, handler: @escaping @Sendable (BGContinuedProcessingTask) -> Void) -> Bool {
    let identifier = "\(identifierPrefix).\(UUID().uuidString)"
    let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
      guard let task = task as? BGContinuedProcessingTask else {
        task.setTaskCompleted(success: false)
        return
      }
      handler(task)
    }
    guard registered else { return false }
    let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: title, subtitle: subtitle)
    request.strategy = .fail
    do {
      try BGTaskScheduler.shared.submit(request)
      return true
    } catch {
      PoutineLanWake.logger.exception("lanwake.continued_sync_submit_failed", error)
      return false
    }
  }

  /// How far a sync phase is, out of 100, for the system progress UI.
  static func progressUnits(for status: SyncStatus) -> Int64? {
    switch status {
    case .committing: 10
    case .exchangingHeads: 20
    case .sending, .receiving: 45
    case .importing: 65
    case .merging: 80
    case .indexed: 90
    case .complete: 100
    case .idle, .conflict, .error: nil
    }
  }
}
