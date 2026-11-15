import Foundation

/// A `SyncStatusSink` that forwards each status to a closure — the shared shim
/// every platform used to re-declare (Mac stdout events, iOS Capacitor
/// notifyListeners). Wraps `SyncStatus` (callers wanting the wire string use
/// `$0.rawValue`).
public struct CallbackStatusSink: SyncStatusSink {
  private let callback: @Sendable (SyncStatus) -> Void

  public init(_ callback: @escaping @Sendable (SyncStatus) -> Void) {
    self.callback = callback
  }

  public func emit(_ status: SyncStatus) async {
    callback(status)
  }
}
