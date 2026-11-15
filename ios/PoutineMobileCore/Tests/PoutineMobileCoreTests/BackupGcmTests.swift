import Foundation
import Testing
@testable import PoutineMobileCore

/// SY9: iOS reads the Mac's password-protected backups (shared/contracts/backup-gcm, written by
/// electron/backupGcm.ts) and writes the same format.
private let vectorsURL = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineMobileCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/backup-gcm/mac-written-cases.json")

private struct MacWrittenCases: Decodable {
  struct Case: Decodable {
    let plaintextLength: Int
    let archiveBase64: String
  }
  let password: String
  let cases: [Case]
}

@Suite final class BackupGcmSuite {
  private let folder = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-gcm-\(UUID().uuidString)", isDirectory: true)

  init() throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  }

  deinit {
    try? FileManager.default.removeItem(at: folder)
  }

  /// Byte i is i % 251, as the shared cases' plaintext.
  private static func plaintext(_ length: Int) -> Data {
    Data((0..<length).map { UInt8($0 % 251) })
  }

  private static let vectors = (try? JSONDecoder().decode(MacWrittenCases.self, from: Data(contentsOf: vectorsURL)))
    ?? MacWrittenCases(password: "", cases: [])

  @Test func theSharedCasesAreReadAndCoverAnEmptyAOneChunkAndATwoChunkBackup() {
    #expect(Self.vectors.cases.map(\.plaintextLength) == [0, BackupGcm.chunkSize, BackupGcm.chunkSize + 10])
  }

  @Test(arguments: vectors.cases.map(\.plaintextLength))
  func aMacWrittenBackupDecryptsToItsPlaintext(length: Int) throws {
    let vector = try #require(Self.vectors.cases.first { $0.plaintextLength == length })
    let archive = folder.appendingPathComponent("mac.tgz.enc")
    try #require(Data(base64Encoded: vector.archiveBase64)).write(to: archive)
    let plain = folder.appendingPathComponent("mac.tgz")

    try BackupGcm.decrypt(archive: archive, to: plain, password: Self.vectors.password)

    #expect(try Data(contentsOf: plain) == Self.plaintext(length))
  }

  @Test(arguments: [0, BackupGcm.chunkSize, BackupGcm.chunkSize + 10, 3 * BackupGcm.chunkSize + 1])
  func anOwnBackupRoundTripsInTheMacsLayout(length: Int) throws {
    let plain = folder.appendingPathComponent("plain.tgz")
    try Self.plaintext(length).write(to: plain)
    let archive = folder.appendingPathComponent("own.tgz.enc")

    try BackupGcm.encrypt(plain: plain, to: archive, password: "pass phrase")

    let sealed = try Data(contentsOf: archive)
    let chunks = max(1, (length + BackupGcm.chunkSize - 1) / BackupGcm.chunkSize)
    #expect(sealed.count == BackupGcm.headerLength + length + chunks * BackupGcm.tagLength)
    #expect(sealed.prefix(8) == BackupGcm.magic)
    #expect(!FileManager.default.fileExists(atPath: archive.path + ".partial"))
    let opened = folder.appendingPathComponent("opened.tgz")
    try BackupGcm.decrypt(archive: archive, to: opened, password: "pass phrase")
    #expect(try Data(contentsOf: opened) == Self.plaintext(length))
  }

  /// A wrong password, a flipped byte, a cut-off last chunk, or a dropped chunk: one error, no plaintext left.
  @Test(arguments: ["password", "flipped", "truncated", "droppedChunk"])
  func aWrongPasswordOrDamagedBackupIsRefusedAndLeavesNoPlaintext(damage: String) throws {
    let plain = folder.appendingPathComponent("plain.tgz")
    try Self.plaintext(BackupGcm.chunkSize + 10).write(to: plain)
    let archive = folder.appendingPathComponent("own.tgz.enc")
    try BackupGcm.encrypt(plain: plain, to: archive, password: "right")
    var sealed = try Data(contentsOf: archive)
    switch damage {
    case "flipped": sealed[BackupGcm.headerLength + 5] ^= 0x01
    case "truncated": sealed.removeLast(1)
    case "droppedChunk": sealed.removeSubrange(BackupGcm.headerLength..<(BackupGcm.headerLength + BackupGcm.chunkSize + BackupGcm.tagLength))
    default: break
    }
    try sealed.write(to: archive)
    let opened = folder.appendingPathComponent("opened.tgz")

    #expect(throws: GitRepoArchiveStoreError.wrongPassword) {
      try BackupGcm.decrypt(archive: archive, to: opened, password: damage == "password" ? "wrong" : "right")
    }
    #expect(!FileManager.default.fileExists(atPath: opened.path))
  }
}
