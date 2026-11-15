import Foundation
import Testing
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// SYNC-3: the sync runtime files under `.poutine/sync/` (the sync lock, received bundles, the
/// nonce store, the journal) are written outside the vault queue's hold. A fresh restore swaps
/// the vault folder in with two renames; a runtime write in the instant between them used to
/// recreate `<vault>/.poutine/sync` (`withIntermediateDirectories: true`), so the swap failed.
/// Now no runtime write ever creates the vault folder.
@Suite struct VaultRuntimeFolderSuite {
  private func scratch() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("runtime-folder-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  @Test func createsTheRuntimeFoldersOfAVaultThatIsThere() throws {
    let parent = try scratch()
    defer { try? FileManager.default.removeItem(at: parent) }
    let vault = parent.appendingPathComponent("Vault", isDirectory: true)
    try FileManager.default.createDirectory(at: vault, withIntermediateDirectories: false)
    try VaultRuntimeFolder.createDirectory(LanTcpSyncTransport.incomingBundleDirectory(repoPath: vault))
    #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent(".poutine/sync/incoming-lan-bundles").path))
    // Again: already there.
    try VaultRuntimeFolder.createDirectory(LanTcpSyncTransport.incomingBundleDirectory(repoPath: vault))
  }

  @Test func neverCreatesAVaultFolderThatIsAbsentMidSwap() async throws {
    let parent = try scratch()
    defer { try? FileManager.default.removeItem(at: parent) }
    // The instant between the restore's renames: the vault folder is not there.
    let vault = parent.appendingPathComponent("Vault", isDirectory: true)
    #expect(throws: VaultRuntimeFolderError.vaultMissing(vault.standardizedFileURL.path)) {
      try VaultRuntimeFolder.createDirectory(LanTcpSyncTransport.incomingBundleDirectory(repoPath: vault))
    }
    // The sync lock, the pairing audit log and the journal fail the same way.
    await #expect(throws: VaultRuntimeFolderError.self) { _ = try await SyncLockManager(repoPath: vault).acquire(deviceId: "mac") }
    await #expect(throws: VaultRuntimeFolderError.self) { try await PairingAuditLog(repoPath: vault).record(PairingAuditEntry(action: .paired, deviceId: "ipad", transport: "lan")) }
    await #expect(throws: VaultRuntimeFolderError.self) { _ = try await SyncJournalManager(repoPath: vault).start(phase: .committing) }
    #expect(!FileManager.default.fileExists(atPath: vault.path), "a runtime write recreated the vault folder")
  }

  @Test func aFolderOutsideAVaultsRuntimeFolderIsCreatedAsUsual() throws {
    let parent = try scratch()
    defer { try? FileManager.default.removeItem(at: parent) }
    let folder = parent.appendingPathComponent("app-local/bundles", isDirectory: true)
    try VaultRuntimeFolder.createDirectory(folder)
    #expect(FileManager.default.fileExists(atPath: folder.path))
  }
}
