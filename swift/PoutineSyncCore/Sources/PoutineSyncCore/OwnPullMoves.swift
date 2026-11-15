import Foundation
import PoutineLogging

/// The tracked head of a peer that this device's own sync last moved by pulling from it, and the
/// head it tracked before. When the peer's sync overlaps that pull, the peer plans its push
/// against the head from before, so the pushed base no longer fits the tracked head. Only that
/// push is the transient `SyncProtocolError.pushBaseMoved`, so the peer runs once more
/// (`SyncCoordinator.passiveImportPlan`). It must arrive within `maxAge` of the move, it is
/// checked once, and its base must fit the head from before. A base that fits neither head, a
/// tracked head moved since, or no record stays `invalidEnvelope` (security). The record lives on
/// this device only (under `.poutine/`, which never syncs). It has its own file because the
/// passive apply runs on a coordinator of its own. A record that can't be read or written counts
/// as no record.
public enum OwnPullMoves {
  public static let relativePath = ".poutine/sync/own-pull-moves.json"
  /// How long after the move a push planned before it can still arrive: the rest of this
  /// device's sync after its pull, then the peer's bundle transfer.
  public static let maxAge: TimeInterval = 120

  public struct Move: Codable, Equatable, Sendable {
    public var trackingRef: String
    /// The tracked head before the pull; nil when this device tracked none for the peer.
    public var before: String?
    public var after: String
    /// When the pull moved it (`UtcTimestamp`), on this device's clock.
    public var at: String
  }

  private static func url(_ repoPath: URL) -> URL { repoPath.appendingPathComponent(relativePath) }

  private static func load(repoPath: URL) -> [String: Move] {
    guard let data = SurfacedSyncFailure.optional("sync.own_pull_moves.load_1743", absentIfMissing: true, { try Data(contentsOf: url(repoPath)) }) else { return [:] }
    return (SurfacedSyncFailure.optional("sync.own_pull_moves.load_1812", { try JSONDecoder().decode([String: Move].self, from: data) })) ?? [:]
  }

  private static func save(_ moves: [String: Move], repoPath: URL) {
    SurfacedSyncFailure.optional("sync.own_pull_moves.save_1957", { try SyncSidecarFile.write(moves.isEmpty ? nil : moves, to: url(repoPath)) })
  }

  /// This device's sync with `peerId` starts: a move an earlier sync recorded no longer applies.
  static func clear(peerId: String, repoPath: URL) {
    var moves = load(repoPath: repoPath)
    guard moves.removeValue(forKey: peerId) != nil else { return }
    save(moves, repoPath: repoPath)
  }

  /// This device's sync with `peerId`, whose `trackingRef` was `before` when it started, pulled
  /// it to `after`. Each range of a pull of several records again, from the same `before`.
  static func record(peerId: String, trackingRef: String, before: String?, after: String, repoPath: URL, at date: Date = Date()) {
    guard before != after else { return }
    var moves = load(repoPath: repoPath)
    moves[peerId] = Move(trackingRef: trackingRef, before: before, after: after, at: UtcTimestamp.string(from: date))
    save(moves, repoPath: repoPath)
  }

  /// The move that put `trackingRef` at `tracked`, recorded at most `maxAge` before `now`. It is
  /// removed either way: one push is checked against it, once.
  static func take(peerId: String, trackingRef: String, tracked: String, repoPath: URL, now: Date = Date()) -> Move? {
    var moves = load(repoPath: repoPath)
    guard let move = moves.removeValue(forKey: peerId) else { return nil }
    save(moves, repoPath: repoPath)
    guard move.trackingRef == trackingRef, move.after == tracked,
          let at = UtcTimestamp.date(from: move.at), abs(now.timeIntervalSince(at)) <= maxAge else { return nil }
    return move
  }
}
