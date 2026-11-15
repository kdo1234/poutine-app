import Foundation
import Testing
@testable import PoutineMobileCore
import PoutineGitCore

/// History of a binary file (S4): `fileAtRevision` answers `{binary: true, byteCount}`, the Mac's
/// rule (a NUL in the first 8000 bytes, or not UTF-8), never an error or decoded text, and a
/// restore writes its exact bytes back.
@Suite struct MobileGitHistorySuite {
  @Test(arguments: [
    Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0xFF, 0xFE]),
    Data("caf\u{E9}\n".data(using: .isoLatin1) ?? Data()),
    Data("text with a NUL \u{0} inside\n".utf8),
  ])
  func aBinaryVersionAnswersBinary(bytes: Data) async throws {
    let (vault, driver, revision) = try await repo(committing: bytes, at: "attachment/photo.png")
    defer { try? FileManager.default.removeItem(at: vault) }

    let payload = try await MobileGitHistory.versionPayload(driver: driver, root: vault, path: "attachment/photo.png", revision: revision)

    #expect(payload["binary"] as? Bool == true)
    #expect(payload["byteCount"] as? Int == bytes.count)
    #expect(payload["content"] == nil)
  }

  @Test func aBinaryVersionRestoresItsExactBytes() async throws {
    let bytes = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0xFF, 0xFE])
    let (vault, driver, revision) = try await repo(committing: bytes, at: "attachment/photo.png")
    defer { try? FileManager.default.removeItem(at: vault) }
    let file = vault.appendingPathComponent("attachment/photo.png")
    try Data("later".utf8).write(to: file)

    let payload = try await MobileGitHistory.restore(driver: driver, root: vault, path: "attachment/photo.png", revision: revision)

    #expect(payload["ok"] as? Bool == true)
    #expect(payload["byteCount"] as? Int == bytes.count)
    #expect(try Data(contentsOf: file) == bytes)
  }

  @Test func aTextVersionAnswersItsContent() async throws {
    let (vault, driver, revision) = try await repo(committing: Data("caf\u{E9}\n".utf8), at: "note/note_a.md")
    defer { try? FileManager.default.removeItem(at: vault) }

    let payload = try await MobileGitHistory.versionPayload(driver: driver, root: vault, path: "note/note_a.md", revision: revision)

    #expect(payload["content"] as? String == "caf\u{E9}\n")
    #expect(payload["binary"] == nil)
  }

  private func repo(committing bytes: Data, at path: String) async throws -> (URL, BundledLibGit2RepositoryDriver, String) {
    let vault = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-history-\(UUID().uuidString)", isDirectory: true)
    let driver = BundledLibGit2RepositoryDriver()
    try await driver.ensureRepository(at: vault, mainBranch: "main", deviceBranch: "main")
    let url = vault.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try bytes.write(to: url)
    try await driver.stageAllVaultFiles(repoPath: vault, excluding: [])
    let revision = try #require(await driver.commit(repoPath: vault, message: "Add \(path)", identity: GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local"), branch: "main"))
    return (vault, driver, revision)
  }
}
