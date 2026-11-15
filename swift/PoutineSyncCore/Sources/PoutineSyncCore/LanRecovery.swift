import Crypto
import Foundation
import PoutineFileProtection

/// Recovery utilities for LAN sync: portable device-identity export/import,
/// corrupted-sync-state detection + safe reset, backup-restore detection, and
/// rebuild-from-peers. Operates only on the derived `.poutine/sync` state — it
/// never touches the git history (the source of truth).
public struct LanIdentityBackup: Codable, Equatable, Sendable {
  public var version: Int
  public var deviceId: String
  public var deviceName: String
  public var signingPrivateKey: Data
  public var keyAgreementPrivateKey: Data
  public init(deviceId: String, deviceName: String, signingPrivateKey: Data, keyAgreementPrivateKey: Data, version: Int = 1) {
    self.version = version
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.signingPrivateKey = signingPrivateKey
    self.keyAgreementPrivateKey = keyAgreementPrivateKey
  }
}

public enum LanRecovery {
  public static func syncStateDirectory(repoPath: URL) -> URL {
    repoPath.appendingPathComponent(".poutine", isDirectory: true).appendingPathComponent("sync", isDirectory: true)
  }
  private static func syncStateFile(repoPath: URL) -> URL {
    repoPath.appendingPathComponent(".poutine", isDirectory: true).appendingPathComponent("sync-state.json")
  }

  // MARK: Identity export/import

  public static func exportIdentity(_ backup: LanIdentityBackup) -> String {
    // Validate the keys are well-formed before exporting.
    guard (SurfacedSyncFailure.optional("sync.lan_recovery.export_identity_1480", { try P256.Signing.PrivateKey(rawRepresentation: backup.signingPrivateKey) })) != nil,
          (SurfacedSyncFailure.optional("sync.lan_recovery.export_identity_1574", { try P256.KeyAgreement.PrivateKey(rawRepresentation: backup.keyAgreementPrivateKey) })) != nil else {
      return ""
    }
    let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
    guard let data = SurfacedSyncFailure.optional("sync.lan_recovery.export_identity_1790", { try encoder.encode(backup) }) else { return "" }
    return "poutine-identity:1:" + data.base64EncodedString()
  }

  public static func importIdentity(_ text: String) -> LanIdentityBackup? {
    let prefix = "poutine-identity:1:"
    guard text.hasPrefix(prefix), let data = Data(base64Encoded: String(text.dropFirst(prefix.count))),
          let backup = SurfacedSyncFailure.optional("sync.lan_recovery.import_identity_2146", { try JSONDecoder().decode(LanIdentityBackup.self, from: data) }),
          (SurfacedSyncFailure.optional("sync.lan_recovery.import_identity_2220", { try P256.Signing.PrivateKey(rawRepresentation: backup.signingPrivateKey) })) != nil,
          (SurfacedSyncFailure.optional("sync.lan_recovery.import_identity_2314", { try P256.KeyAgreement.PrivateKey(rawRepresentation: backup.keyAgreementPrivateKey) })) != nil else {
      return nil
    }
    return backup
  }

  // MARK: Corrupted state detection + safe reset

  /// True if any present sync-state file is unparseable (truncated/corrupted).
  public static func isSyncStateCorrupted(repoPath: URL) -> Bool {
    let dir = syncStateDirectory(repoPath: repoPath)
    let candidates = ["lock.json", "nonces.json", "lan-nonces.json", "pairing-audit.json"].map { dir.appendingPathComponent($0) }
      + [syncStateFile(repoPath: repoPath)]
    for url in candidates {
      guard let data = SurfacedSyncFailure.optional("sync.lan_recovery.is_sync_state_corrupted_2935", absentIfMissing: true, { try Data(contentsOf: url) }), !data.isEmpty else { continue }
      if (SurfacedSyncFailure.optional("sync.lan_recovery.is_sync_state_corrupted_3005", { try JSONSerialization.jsonObject(with: data) })) == nil { return true }
    }
    return false
  }

  /// Remove derived sync state (lock, nonces, sync-state) without touching git.
  /// The next sync re-handshakes and rebuilds, effectively recovering from peers.
  public static func safeResetSyncState(repoPath: URL) throws {
    let fm = FileManager.default
    try? fm.removeItem(at: syncStateDirectory(repoPath: repoPath)) // best-effort: a sync-state directory that is already gone needs no removal
    let stateFile = syncStateFile(repoPath: repoPath)
    if fm.fileExists(atPath: stateFile.path) { try fm.removeItem(at: stateFile) }
  }
}
