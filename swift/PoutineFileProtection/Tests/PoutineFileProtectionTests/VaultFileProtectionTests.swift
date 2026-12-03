import Foundation
import Testing
@testable import PoutineFileProtection

/// Vault encryption at rest v1 (docs/vault-encryption-design.md) and the POSIX permissions owner
/// (N6). The class choice, the permissions and the recursive walk are platform-independent and
/// tested here; the Data Protection round-trip is asserted on iOS only, where it is enforced.
@Suite struct VaultFileProtectionTests {
  // Apple only: data protection classes exist on Apple systems.
  #if canImport(Darwin)
  @Test func protectionClassIsCompleteUntilFirstUserAuthentication() {
    #expect(VaultFileProtection.protectionType == .completeUntilFirstUserAuthentication)
    let attributes = VaultFileProtection.attributes(.protected, isDirectory: false)
    #expect(attributes[.protectionKey] as? FileProtectionType == .completeUntilFirstUserAuthentication)
  }
  #endif

  @Test func enforcementMatchesPlatform() {
    #if os(iOS) || os(watchOS)
    #expect(VaultFileProtection.isEnforced)
    #expect(VaultFileProtection.creationAttributes?[.protectionKey] as? FileProtectionType == .completeUntilFirstUserAuthentication)
    #expect(VaultFileProtection.atomicWriteOptions.contains(.completeFileProtectionUntilFirstUserAuthentication))
    #else
    #expect(!VaultFileProtection.isEnforced)
    #expect(VaultFileProtection.creationAttributes == nil)
    #expect(VaultFileProtection.atomicWriteOptions == [.atomic])
    #endif
  }

  // Not on Windows: it has no POSIX permission bits to set or read back.
  #if !os(Windows)
  @Test(arguments: [
    (VaultFileProtection.Item.ownerOnly, 0o700, 0o600),
    (VaultFileProtection.Item.readable, 0o755, 0o644),
  ])
  func posixItemsSetFolderAndFilePermissions(item: VaultFileProtection.Item, folderMode: Int, fileMode: Int) throws {
    let fm = FileManager.default
    let dir = fm.temporaryDirectory.appendingPathComponent("vault-permissions-\(UUID().uuidString)", isDirectory: true)
    defer { try? fm.removeItem(at: dir) }
    try fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let file = dir.appendingPathComponent("item.json")
    try Data("{}".utf8).write(to: file)
    try VaultFileProtection.apply(item, to: dir)
    try VaultFileProtection.apply(item, to: file)
    #expect((try fm.attributesOfItem(atPath: dir.path)[.posixPermissions] as? NSNumber)?.intValue == folderMode)
    #expect((try fm.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber)?.intValue == fileMode)
    #expect(VaultFileProtection.creationAttributes(item, isDirectory: false)?[.posixPermissions] as? Int == fileMode)
  }
  #endif

  @Test func aFailedProtectionWriteSurfaces() {
    let missing = URL(fileURLWithPath: "/nonexistent/\(UUID().uuidString)")
    #expect(throws: (any Error).self) { try VaultFileProtection.apply(.ownerOnly, to: missing) }
    #if os(iOS) || os(watchOS)
    #expect(throws: (any Error).self) { try VaultFileProtection.apply(.protected, to: missing) }
    #endif
  }

  @Test func applyRecursivelyVisitsEveryItemAndThrowsTheFirstFailureAfterTheWalk() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("vault-protection-\(UUID().uuidString)", isDirectory: true)
    defer { try? fm.removeItem(at: root) }
    try fm.createDirectory(at: root.appendingPathComponent("tasks"), withIntermediateDirectories: true)
    try fm.createDirectory(at: root.appendingPathComponent(".git/objects"), withIntermediateDirectories: true)
    try Data("id = \"task_a\"".utf8).write(to: root.appendingPathComponent("tasks/task_a.toml"))
    try Data("ref: refs/heads/main\n".utf8).write(to: root.appendingPathComponent(".git/HEAD"))
    try Data("blob".utf8).write(to: root.appendingPathComponent(".git/objects/aa"))

    // The macOS temp dir is symlinked (/var → /private/var), so relativize
    // against both spellings of the root path.
    let rootPaths = [root.path, root.resolvingSymlinksInPath().path, "/private" + root.path]
    var visited: Set<String> = []
    func relative(_ path: String) -> String {
      for rootPath in rootPaths {
        if path == rootPath { return "." }
        if path.hasPrefix(rootPath + "/") { return String(path.dropFirst(rootPath.count + 1)) }
      }
      return path
    }
    #expect(throws: CocoaError.self) {
      try VaultFileProtection.applyRecursively(toVaultAt: root, fileManager: fm) { url in
        let path = relative(url.path)
        visited.insert(path)
        if path == "tasks" { throw CocoaError(.fileWriteNoPermission) }
      }
    }
    #expect(visited == [".", "tasks", "tasks/task_a.toml", ".git", ".git/HEAD", ".git/objects", ".git/objects/aa"])
  }

  #if os(iOS)
  /// On-device/simulator assertion that a freshly written vault file actually
  /// carries the protection class after apply(). Compiled only for iOS.
  @Test func appliedAttributeRoundTripsOnIOS() throws {
    let fm = FileManager.default
    let dir = fm.temporaryDirectory.appendingPathComponent("vault-protection-ios-\(UUID().uuidString)", isDirectory: true)
    defer { try? fm.removeItem(at: dir) }
    try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: VaultFileProtection.creationAttributes)
    let file = dir.appendingPathComponent("note.md")
    try Data("hello".utf8).write(to: file, options: .atomic)
    try VaultFileProtection.apply(to: file)
    let attributes = try fm.attributesOfItem(atPath: file.path)
    #expect(attributes[.protectionKey] as? FileProtectionType == .completeUntilFirstUserAuthentication)
  }
  #endif
}
