import Foundation
import Testing
@testable import PoutineMobileCore
import PoutineSyncCore

/// SEC-1, SYNC-3: every sync-conflict call of the PoutineSync plugin names its vault and runs on
/// that vault's inbox and repository — a vault mounted beside the primary lists and resolves its
/// own conflicts (its engine's auto-sync waits on exactly that inbox), and the resolved objects
/// are re-indexed in that vault, not in the primary.
@Suite struct ConflictVaultRoutingTests {
  private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("cvr-\(name)-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  private func makeVault(_ url: URL) throws {
    let settings = url.appendingPathComponent(VaultIdentity.settingsRelativePath)
    try FileManager.default.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("format: poutine.settings.v1\nvaultId: vault_abcdefabcdef\n".utf8).write(to: settings)
  }

  /// A primary vault and a side vault `window-a` mounted beside it.
  private func mountedWork(_ name: String) throws -> (primary: URL, work: URL, registry: MountedVaultRegistry<String>) {
    let container = try tempDir(name)
    let primary = container.appendingPathComponent("Primary")
    let work = container.appendingPathComponent("Work")
    try FileManager.default.createDirectory(at: primary, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
    try makeVault(work)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])
    try registry.mount(path: work.path, primary: primary, claimant: "window-a") { url in "repo:\(url.lastPathComponent)" }
    return (primary, work, registry)
  }

  @Test func routesACallToTheMountedVaultItNamesAndToThePrimaryWhenItNamesThePrimary() throws {
    let (primary, work, registry) = try mountedWork("container")

    let mounted = try ConflictVaultAddress.resolve(root: work.path + "/", primary: primary, registry: registry)
    guard case .mounted(let root, let context) = mounted else {
      Issue.record("a mounted vault's call must run on that vault, got \(mounted)")
      return
    }
    #expect(context == "repo:Work")
    #expect(root.resolvingSymlinksInPath().path == work.resolvingSymlinksInPath().path)

    let own = try ConflictVaultAddress.resolve(root: primary.path, primary: primary, registry: registry)
    guard case .primary(let primaryRoot) = own else {
      Issue.record("the primary's call must run on the primary, got \(own)")
      return
    }
    #expect(primaryRoot == primary)
  }

  @Test func refusesACallThatNamesNoVaultOrAnUnmountedOne() throws {
    let container = try tempDir("refuse")
    let primary = container.appendingPathComponent("Primary")
    let other = container.appendingPathComponent("Other")
    try FileManager.default.createDirectory(at: other, withIntermediateDirectories: true)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])

    #expect(throws: ConflictVaultAddressError.rootRequired) {
      try ConflictVaultAddress.resolve(root: nil, primary: primary, registry: registry)
    }
    #expect(throws: ConflictVaultAddressError.rootRequired) {
      try ConflictVaultAddress.resolve(root: "", primary: primary, registry: registry)
    }
    #expect(throws: MountedVaultRegistryError.self) {
      try ConflictVaultAddress.resolve(root: other.path, primary: primary, registry: registry)
    }
  }

  @Test func refusesASideVaultThisWebViewDidNotMountAndStillResolvesThePrimary() throws {
    let (primary, work, registry) = try mountedWork("claimant")

    #expect(throws: MountedVaultRegistryError.self) {
      try ConflictVaultAddress.resolve(root: work.path, primary: primary, registry: registry, claimant: "window-b")
    }
    let own = try ConflictVaultAddress.resolve(root: primary.path, primary: primary, registry: registry, claimant: "window-b")
    guard case .primary = own else {
      Issue.record("the primary still resolves for a web view that did not mount a side vault, got \(own)")
      return
    }
  }

  @Test func reportsTheResolvedObjectsToTheIndexOfTheVaultTheyWereResolvedIn() {
    let work = URL(fileURLWithPath: "/tmp/cvr-index/Work/", isDirectory: true)
    let resolution = VaultConflictResolution(root: work, events: [
      ConflictResolutionEvent(kind: .resolved, id: "ipad:task/a.toml#name", decision: "keepLocal", objectPath: "task/a.toml"),
      ConflictResolutionEvent(kind: .updated, id: "ipad:task/b.toml#name", decision: "merge", objectPath: "task/b.toml"),
      ConflictResolutionEvent(kind: .resolved, id: "ipad:task/c.toml#name", decision: "discard", objectPath: ""),
    ])
    let changes = resolution.indexChanges
    #expect(changes?.root == MountedVaultRegistry<MobileMountedVault>.canonicalPath(work))
    #expect(changes?.changes == [VaultIndexChange(path: "task/a.toml", status: "M")])
    #expect(VaultConflictResolution(root: work, events: []).indexChanges == nil)
  }
}
