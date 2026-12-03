import Foundation
import PoutineSyncTestSupport
@testable import PoutineGitCore
import XCTest

/// Wave 7 (Mac ↔ iPhone): the Mac LAN helper's own commits read "save: ios Alex's MacBook Pro …"
/// because LibGit2VaultRepository hard-coded osName "ios"; the vault history then misreports
/// which device kind made a change. A commit names the platform the code runs on.
final class SaveCommitPlatformTests: XCTestCase {
  func testCommitLocalChangesNamesThePlatformItRunsOn() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("save-platform-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root.appendingPathComponent("task"), withIntermediateDirectories: true)
    let driver = BundledLibGit2RepositoryDriver()
    let repo = LibGit2VaultRepository(repoPath: root, repoId: "vault", deviceId: "dev-1", deviceName: "Test Mac", driver: driver)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    try Data("x".utf8).write(to: root.appendingPathComponent("task/task_platform01.toml"))
    try await repo.commitLocalChanges(deviceId: "dev-1")

    let process = Process()
    let processProgram = testProgram("git", ["-C", root.path, "log", "-1", "--format=%s"])
    process.executableURL = processProgram.url
    process.arguments = processProgram.arguments
    let out = Pipe()
    process.standardOutput = out
    try process.run()
    process.waitUntilExit()
    let subject = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    #if os(macOS)
    XCTAssertTrue(subject.hasPrefix("save: macos Test Mac dev-1 "), subject)
    #elseif os(Linux)
    XCTAssertTrue(subject.hasPrefix("save: linux Test Mac dev-1 "), subject)
    #elseif os(Windows)
    XCTAssertTrue(subject.hasPrefix("save: windows Test Mac dev-1 "), subject)
    #else
    XCTAssertTrue(subject.hasPrefix("save: ios Test Mac dev-1 "), subject)
    #endif
  }
}
