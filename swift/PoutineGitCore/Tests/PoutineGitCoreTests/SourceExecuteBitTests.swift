import Foundation
import PoutineChaosTestSupport
import XCTest
@testable import PoutineGitCore

/// A peer's tree can hold a file at mode 0755 (an extensionless script in a source's `assets` folder). Sync
/// applies it without the execute bit (SEC-2, SEC-3).
final class SourceExecuteBitTests: XCTestCase {
  private let driver = BundledLibGit2RepositoryDriver()

  @discardableResult
  private func git(_ args: [String], in dir: URL) -> String {
    runTestProcess(["git", "-c", "user.name=T", "-c", "user.email=t@poutine.app"] + args, in: dir).out
  }

  func testASyncedExecutableSourceFileIsWrittenWithoutTheExecuteBit() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("exec-bit-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    git(["init", "-q", "-b", "main"], in: root)
    try "seed\n".write(to: root.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8)
    git(["add", "-A"], in: root)
    git(["commit", "-q", "-m", "seed"], in: root)
    git(["checkout", "-q", "-b", "imported"], in: root)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("assets/source_1"), withIntermediateDirectories: true)
    let script = root.appendingPathComponent("assets/source_1/run")
    let tool = root.appendingPathComponent("tool.sh")
    for file in [script, tool] {
      try "#!/bin/sh\necho hi\n".write(to: file, atomically: true, encoding: .utf8)
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
    }
    git(["add", "-A"], in: root)
    // Said to the index too: a Windows file system keeps no execute bit for `add` to read.
    git(["update-index", "--chmod=+x", "assets/source_1/run", "tool.sh"], in: root)
    git(["commit", "-q", "-m", "peer script"], in: root)
    XCTAssertTrue(git(["ls-tree", "imported", "assets/source_1/run"], in: root).hasPrefix("100755"), "the peer's tree holds it executable")
    git(["checkout", "-q", "main"], in: root)

    _ = try await driver.merge(repoPath: root, branch: "imported", into: "main", conflictResolver: DefaultPoutineGitConflictResolver(), excluding: [])

    XCTAssertEqual(try String(contentsOf: script, encoding: .utf8), "#!/bin/sh\necho hi\n", "the merge applied")
    let mode = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: script.path)[.posixPermissions] as? Int)
    XCTAssertEqual(mode & 0o111, 0, "no execute bit")
    // A Windows file system keeps no execute bit, so there is none to keep there.
    #if !os(Windows)
    let toolMode = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: tool.path)[.posixPermissions] as? Int)
    XCTAssertEqual(toolMode & 0o100, 0o100, "a file outside an assets folder keeps its mode")
    #endif
  }
}
