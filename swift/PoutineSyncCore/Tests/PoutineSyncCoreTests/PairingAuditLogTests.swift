import Foundation
import Testing
@testable import PoutineSyncCore

@Test func pairingAuditLogAppendsAndPersists() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
  let log = PairingAuditLog(repoPath: tmp)
  try await log.record(PairingAuditEntry(action: .paired, deviceId: "ipad", deviceName: "iPad", transport: "lan"))
  try await log.record(PairingAuditEntry(action: .revoked, deviceId: "ipad", deviceName: "iPad", transport: "lan"))

  let entries = try await log.entries()
  #expect(entries.count == 2)
  #expect(entries.first?.action == .paired)
  #expect(entries.last?.action == .revoked)

  // A fresh log over the same repo reads the persisted trail.
  let reloaded = PairingAuditLog(repoPath: tmp)
  #expect(try await reloaded.entries().count == 2)

  try? FileManager.default.removeItem(at: tmp)
}

@Test func pairingAuditLogCapsEntries() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
  let log = PairingAuditLog(repoPath: tmp, maxEntries: 3)
  for index in 0 ..< 6 {
    try await log.record(PairingAuditEntry(action: .keyRotated, deviceId: "d\(index)", transport: "lan"))
  }
  let entries = try await log.entries()
  #expect(entries.count == 3)
  // Oldest pruned — newest retained.
  #expect(entries.last?.deviceId == "d5")
  #expect(entries.first?.deviceId == "d3")
  try? FileManager.default.removeItem(at: tmp)
}
