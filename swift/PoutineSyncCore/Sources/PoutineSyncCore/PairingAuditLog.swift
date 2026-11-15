import Foundation
import PoutineFileProtection

/// Append-only pairing-flow audit trail, persisted under
/// `.poutine/sync/pairing-audit.json`. Records who paired/revoked/rotated, when,
/// and over which transport, for the device-management UI and incident review.
public struct PairingAuditEntry: Codable, Equatable, Sendable {
  public enum Action: String, Codable, Sendable {
    case paired, revoked, keyRotated, unpairNoticeSent, unpairNoticeReceived
  }
  public var action: Action
  public var deviceId: String
  public var deviceName: String
  public var transport: String
  public var at: Date

  public init(action: Action, deviceId: String, deviceName: String = "", transport: String, at: Date = Date()) {
    self.action = action
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.transport = transport
    self.at = Date(timeIntervalSince1970: floor(at.timeIntervalSince1970))
  }
}

public actor PairingAuditLog {
  private let url: URL
  private let maxEntries: Int

  public init(repoPath: URL, maxEntries: Int = 500) {
    self.url = repoPath
      .appendingPathComponent(".poutine", isDirectory: true)
      .appendingPathComponent("sync", isDirectory: true)
      .appendingPathComponent("pairing-audit.json")
    self.maxEntries = maxEntries
  }

  public func record(_ entry: PairingAuditEntry) throws {
    var all = (SurfacedSyncFailure.optional("sync.pairing_audit_log.record_1364", { try load() })) ?? []
    all.append(entry)
    if all.count > maxEntries { all.removeFirst(all.count - maxEntries) }
    try persist(all)
  }

  public func entries() throws -> [PairingAuditEntry] {
    (SurfacedSyncFailure.optional("sync.pairing_audit_log.entries_1566", { try load() })) ?? []
  }

  private func load() throws -> [PairingAuditEntry] {
    let data = try Data(contentsOf: url)
    let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
    return try decoder.decode([PairingAuditEntry].self, from: data)
  }

  private func persist(_ entries: [PairingAuditEntry]) throws {
    try VaultRuntimeFolder.createDirectory(url.deletingLastPathComponent())
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .iso8601
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try VaultFileAccess.replace(encoder.encode(entries), at: url)
  }
}
