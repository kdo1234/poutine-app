import Foundation
import Testing
@testable import PoutineSyncCore

/// iOS multi-vault runtime (M1): the native vault plugins resolve every file/index/git
/// call's optional `root` against the vaults mounted beside the primary one. Only a
/// mounted, accessible folder resolves — a call can never reach an arbitrary path.
@Suite struct MountedVaultRegistryTests {
  private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("mvr-\(name)-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  /// A vault folder: it holds the settings file the app stamps (`settings/settings.yaml`).
  private func makeVault(_ url: URL) throws {
    let settings = url.appendingPathComponent(VaultIdentity.settingsRelativePath)
    try FileManager.default.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("format: poutine.settings.v1\nvaultId: vault_abcdefabcdef\n".utf8).write(to: settings)
  }

  @Test func resolvesTheRootOfACallToItsMountedVaultAndDefaultsToThePrimary() throws {
    let container = try tempDir("container")
    let primary = container.appendingPathComponent("Primary")
    let second = container.appendingPathComponent("Second")
    try FileManager.default.createDirectory(at: primary, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: second, withIntermediateDirectories: true)
    try makeVault(second)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])

    let mounted = try registry.mount(path: second.path + "/", primary: primary, claimant: "window-a") { url in "ctx:\(url.lastPathComponent)" }
    #expect(mounted.context == "ctx:Second")
    #expect(registry.context(for: second.path) == "ctx:Second")
    #expect(try registry.resolveRoot(nil, primary: primary) == primary)
    #expect(try registry.resolveRoot("", primary: primary) == primary)
    #expect(try registry.resolveRoot(second.path, primary: primary).path == second.resolvingSymlinksInPath().path)
    #if canImport(Darwin)
    // The /private/var spelling of the same folder resolves to the same vault.
    let privateSpelling = "/private" + second.resolvingSymlinksInPath().path.replacingOccurrences(of: "/private", with: "")
    #expect(registry.context(for: privateSpelling) == "ctx:Second")
    #endif
    // Mounting again is a no-op; mounting the primary never creates a context.
    _ = try registry.mount(path: second.path, primary: primary, claimant: "window-a") { _ in Issue.record("must not rebuild"); return "" }
    #expect(try registry.mount(path: primary.path, primary: primary, claimant: "window-a") { _ in "primary" }.context == nil)
  }

  @Test func refusesUnmountedMissingAndOutOfContainerRoots() throws {
    let container = try tempDir("container")
    let outside = try tempDir("outside")
    let primary = container.appendingPathComponent("Primary")
    try FileManager.default.createDirectory(at: primary, withIntermediateDirectories: true)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])

    #expect(throws: MountedVaultRegistryError.self) { try registry.resolveRoot(outside.path, primary: primary) }
    #expect(throws: MountedVaultRegistryError.self) { try registry.mount(path: outside.path, primary: primary, claimant: "window-a") { _ in "x" } }
    #expect(throws: MountedVaultRegistryError.self) { try registry.mount(path: container.appendingPathComponent("Missing").path, primary: primary, claimant: "window-a") { _ in "x" } }
    #expect(throws: MountedVaultRegistryError.self) { try registry.mount(path: "relative/path", primary: primary, claimant: "window-a") { _ in "x" } }
    // A folder the user picked (security-scoped grant) may be mounted from outside the container.
    registry.grant(outside)
    #expect(try registry.mount(path: outside.path, primary: primary, claimant: "window-a") { _ in "granted" }.context == "granted")
  }

  @Test func unmountReturnsTheContextAndStopsResolvingTheRoot() throws {
    let container = try tempDir("container")
    let primary = container.appendingPathComponent("Primary")
    let second = container.appendingPathComponent("Second")
    try makeVault(second)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])
    _ = try registry.mount(path: second.path, primary: primary, claimant: "window-a") { _ in "ctx" }
    #expect(registry.mountedPaths == [MountedVaultRegistry<String>.canonicalPath(second)])
    #expect(registry.unmount(path: second.path + "/", claimant: "window-a") == "ctx")
    #expect(registry.unmount(path: second.path, claimant: "window-a") == nil)
    #expect(throws: MountedVaultRegistryError.self) { try registry.resolveRoot(second.path, primary: primary) }
    #expect(registry.mountedPaths.isEmpty)
  }

  /// APP-5: two iPad windows mount the same vault; one window unmounting it (or closing) leaves
  /// it mounted for the other, and the vault goes only with its last claim. SEC-1: a web view's
  /// call resolves only the vaults that web view mounted.
  @Test func aVaultStaysMountedWhileAnyWindowClaimsItAndResolvesOnlyForItsClaimants() throws {
    let container = try tempDir("container")
    let primary = container.appendingPathComponent("Primary")
    let second = container.appendingPathComponent("Second")
    try makeVault(second)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])
    var builds = 0
    _ = try registry.mount(path: second.path, primary: primary, claimant: "window-a") { _ in builds += 1; return "ctx" }
    _ = try registry.mount(path: second.path, primary: primary, claimant: "window-b") { _ in builds += 1; return "other" }
    #expect(builds == 1)
    #expect(throws: MountedVaultRegistryError.self) { try registry.resolveRoot(second.path, primary: primary, claimant: "window-c") }
    #expect(try registry.resolveRoot(second.path, primary: primary, claimant: "window-b").path == second.resolvingSymlinksInPath().path)
    // Window A unmounts: B still has it.
    #expect(registry.unmount(path: second.path, claimant: "window-a") == nil)
    #expect(registry.context(for: second.path) == "ctx")
    #expect(throws: MountedVaultRegistryError.self) { try registry.resolveRoot(second.path, primary: primary, claimant: "window-a") }
    #expect(try registry.resolveRoot(second.path, primary: primary, claimant: "window-b").path == second.resolvingSymlinksInPath().path)
    // Window B closes: the vault is unmounted with its last claim.
    #expect(registry.release(claimant: "window-b").map(\.context) == ["ctx"])
    #expect(registry.context(for: second.path) == nil)
    #expect(registry.mountedPaths.isEmpty)
  }

  /// The vault that stopped being the primary stays mounted for the windows that still show it
  /// (they write their unsaved edits there before following the new primary).
  @Test func aRetiredPrimaryStaysMountedForTheWindowsThatShowedIt() throws {
    let container = try tempDir("container")
    let old = container.appendingPathComponent("Old")
    let new = container.appendingPathComponent("New")
    try makeVault(old)
    try makeVault(new)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])
    registry.adopt(old, claimants: ["window-a", "window-b"]) { "old-ctx" }
    #expect(try registry.resolveRoot(old.path, primary: new, claimant: "window-b").path == old.resolvingSymlinksInPath().path)
    #expect(registry.unmount(path: old.path, claimant: "window-a") == nil)
    #expect(registry.unmount(path: old.path, claimant: "window-b") == "old-ctx")
    #expect(throws: MountedVaultRegistryError.self) { try registry.resolveRoot(old.path, primary: new, claimant: "window-b") }
  }

  /// SEC-1: mounting bootstraps a git repository, so only exactly a vault root mounts.
  @Test func mountsOnlyExactlyAVaultRootNeverAGitDirectoryOrANestedFolder() throws {
    let container = try tempDir("container")
    let primary = container.appendingPathComponent("Primary")
    try makeVault(primary)
    try FileManager.default.createDirectory(at: primary.appendingPathComponent(".git/objects"), withIntermediateDirectories: true)
    let plain = container.appendingPathComponent("PlainFolder")
    try FileManager.default.createDirectory(at: plain, withIntermediateDirectories: true)
    let nested = primary.appendingPathComponent("notes/Nested")
    try makeVault(nested)
    let registry = MountedVaultRegistry<String>(allowedContainers: [container])
    let mountX: (String) throws -> Void = { path in _ = try registry.mount(path: path, primary: primary, claimant: "window-a") { _ in "x" } }

    // The primary's .git (any case), a folder without vault settings, the container itself.
    #expect(throws: MountedVaultRegistryError.notAccessible(primary.appendingPathComponent(".git").path)) {
      try mountX(primary.appendingPathComponent(".git").path)
    }
    #expect(throws: MountedVaultRegistryError.self) { try mountX(primary.appendingPathComponent(".GIT/objects").path) }
    #expect(throws: MountedVaultRegistryError.notAVaultRoot(plain.path)) { try mountX(plain.path) }
    #expect(throws: MountedVaultRegistryError.self) { try mountX(container.path) }
    // A folder inside the primary vault, even one holding vault settings, nests a repository.
    #expect(throws: MountedVaultRegistryError.notAVaultRoot(nested.path)) { try mountX(nested.path) }
    #expect(registry.mountedPaths.isEmpty)

    // A folder the user picked is a vault root by choice (the vault-creation flow) — but never a .git.
    registry.grant(plain)
    #expect(try registry.mount(path: plain.path, primary: primary, claimant: "window-a") { _ in "picked" }.context == "picked")
    let pickedGit = try tempDir("picked").appendingPathComponent(".git")
    try FileManager.default.createDirectory(at: pickedGit, withIntermediateDirectories: true)
    registry.grant(pickedGit)
    #expect(throws: MountedVaultRegistryError.self) { try mountX(pickedGit.path) }
    // Inside a picked folder, only a folder holding vault settings mounts.
    let pickedParent = try tempDir("picked-parent")
    registry.grant(pickedParent)
    let child = pickedParent.appendingPathComponent("Child")
    try FileManager.default.createDirectory(at: child, withIntermediateDirectories: true)
    #expect(throws: MountedVaultRegistryError.notAVaultRoot(child.path)) { try mountX(child.path) }
    try makeVault(child)
    #expect(try registry.mount(path: child.path, primary: primary, claimant: "window-a") { _ in "child" }.context == "child")
  }

  @Test func eachRefusalAnswersItsOwnTypedReasonCode() {
    #expect(MountedVaultRegistryError.notADirectory("/v").mountFailureReason == "missing")
    #expect(MountedVaultRegistryError.notAccessible("/v").mountFailureReason == "permission")
    #expect(MountedVaultRegistryError.notAVaultRoot("/v").mountFailureReason == "permission")
    #expect(MountedVaultRegistryError.notMounted("/v").mountFailureReason == "io")
  }
}
