import Foundation
import PoutineFileProtection
import Synchronization

/// The one persistent (cross-restart) replay-nonce store, for the LAN and the Bluetooth
/// transport alike (each owns one file). Each accepted signed envelope's nonce is recorded; a
/// repeat is rejected with `SyncProtocolError.replayedNonce`. Entries older than twice the
/// message lifetime are pruned (a replay that old already fails the signature's `expiresAt`
/// check), and at most `maxEntries` are kept (the oldest go first). A write failure throws from
/// `record`. An unreadable or undecodable file loads as empty; a nonce listed twice keeps its
/// latest time. Thread-safe via an internal lock.
public final class SyncNonceStore: Sendable {
  public static let maxEntries = 2048

  private let url: URL
  private let seen: Mutex<[String: Date]>

  private struct Record: Codable {
    var nonce: String
    var seenAt: Date
  }

  public init(fileURL: URL, now: Date = Date()) {
    self.url = fileURL
    self.seen = Mutex(Self.load(from: fileURL, now: now))
  }

  /// Record a freshly seen nonce. Throws `replayedNonce` if already present, or the write error.
  public func record(_ nonce: Data, now: Date = Date()) throws {
    let key = nonce.base64EncodedString()
    let url = self.url
    try seen.withLock { seen in
      Self.prune(&seen, now: now)
      guard seen[key] == nil else { throw SyncProtocolError.replayedNonce }
      seen[key] = now
      while seen.count > Self.maxEntries, let oldest = seen.min(by: { $0.value < $1.value }) {
        seen.removeValue(forKey: oldest.key)
      }
      try Self.persist(seen, to: url)
    }
  }

  public var count: Int { seen.withLock { $0.count } }

  private static func cutoff(_ now: Date) -> Date {
    now.addingTimeInterval(-(SyncSecurityPolicy.messageLifetimeSeconds * 2))
  }

  private static func prune(_ seen: inout [String: Date], now: Date) {
    let cutoff = cutoff(now)
    seen = seen.filter { $0.value >= cutoff }
  }

  private static func codec() -> (JSONEncoder, JSONDecoder) {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
    return (encoder, decoder)
  }

  private static func persist(_ seen: [String: Date], to url: URL) throws {
    let records = seen.map { Record(nonce: $0.key, seenAt: $0.value) }.sorted { $0.seenAt < $1.seenAt }
    let data = try codec().0.encode(records)
    try VaultRuntimeFolder.createDirectory(url.deletingLastPathComponent())
    try VaultFileAccess.replace(data, at: url)
  }

  private static func load(from url: URL, now: Date) -> [String: Date] {
    guard let data = SurfacedSyncFailure.optional("sync.sync_nonce_store.load_2633", absentIfMissing: true, { try Data(contentsOf: url) }),
          let records = SurfacedSyncFailure.optional("sync.sync_nonce_store.load_2685", { try codec().1.decode([Record].self, from: data) }) else { return [:] }
    let cutoff = cutoff(now)
    var seen: [String: Date] = [:]
    for record in records where record.seenAt >= cutoff {
      seen[record.nonce] = max(seen[record.nonce] ?? record.seenAt, record.seenAt)
    }
    return seen
  }
}
