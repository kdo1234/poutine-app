import Foundation
import Testing
@testable import PoutineSyncCore

@Test func lanRecoveryExportsAndImportsIdentity() {
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let backup = LanIdentityBackup(deviceId: "mac", deviceName: "Mac", signingPrivateKey: signing.rawRepresentation, keyAgreementPrivateKey: agreement.rawRepresentation)

  let exported = LanRecovery.exportIdentity(backup)
  #expect(exported.hasPrefix("poutine-identity:1:"))
  #expect(LanRecovery.importIdentity(exported) == backup)
  #expect(LanRecovery.importIdentity("garbage") == nil)
  #expect(LanRecovery.importIdentity("poutine-identity:1:not-base64!!") == nil)
}

@Test func lanRecoveryDetectsCorruptionAndResetsSafely() throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let syncDir = LanRecovery.syncStateDirectory(repoPath: tmp)
  try FileManager.default.createDirectory(at: syncDir, withIntermediateDirectories: true)
  // A git dir must survive the reset.
  let gitDir = tmp.appendingPathComponent(".git")
  try FileManager.default.createDirectory(at: gitDir, withIntermediateDirectories: true)
  try Data("KEEP".utf8).write(to: gitDir.appendingPathComponent("HEAD"))

  // Valid JSON → not corrupted.
  try Data("{}".utf8).write(to: syncDir.appendingPathComponent("lock.json"))
  #expect(!LanRecovery.isSyncStateCorrupted(repoPath: tmp))

  // Truncated JSON → corrupted.
  try Data("{ broken".utf8).write(to: syncDir.appendingPathComponent("nonces.json"))
  #expect(LanRecovery.isSyncStateCorrupted(repoPath: tmp))

  try LanRecovery.safeResetSyncState(repoPath: tmp)
  #expect(!FileManager.default.fileExists(atPath: syncDir.path))
  #expect(FileManager.default.fileExists(atPath: gitDir.appendingPathComponent("HEAD").path)) // git untouched

  try? FileManager.default.removeItem(at: tmp)
}
