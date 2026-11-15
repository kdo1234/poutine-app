import Foundation
import Synchronization
import PoutineCapture

/// Which paired peers to Wake-on-LAN now, once per process: the peers that lack this
/// device's latest commit (`pendingPeersChanged`) and aren't reachable, at most one wake
/// round per peer every `minimumInterval` (a peer with no Ethernet address just answers
/// "nothing to wake" quickly, so it costs one round per interval).
///
/// The renderer engine used to do this per web view after a failed auto-sync; with the
/// automatic sync driven natively (once per process) it lives beside the runtime.
public final class LanPendingPeerWake: Sendable {
  public static let minimumInterval: TimeInterval = 5 * 60

  private struct State: Sendable {
    var pending: [String] = []
    var lastAttempt: [String: Date] = [:]
  }

  private let minimumInterval: TimeInterval
  private let state = Mutex(State())

  public init(minimumInterval: TimeInterval = LanPendingPeerWake.minimumInterval) {
    self.minimumInterval = minimumInterval
  }

  /// The latest pending set the primary engine reported.
  public var pendingPeerIds: [String] {
    state.withLock { $0.pending }
  }

  /// Record the engine's latest pending set; returns the peers to wake now.
  public func pendingChanged(_ deviceIds: [String], reachable: Set<String>, now: Date = Date()) -> [String] {
    state.withLock { s in
      s.pending = deviceIds
      return dueLocked(&s, reachable: reachable, now: now)
    }
  }

  /// The peers of the last pending set to wake now (e.g. back in the foreground).
  public func due(reachable: Set<String>, now: Date = Date()) -> [String] {
    state.withLock { dueLocked(&$0, reachable: reachable, now: now) }
  }

  private func dueLocked(_ state: inout State, reachable: Set<String>, now: Date) -> [String] {
    var due: [String] = []
    for id in state.pending where !reachable.contains(id) {
      if let last = state.lastAttempt[id], now.timeIntervalSince(last) < minimumInterval { continue }
      state.lastAttempt[id] = now
      due.append(id)
    }
    return due
  }
}

/// The LAN auto-sync switch as the web layer persists it in the vault's
/// `settings/app-settings.json` (`autoLanSyncEnabled`; on unless stored `false`, the same rule
/// as `autoLanSyncEnabledFromAppSettings`). Read natively so the per-process runtime applies
/// it before any web view has loaded (a background launch has none).
public enum LanAutoSyncSetting {
  public static let relativePath = SettingFile.appSettingsRelativePath
  public static let key = SettingKey.autoLanSyncEnabled

  public static func isEnabled(appSettingsData data: Data?) -> Bool {
    guard let data,
          let root = (SurfacedMobileFailure.optional("mobile.lan_pending_peer_wake.json_object", { try JSONSerialization.jsonObject(with: data) })) as? [String: Any] else { return true }
    return (root[key] as? Bool) ?? SettingDefault.autoLanSyncEnabled
  }

  public static func isEnabled(vaultRoot: URL) -> Bool {
    isEnabled(appSettingsData: SurfacedMobileFailure.optional("mobile.lan_pending_peer_wake.data", absentIfMissing: true, { try Data(contentsOf: vaultRoot.appendingPathComponent(relativePath)) }))
  }
}
