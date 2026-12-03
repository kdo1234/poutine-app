#if os(Linux)
import Foundation
import PoutineSyncTestSupport
import PoutineChaosTestSupport
import Testing
@testable import PoutineGitCore

/// Linux decides a leftover git lock by who is running (`/proc`), wherever the vault is: a home
/// folder is not an app sandbox, and another git may be working in it.
@Suite struct LinuxLockRecoveryTests {
  /// The production walk, counting only the gits this test run started.
  private func sweep(_ root: URL, now: Date = Date()) -> [String] {
    GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: root, now: now, processScan: LanFaultInjectionSuite.thisRunsProcessScan)
  }

  private func vaultWithAgedLock(under parent: URL) throws -> (root: URL, lock: URL) {
    let root = parent.appendingPathComponent("lock-recovery-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root.appendingPathComponent(".git/refs/heads"), withIntermediateDirectories: true)
    let lock = root.appendingPathComponent(".git/index.lock")
    try Data().write(to: lock)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -60)], ofItemAtPath: lock.path)
    return (root, lock)
  }

  @Test func aLockAProcessHoldsOpenIsKeptEvenInTheHomeFolder() throws {
    let (root, lock) = try vaultWithAgedLock(under: URL(fileURLWithPath: NSHomeDirectory()))
    defer { try? FileManager.default.removeItem(at: root) }
    let handle = try FileHandle(forReadingFrom: lock)
    #expect(sweep(root).isEmpty)
    #expect(FileManager.default.fileExists(atPath: lock.path))
    try handle.close()
    #expect(sweep(root) == [lock.path])
  }

  @Test func anAbandonedLockOutsideTheHomeFolderIsCleared() throws {
    let (root, lock) = try vaultWithAgedLock(under: FileManager.default.temporaryDirectory)
    defer { try? FileManager.default.removeItem(at: root) }
    #expect(sweep(root) == [lock.path])
  }

  /// A git that closed its lock and renames it later (an `update-ref --stdin` transaction) holds
  /// no descriptor: it is found by where it works.
  @Test func aLockIsKeptWhileAGitThatStartedBeforeItWorksInTheRepository() throws {
    let parent = FileManager.default.temporaryDirectory
    let root = parent.appendingPathComponent("lock-live-git-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    #expect(runTestProcess(["git", "init", "--quiet", root.path]).status == 0)
    let git = Process()
    let gitProgram = testProgram("git", ["-C", root.path, "cat-file", "--batch"])
    git.executableURL = gitProgram.url
    git.arguments = gitProgram.arguments
    let input = Pipe()
    git.standardInput = input
    git.standardOutput = FileHandle.nullDevice
    try git.run()
    defer { kill(git.processIdentifier, SIGKILL) }
    // The lock is written after the git started, and looked at once it is older than the grace.
    usleep(1_500_000)
    let lock = root.appendingPathComponent(".git/index.lock")
    try Data().write(to: lock)
    #expect(sweep(root, now: Date(timeIntervalSinceNow: 60)).isEmpty)
    #expect(FileManager.default.fileExists(atPath: lock.path))
    try input.fileHandleForWriting.close()
  }
}
#endif
