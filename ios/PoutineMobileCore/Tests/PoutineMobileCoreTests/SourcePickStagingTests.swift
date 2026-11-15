import Foundation
import Testing
import PoutineShareStagingApple
@testable import PoutineMobileCore

// U3: the iOS Files picker for "New attachment" copies the chosen file into
// the vault's git-ignored staging area; JS then moves it into place, so the
// bytes never cross the Capacitor bridge.

private func temporaryDirectory(_ label: String) throws -> URL {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-\(label)-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  return url
}

@Test func stagesAPickedFileInsideTheVaultStagingArea() throws {
  let vault = try temporaryDirectory("vault")
  let outside = try temporaryDirectory("files")
  let picked = outside.appendingPathComponent("Scan 1 — été.pdf")
  try Data([0x25, 0x50, 0x44, 0x46, 0x00, 0xFF]).write(to: picked)

  let staged = try SourcePickStaging.stage(pickedFile: picked, vaultRoot: vault, token: "t1")

  #expect(staged.relativePath == ".poutine/picked/t1/Scan 1 _ été.pdf")
  #expect(staged.fileName == "Scan 1 _ été.pdf")
  #expect(staged.byteSize == 6)
  let copied = try Data(contentsOf: vault.appendingPathComponent(staged.relativePath))
  #expect(copied == Data([0x25, 0x50, 0x44, 0x46, 0x00, 0xFF]))
  #expect(FileManager.default.fileExists(atPath: picked.path), "the source file is copied, never moved")
}

@Test func stagingAreaIsGitIgnoredVaultState() {
  #expect(SourcePickStaging.stagingDirectory.hasPrefix(".poutine/"))
}

@Test func stagingRefusesANameThatEscapesTheStagingFolder() {
  #expect(SourceFileName.sanitized("../../etc/passwd") == "passwd")
  #expect(SourceFileName.sanitized("") == "file")
  #expect(SourceFileName.sanitized("..") == "file")
}

@Test func clearingOldStagingCopiesKeepsOnlyRecentOnes() throws {
  let vault = try temporaryDirectory("vault")
  let outside = try temporaryDirectory("files")
  let picked = outside.appendingPathComponent("a.txt")
  try Data("a".utf8).write(to: picked)
  let old = try SourcePickStaging.stage(pickedFile: picked, vaultRoot: vault, token: "old")
  let oldFolder = vault.appendingPathComponent(old.relativePath).deletingLastPathComponent()
  try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -2 * 86_400)], ofItemAtPath: oldFolder.path)
  let recent = try SourcePickStaging.stage(pickedFile: picked, vaultRoot: vault, token: "recent")

  SourcePickStaging.removeStaleStagingCopies(vaultRoot: vault, olderThan: 86_400)

  #expect(!FileManager.default.fileExists(atPath: oldFolder.path))
  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent(recent.relativePath).path))
}
