import Foundation
import PoutineSyncCore

/// Remote Sync's events in the canonical renderer shape (`CanonicalSyncEvent`, the shape iOS
/// sends to the web view for LAN sync too), the same words as the Mac helper's
/// `MacRemoteGitSyncService.map`. Every one is `direction: "remote"`, so it never changes LAN
/// sync state.
public extension CanonicalSyncEvent {
  /// A round's progress, or the remote's `main` applied (a passive `sync_complete` with the paths
  /// it changed, which the device index reindexes). nil for nothing renderer-facing.
  static func remote(_ event: RemoteRelaySyncEvent) -> CanonicalSyncEvent {
    switch event {
    case let .status(status, message):
      return CanonicalSyncEvent(kind: "progress", message: message, status: status.rawValue, direction: "remote")
    case let .peerSynced(deviceId, result, changedPaths):
      return CanonicalSyncEvent(
        kind: "sync_complete",
        message: result.message ?? "Received changes from the remote.",
        status: result.status.rawValue,
        passive: true,
        direction: "remote",
        device: Device(id: deviceId, name: "the remote"),
        changedPaths: changedPaths?.map { ChangedPath(path: $0.path, status: $0.status) }
      )
    }
  }

  /// A round's terminal status; `passive` for one nobody asked for (the periodic round).
  static func remoteStatus(_ summary: RemoteRelaySyncSummary, passive: Bool) -> CanonicalSyncEvent {
    CanonicalSyncEvent(
      kind: "remote_sync_status",
      message: summary.message,
      status: summary.status.rawValue,
      passive: passive,
      direction: "remote",
      errorCode: summary.status == .error ? "sync_failed" : nil
    )
  }
}
