import Foundation
import PoutineLogging

/// SY6: the peers this device served a pull to, with when it first did and the head the peer
/// had then. A peer that only ever pulled from this device completed no sync here
/// (`PairedDevice.lastSyncAt`), yet it synced this vault: a history it makes again is asked
/// about, never merged as a first join (`SyncCoordinator.mergePeer`). A served pull is only
/// sent, not yet merged: until the peer merges it, the peer's history is still the one it had
/// when it asked, so that history (`syncedBefore`) is a first join, as when two devices' first
/// syncs cross. Device-local (under `.poutine/`, which never syncs), and its own file rather than
/// the sync state: a serving transport records it while a coordinator may hold that state in
/// memory.
public enum ServedPulls {
  public static let relativePath = ".poutine/sync/served-pulls.json"

  /// The first pull this device served a peer: when (`UtcTimestamp`), and the peer's head of the
  /// branch it asked for then (nil: it had none).
  public struct FirstServe: Codable, Equatable, Sendable {
    public var at: String
    public var peerHead: String?
  }

  private static func url(_ repoPath: URL) -> URL { repoPath.appendingPathComponent(relativePath) }

  /// Peer id → the first pull this device served it. A missing file is none; one that can't be
  /// decoded throws (STORE-4), so it never reads as "never served".
  static func load(repoPath: URL) throws -> [String: FirstServe] {
    let file = url(repoPath)
    guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
    guard let served = SurfacedSyncFailure.optional("sync.served_pulls.load_1633", absentIfMissing: true, { try JSONDecoder().decode([String: FirstServe].self, from: Data(contentsOf: file)) }) else {
      throw ServedPullsError.unreadable
    }
    return served
  }

  /// Records that `peerId`, at `peerHead`, pulled from this device (the first time only).
  public static func record(peerId: String, peerHead: String?, repoPath: URL, at date: Date = Date()) throws {
    var served = try load(repoPath: repoPath)
    guard served[peerId] == nil else { return }
    served[peerId] = FirstServe(at: UtcTimestamp.string(from: date), peerHead: peerHead.flatMap { $0.isEmpty ? nil : $0 })
    try SyncSidecarFile.write(served, to: url(repoPath))
  }

  /// The first pull this device served `peerId`; nil if it never did.
  public static func firstServed(peerId: String, repoPath: URL) throws -> FirstServe? {
    try load(repoPath: repoPath)[peerId]
  }

  /// When `peerId` synced this vault by pulling from this device, as a merge of its history at
  /// `incomingHead` sees it: the first served pull's date, else nil. Nil too while that history
  /// still holds the head the peer had at that pull: the peer has not merged it (its history
  /// would share this device's commits) nor made its history again, so it is a first join. An
  /// ancestry that can't be told counts the pull (the merge asks).
  static func syncedBefore(peerId: String, incomingHead: String?, in repository: GitVaultRepository) async throws -> Date? {
    guard let served = try firstServed(peerId: peerId, repoPath: repository.repoPath) else { return nil }
    if let peerHead = served.peerHead, let incomingHead, (await SurfacedSyncFailure.optional("sync.served_pulls.synced_before_3217", { try await repository.isAncestor(peerHead, of: incomingHead) })) == true {
      return nil
    }
    return UtcTimestamp.date(from: served.at)
  }
}

public enum ServedPullsError: Error, Equatable, LocalizedError, Sendable {
  case unreadable

  public var errorDescription: String? {
    "This device's record of the devices it served can't be read (\(ServedPulls.relativePath)); nothing was merged."
  }
}

extension SyncBundleRequests {
  /// Both transports, once a bundle for `peer`'s request of `branch` is sent: records the served
  /// pull (`ServedPulls`) in the serving repository, with the peer's head of that branch from its
  /// heads (`peerHeads`). A provider that is not a repository (a test stub) records nothing. A
  /// record that can't be written leaves the served pull as it is.
  public static func served(to peer: PairedDevice, branch: String, peerHeads: SyncHeadSummary, by provider: SyncBundleProvider) {
    guard let repository = provider as? GitVaultRepository else { return }
    SurfacedSyncFailure.optional("sync.served_pulls.served_4225", { try ServedPulls.record(peerId: peer.id, peerHead: peerHeads.heads[branch], repoPath: repository.repoPath) })
  }
}
