import Foundation

/// The end signal for the one rerun of a sync the peer refused mid-way because its own sync with
/// this device, or with a third device, was running: busy (`SyncProtocolError.remoteSyncTransient`)
/// or its head moved (`SyncBundleRefused` `staleHead`). See `SyncCoordinator.syncWithDevice`.
///
/// The rerun waits for the peer's signed `SYNC_ENDED` (`SyncEnded`), never for a quiet interval:
/// a merge on the peer takes as long as it takes. A device that refuses a paired peer owes it one
/// notice, sent once none of its syncs and no passive bundle apply runs (`owe`, `takeDue`). The
/// receiver counts the notices per sender (`recordEnded`); a wait is over once the count grew
/// since its own sync with that peer started (`hasEnded`), so a notice that arrives before the
/// wait begins still ends it. A wait never runs past `maxWaitSeconds`: it ends in
/// `SyncProtocolError.peerSyncEndTimedOut`.
/// A value: its owner guards it (the LAN transport's queue).
public struct SyncPeerActivity: Sendable {
  /// The longest a rerun waits for the peer's `SYNC_ENDED`.
  public static let maxWaitSeconds: TimeInterval = 15
  private static let pollSeconds: TimeInterval = 0.05

  /// A notice this device owes `peer`, covering `refusals` of its requests.
  public struct OwedNotice: Sendable, Equatable {
    public var peer: PairedDevice
    public var refusals: Int
  }

  /// What a frame of `peerId`'s sync does while this device's own sync with `peerId` runs. Each
  /// device's sync holds its own sync lock while it waits for the other, so two crossed syncs
  /// would wait on each other. The device ids order them, the same way round as `shouldDial`:
  /// the smaller id's sync goes on, and it runs a sync back when it ends.
  public enum Crossing: Sendable, Equatable {
    /// No own sync with that peer runs: nothing crossed.
    case none
    /// This device's id is the smaller: it refuses the frame at once, the peer's sync stops
    /// there without a failure (`SyncProtocolError.peerDrivesSync`). It never waits for the
    /// peer, so no wait can close a cycle.
    case peerYields
    /// This device's id is the larger: its own sync ends soon, since the peer refuses it, so
    /// the peer's push waits for that instead of being refused.
    case waitsForOwnSync
  }

  private var endedNotices: [String: Int] = [:]
  private var noticesAtOwnSyncStart: [String: Int] = [:]
  private var ownSyncs: [String: Int] = [:]
  private var yielded: Set<String> = []
  private var passiveApplies = 0
  private var owed: [String: OwedNotice] = [:]
  private var heldByOtherProcess = false

  public init() {}

  /// A verified `SYNC_ENDED` from `peerId` arrived.
  public mutating func recordEnded(_ peerId: String) {
    endedNotices[peerId, default: 0] += 1
  }

  /// Whether `peerId` sent a `SYNC_ENDED` since this device's own sync with it started.
  public func hasEnded(_ peerId: String) -> Bool {
    endedNotices[peerId, default: 0] > noticesAtOwnSyncStart[peerId, default: 0]
  }

  /// This device's own sync with `peerId` started: it holds this device's sync lock.
  public mutating func beginOwnSync(_ peerId: String) {
    if ownSyncs[peerId] == nil { noticesAtOwnSyncStart[peerId] = endedNotices[peerId, default: 0] }
    ownSyncs[peerId, default: 0] += 1
  }

  /// That sync ended. Returns whether a peer sync yielded to it, so the sync back is due now.
  public mutating func endOwnSync(_ peerId: String) -> Bool {
    let left = (ownSyncs[peerId] ?? 1) - 1
    ownSyncs[peerId] = left > 0 ? left : nil
    guard left <= 0 else { return false }
    return yielded.remove(peerId) != nil
  }

  public func hasOwnSync(_ peerId: String) -> Bool { ownSyncs[peerId] != nil }

  /// A pushed bundle is applied for a peer: it holds this device's sync lock until `endPassiveApply`.
  public mutating func beginPassiveApply() { passiveApplies += 1 }

  public mutating func endPassiveApply() { passiveApplies = max(0, passiveApplies - 1) }

  /// This device refused a request of `peer`, which now waits for a notice (`takeDue`).
  public mutating func owe(_ peer: PairedDevice) {
    owed[peer.id, default: OwedNotice(peer: peer, refusals: 0)].refusals += 1
  }

  /// The refusal was a busy vault lock another process holds: the sync behind it ends when that
  /// process releases the lock (`otherProcessReleased`), not when one of this device's syncs ends.
  public mutating func otherProcessHoldsLock() { heldByOtherProcess = true }

  /// The other process released the vault lock (or this device holds it now): the owed notices
  /// follow the usual rule again (`takeDue`).
  public mutating func otherProcessReleased() { heldByOtherProcess = false }

  /// The notices to send now: all of them once none of this device's syncs and no passive apply
  /// runs and no other process holds the vault lock, none before.
  public mutating func takeDue() -> [OwedNotice] {
    guard ownSyncs.isEmpty, passiveApplies == 0, !heldByOtherProcess else { return [] }
    defer { owed = [:] }
    return owed.values.sorted { $0.peer.id < $1.peer.id }
  }

  /// The rule for a frame of `peerId`'s sync that arrives now. `peerYields` is remembered, for
  /// `endOwnSync` to report.
  public mutating func crossing(with peerId: String, localDeviceId: String) -> Crossing {
    guard hasOwnSync(peerId) else { return .none }
    guard localDeviceId < peerId else { return .waitsForOwnSync }
    yielded.insert(peerId)
    return .peerYields
  }

  /// Returns once `hasEnded()` holds; throws `SyncProtocolError.peerSyncEndTimedOut` after
  /// `maxWait` seconds, and ends quietly when the task is cancelled.
  public static func waitForEnd(maxWait: TimeInterval = maxWaitSeconds, _ hasEnded: () -> Bool) async throws {
    let started = Date()
    while !Task.isCancelled, !hasEnded() {
      guard Date().timeIntervalSince(started) < maxWait else { throw SyncProtocolError.peerSyncEndTimedOut }
      try? await Task.sleep(nanoseconds: UInt64(pollSeconds * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
    }
  }
}
