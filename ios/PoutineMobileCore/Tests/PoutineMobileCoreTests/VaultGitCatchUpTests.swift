import Foundation
import Testing
@testable import PoutineMobileCore
import PoutineGitCore
import PoutineSyncCore

// STORE-9: the web view's boot catch-up is a git diff from the commit its index records, never
// a vault scan (VaultGitCatchUp, the Mac twin electron/vaultGitCatchUp.ts).

private func temporaryVault() -> URL {
  FileManager.default.temporaryDirectory.appendingPathComponent("poutine-catch-up-\(UUID().uuidString)", isDirectory: true)
}

private func commitFiles(_ files: [String: String?], in vault: MobileMountedVault) async throws -> String {
  for (path, text) in files {
    let url = vault.repository.repoPath.appendingPathComponent(path)
    if let text {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try text.write(to: url, atomically: true, encoding: .utf8)
    } else {
      try FileManager.default.removeItem(at: url)
    }
  }
  try await vault.repository.commitLocalChanges(deviceId: "iphone_catch_up")
  return try #require(try await BundledLibGit2RepositoryDriver().refs(repoPath: vault.repository.repoPath, names: ["main"])["main"])
}

@Test func theCatchUpAnswersThePathsCommittedSinceTheIndexedCommit() async throws {
  let root = temporaryVault()
  defer { try? FileManager.default.removeItem(at: root) }
  let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: root, repoId: "vault_catch_up", deviceId: "iphone_catch_up", deviceName: "iPhone")
  _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: "vault_catch_up", deviceId: "iphone_catch_up")
  let driver = BundledLibGit2RepositoryDriver()
  let indexed = try await commitFiles(["task/task_a.toml": "name = \"a\"\n", "task/task_b.toml": "name = \"b\"\n"], in: vault)
  // A sync while the web view was not running.
  let head = try await commitFiles(["task/task_a.toml": "name = \"a2\"\n", "task/task_b.toml": nil, "task/task_c.toml": "name = \"c\"\n"], in: vault)

  let result = try await VaultGitCatchUp.changes(repoPath: root, since: indexed, driver: driver)
  #expect(result.head == head)
  let byPath = Dictionary(uniqueKeysWithValues: (result.changes ?? []).map { ($0.path, $0.status) })
  #expect(byPath["task/task_a.toml"] == "M")
  #expect(byPath["task/task_b.toml"] == "D")
  #expect(byPath["task/task_c.toml"] == "A")

  // At HEAD: nothing to catch up on.
  #expect(try await VaultGitCatchUp.changes(repoPath: root, since: head, driver: driver).changes == [])
  // No recorded commit, or one this repo does not have: the web view rebuilds.
  #expect(try await VaultGitCatchUp.changes(repoPath: root, since: nil, driver: driver) == .init(head: head, changes: nil))
  #expect(try await VaultGitCatchUp.changes(repoPath: root, since: "0123456789abcdef0123456789abcdef01234567", driver: driver).changes == nil)
}
