import Foundation
import PoutineSyncCore
import Testing
#if os(Windows)
import PoutineVaultPathWindows
#else
import PoutineVaultPathPosix
#endif

private func installVaultPathFiles() {
  #if os(Windows)
  WindowsVaultPathFiles.install()
  #else
  VaultPathPosix.install()
  #endif
}

private func makeVault() throws -> URL {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-containment-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root.appendingPathComponent("note"), withIntermediateDirectories: true)
  return root
}

@Test func vaultPathContainmentAcceptsOrdinaryVaultPaths() throws {
  installVaultPathFiles()
  let root = try makeVault()
  defer { try? FileManager.default.removeItem(at: root) }
  let resolved = try VaultPathContainment.resolve("note/n1.md", in: root)
  #expect(resolved.lastPathComponent == "n1.md")
  // A not-yet-existing nested path (a new file in a new folder) is fine.
  _ = try VaultPathContainment.resolve("attachment/2026/a.png", in: root)
  _ = try VaultPathContainment.resolve(".poutine/index.sqlite", in: root)
  _ = try VaultPathContainment.resolve(".gitignore", in: root)
  _ = try VaultPathContainment.resolve("", in: root, allowRoot: true)
}

@Test func vaultPathContainmentRejectsEscapes() throws {
  let root = try makeVault()
  defer { try? FileManager.default.removeItem(at: root) }
  for bad in ["", "../outside.txt", "note/../../outside.txt", "/etc/passwd", "~/x", ".git/config", "note/.GIT/hooks/x", "a\u{0}b"] {
    #expect(throws: VaultPathContainmentError.self, "\(bad)") { try VaultPathContainment.resolve(bad, in: root) }
  }
}

@Test func vaultPathContainmentRejectsSymlinkEscapes() throws {
  let root = try makeVault()
  let outside = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-outside-\(UUID().uuidString)", isDirectory: true)
  defer {
    try? FileManager.default.removeItem(at: root)
    try? FileManager.default.removeItem(at: outside)
  }
  try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
  // A symlinked folder (e.g. synced from a peer) pointing outside the vault.
  try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("linked"), withDestinationURL: outside)
  #expect(throws: VaultPathContainmentError.self) { try VaultPathContainment.resolve("linked/file.txt", in: root) }
  // A dangling symlink can't be resolved and is refused.
  try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("note/dangling.md"), withDestinationURL: outside.appendingPathComponent("missing.md"))
  #expect(throws: VaultPathContainmentError.self) { try VaultPathContainment.resolve("note/dangling.md", in: root) }
  // A symlink that stays inside is fine.
  try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("alias"), withDestinationURL: root.appendingPathComponent("note"))
  _ = try VaultPathContainment.resolve("alias/n1.md", in: root)
}

@Test func vaultPathContainmentWriteRefusesSymlinksUntilFollowInVault() throws {
  let root = try makeVault()
  let outside = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-write-out-\(UUID().uuidString)", isDirectory: true)
  defer {
    try? FileManager.default.removeItem(at: root)
    try? FileManager.default.removeItem(at: outside)
  }
  try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
  let secret = outside.appendingPathComponent("secret.txt")
  try Data("secret\n".utf8).write(to: secret)
  let leak = root.appendingPathComponent("note/leak.md")
  try FileManager.default.createSymbolicLink(at: leak, withDestinationURL: secret)
  #expect(throws: VaultPathContainmentError.self) {
    try VaultPathContainment.writeAtomically(Data("through\n".utf8), to: leak)
  }
  #expect(try String(contentsOf: secret, encoding: .utf8) == "secret\n")

  let real = root.appendingPathComponent("note/real.md")
  try Data("real\n".utf8).write(to: real)
  let alias = root.appendingPathComponent("note/alias.md")
  try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: real)
  #expect(throws: VaultPathContainmentError.self) {
    try VaultPathContainment.writeAtomically(Data("through\n".utf8), to: alias)
  }
  try VaultPathContainment.writeAtomically(Data("followed\n".utf8), to: alias, follow: .inVault, root: root)
  #expect(try String(contentsOf: real, encoding: .utf8) == "followed\n")
  #expect(try alias.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == true)
  #expect(throws: VaultPathContainmentError.self) {
    try VaultPathContainment.writeAtomically(Data("no\n".utf8), to: leak, follow: .inVault, root: root)
  }

  let target = root.appendingPathComponent("note/a.md")
  try VaultPathContainment.writeAtomically(Data("once\n".utf8), to: target, exclusive: true)
  #expect(throws: POSIXError.self) {
    try VaultPathContainment.writeAtomically(Data("twice\n".utf8), to: target, exclusive: true)
  }
  #expect(try String(contentsOf: target, encoding: .utf8) == "once\n")
  let mode = try FileManager.default.attributesOfItem(atPath: target.path)[.posixPermissions] as? Int
  #expect(mode == 0o600)
}

@Test func vaultPathContainmentRewritesAFileWhoseNameIsTheFullNameBudget() throws {
  // WN1: the temp name does not grow with the destination's, so a 255-byte name stays rewritable.
  let root = try makeVault()
  defer { try? FileManager.default.removeItem(at: root) }
  let target = root.appendingPathComponent("note/\(String(repeating: "n", count: 252)).md")
  try VaultPathContainment.writeAtomically(Data("first\n".utf8), to: target)
  try VaultPathContainment.writeAtomically(Data("second\n".utf8), to: target)
  #expect(try String(contentsOf: target, encoding: .utf8) == "second\n")
  #expect(try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("note").path) == [target.lastPathComponent])
}

@Test func vaultPathContainmentSafeIdentifiers() {
  for good in ["paper_abc123", "task_k4r8zp2w", "7E70B663-B546-4D18-9A90-17D1972CF7EE", "a"] {
    #expect(VaultPathContainment.isSafeIdentifier(good), "\(good)")
  }
  for bad in ["", "../x", "a/b", "a.b", "a b", "é", String(repeating: "a", count: 129)] {
    #expect(!VaultPathContainment.isSafeIdentifier(bad), "\(bad)")
  }
}

@Test func vaultPathContainmentRelativePathTreatsThePrivateVarAliasAsTheSameDirectory() {
  let root = URL(fileURLWithPath: "/var/folders/vault")
  let file = URL(fileURLWithPath: "/private/var/folders/vault/note/a.toml")
  #expect(VaultPathContainment.relativePath(of: file, in: root) == "note/a.toml")
  #expect(VaultPathContainment.relativePath(of: root, in: root) == nil)
  #expect(VaultPathContainment.relativePath(of: URL(fileURLWithPath: "/etc/passwd"), in: root) == nil)
}

@Test func vaultObjectDirectoriesMapPathsToKinds() {
  // Generated from the kind registry (scripts/poutine-rules.mjs); no legacy plural folders.
  #expect(VaultObjectDirectories.kind(forPath: "\(VaultObjectDirectories.task)/task_1.toml") == "task")
  #expect(VaultObjectDirectories.kind(forPath: "tasks/task_1.toml") == nil)
  #expect(VaultObjectDirectories.kind(forPath: "settings/settings.yaml") == nil)
  #expect(!VaultObjectDirectories.all.contains("tasks"))
}
