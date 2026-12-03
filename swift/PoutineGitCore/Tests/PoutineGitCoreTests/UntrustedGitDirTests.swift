import Foundation
import Testing
@testable import PoutineGitCore

@Test func sanitizeUntrustedGitDirRejectsASymlinkWithoutFollowingIt() throws {
  let fixture = try GitDirFixture()
  defer { fixture.remove() }
  let hookdir = fixture.root.appendingPathComponent("hookdir", isDirectory: true)
  try FileManager.default.createDirectory(at: hookdir, withIntermediateDirectories: true)
  let script = hookdir.appendingPathComponent("run")
  try Data("keep".utf8).write(to: script)
  try FileManager.default.createSymbolicLink(
    atPath: fixture.git.appendingPathComponent("hooks").path,
    withDestinationPath: "../hookdir",
  )

  #expect(throws: UntrustedGitDirError.notADirectory) {
    try sanitizeUntrustedGitDir(fixture.git)
  }
  #expect(try String(contentsOf: script, encoding: .utf8) == "keep")
  let linked = try FileManager.default.destinationOfSymbolicLink(atPath: fixture.git.appendingPathComponent("hooks").path)
  // Windows answers with its own separator.
  #expect(linked.replacingOccurrences(of: "\\", with: "/") == "../hookdir")
}

@Test func sanitizeUntrustedGitDirStripsMetadataAndKeepsARealRef() throws {
  let fixture = try GitDirFixture()
  defer { fixture.remove() }
  let outside = fixture.root.appendingPathComponent("outside", isDirectory: true)
  try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
  try Data("stay".utf8).write(to: outside.appendingPathComponent("object"))
  try fixture.write(".git/config", "\tfilter = secret\n")
  try fixture.write(".git/hooks/run", "hook")
  try fixture.write(".git/info/attributes", "* filter=secret")
  try fixture.write(".git/commondir", "../other")
  try fixture.write(".git/config.worktree", "worktree")
  try fixture.write(".git/objects/info/alternates", outside.path)
  try fixture.write(".git/refs/heads/main", "abc\n")

  try sanitizeUntrustedGitDir(fixture.git)

  let config = try String(contentsOf: fixture.git.appendingPathComponent("config"), encoding: .utf8)
  #expect(config.contains("logallrefupdates = true"))
  // R13: core.filemode is probed as `git init` does; a temporary folder on the Mac keeps the bit.
  #expect(config.contains("\tfilemode = \(volumeKeepsExecutableBit)\n"))
  #expect(try FileManager.default.contentsOfDirectory(atPath: fixture.git.path).allSatisfy { !$0.hasPrefix("config.filemode-probe") })
  #expect(!config.contains("secret"))
  #expect(try String(contentsOf: fixture.git.appendingPathComponent("refs/heads/main"), encoding: .utf8) == "abc\n")
  #expect(try String(contentsOf: outside.appendingPathComponent("object"), encoding: .utf8) == "stay")
  for relative in ["hooks", "info/attributes", "commondir", "config.worktree", "objects/info/alternates"] {
    #expect(!FileManager.default.fileExists(atPath: fixture.git.appendingPathComponent(relative).path))
  }
}

private struct GitDirFixture {
  let root: URL
  var git: URL { root.appendingPathComponent("vault/.git", isDirectory: true) }

  init() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("untrusted-git-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: git, withIntermediateDirectories: true)
  }

  func write(_ relative: String, _ text: String) throws {
    let url = root.appendingPathComponent("vault").appendingPathComponent(relative)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: url)
  }

  func remove() {
    try? FileManager.default.removeItem(at: root)
  }
}

/// Windows file systems keep no execute bit, so git records `filemode = false` there.
private let volumeKeepsExecutableBit: Bool = {
  #if os(Windows)
  false
  #else
  true
  #endif
}()
