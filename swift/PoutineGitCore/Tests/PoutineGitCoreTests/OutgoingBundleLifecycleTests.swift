import Foundation
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// Outgoing bundles (`.poutine/sync/outgoing-bundles`, `OutgoingBundles`): one file per
/// bundle, owned by whoever asked for it; residue a crash left is swept when the next bundle
/// is staged, so a device that only serves pulls doesn't accumulate them; and the folder is
/// made through `VaultRuntimeFolder`, never recreating an absent vault folder (SYNC-3).
@Suite struct OutgoingBundleLifecycleSuite {
  private func committedRepo(_ tmp: URL) async throws -> (repo: LanTestRepo, plan: SyncBundlePlan) {
    let repo = LanTestRepo.initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A")
    repo.writeFile("a.txt", "A\n")
    try await repo.commitLocalChanges(deviceId: "A")
    let plan = try await repo.pushPlan("main", remoteHeads: SyncHeadSummary(repoId: "vault", deviceId: "B", heads: [:]), under: NoopRepoWriteLock())
    return (repo, plan)
  }

  /// A branch this device does not have plans an empty head, and libgit2 cannot walk from one.
  @Test func aPushPlanOfABranchThisDeviceLacksWalksNoHistory() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("outgoing-no-branch-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repo, _) = try await committedRepo(tmp)
    let plan = try await repo.pushPlan("no-such-branch", remoteHeads: SyncHeadSummary(repoId: "vault", deviceId: "B", heads: [:]), under: NoopRepoWriteLock())
    #expect(!plan.hasCommits && plan.headCommit.isEmpty && plan.historyRoots.isEmpty)
  }

  @Test func eachBundleOfOneHeadGetsItsOwnFile() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("outgoing-own-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repo, plan) = try await committedRepo(tmp)
    #expect(plan.historyRoots.count == 1 && plan.historyRoots != [plan.headCommit], "a push did not name the history's root commit")
    // A push and a serve of the same head (or two peers pulling it) at once.
    let first = try await repo.createBundle(plan: plan)
    let second = try await repo.createBundle(plan: plan)
    #expect(first != second, "two bundles of one head shared a file")
    try FileManager.default.removeItem(at: first)
    #expect(FileManager.default.fileExists(atPath: second.path), "deleting one bundle deleted the other's")
  }

  @Test func stagingABundleSweepsResidueButNotABundleInUse() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("outgoing-sweep-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repo, plan) = try await committedRepo(tmp)
    let folder = OutgoingBundles.directory(repoPath: repo.repoPath)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let residue = folder.appendingPathComponent("crashed.bundle")
    let inUse = folder.appendingPathComponent("serving.bundle")
    try Data("old".utf8).write(to: residue)
    try Data("new".utf8).write(to: inUse)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -3600)], ofItemAtPath: residue.path)
    let bundle = try await repo.createBundle(plan: plan)
    #expect(!FileManager.default.fileExists(atPath: residue.path), "crash residue was kept")
    #expect(FileManager.default.fileExists(atPath: inUse.path), "a bundle another serve is using was swept")
    #expect(FileManager.default.fileExists(atPath: bundle.path))
  }

  @Test func stagingABundleNeverRecreatesAnAbsentVaultFolder() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("outgoing-absent-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    // The instant between a fresh restore's two folder renames: the vault folder is gone.
    let vault = tmp.appendingPathComponent("Vault", isDirectory: true)
    let repository = LibGit2VaultRepository(repoPath: vault, repoId: "vault", deviceId: "A", driver: UnavailableLibGit2RepositoryDriver())
    let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "abc", commits: ["abc"])
    await #expect(throws: VaultRuntimeFolderError.self) { _ = try await repository.createBundle(plan: plan) }
    #expect(!FileManager.default.fileExists(atPath: vault.path), "staging a bundle recreated the vault folder")

    // The driver's own destination folder goes the same way.
    let (source, sourcePlan) = try await committedRepo(tmp)
    let elsewhere = OutgoingBundles.directory(repoPath: vault).appendingPathComponent("x.bundle")
    await #expect(throws: VaultRuntimeFolderError.self) {
      try await BundledLibGit2RepositoryDriver().createBundle(
        repoPath: source.repoPath, baseCommit: nil, headCommit: sourcePlan.headCommit, branch: "main", destination: elsewhere
      )
    }
    #expect(!FileManager.default.fileExists(atPath: vault.path), "the driver recreated the vault folder")
  }
}
