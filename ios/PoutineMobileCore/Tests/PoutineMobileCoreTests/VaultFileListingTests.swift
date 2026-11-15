import Foundation
import Testing
@testable import PoutineMobileCore

// `vault:listDirectory`: one directory, no recursion, through the vault path owner. A path that
// leaves the vault or a linked directory is refused; a link inside is not listed.

@Suite struct VaultFileListingTests {
  private func makeVault() throws -> (root: URL, outside: URL) {
    let base = FileManager.default.temporaryDirectory.appendingPathComponent("vault-listing-\(UUID().uuidString)", isDirectory: true).resolvingSymlinksInPath()
    let root = base.appendingPathComponent("vault", isDirectory: true)
    let outside = base.appendingPathComponent("outside", isDirectory: true)
    let manager = FileManager.default
    try manager.createDirectory(at: root.appendingPathComponent("trash/b-folder/deep"), withIntermediateDirectories: true)
    try manager.createDirectory(at: root.appendingPathComponent("trash/a-folder"), withIntermediateDirectories: true)
    try manager.createDirectory(at: root.appendingPathComponent(".git"), withIntermediateDirectories: true)
    try manager.createDirectory(at: outside, withIntermediateDirectories: true)
    try "x".write(to: root.appendingPathComponent("trash/z.json"), atomically: true, encoding: .utf8)
    try manager.createSymbolicLink(at: root.appendingPathComponent("linked"), withDestinationURL: outside)
    try manager.createSymbolicLink(at: root.appendingPathComponent("trash/link-inside"), withDestinationURL: outside)
    return (root, outside)
  }

  @Test func listsOneDirectoryWithoutRecursionOrLinks() throws {
    let (root, _) = try makeVault()
    let entries = try VaultFileListing.directoryEntries(in: root, path: "trash")
    #expect(entries.map { $0["name"] as? String } == ["a-folder", "b-folder", "z.json"])
    #expect(entries.map { $0["directory"] as? Bool } == [true, true, false])
    #expect(try VaultFileListing.directoryEntries(in: root, path: "").map { $0["name"] as? String } == ["trash"])
    #expect(try VaultFileListing.directoryEntries(in: root, path: "missing").isEmpty)
  }

  @Test func refusesAPathOutsideTheVaultAndALinkedDirectory() throws {
    let (root, outside) = try makeVault()
    for path in ["..", "trash/../..", outside.path, "/etc", "linked", "linked/sub", ".git", "x/.GIT"] {
      #expect(throws: (any Error).self) { try VaultFileListing.directoryEntries(in: root, path: path) }
    }
  }
}
