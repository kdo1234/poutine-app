import Foundation
import Testing
@testable import PoutineSyncCore

@Suite struct AtomicFileTransactionSuite {
  private func tempDir() -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("atomic-\(UUID().uuidString)", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  @Test func restoreRollsBackEditsCreationsAndDeletions() throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let existing = dir.appendingPathComponent("a.txt") // edited, must revert
    let toDelete = dir.appendingPathComponent("b.txt") // deleted, must come back
    let toCreate = dir.appendingPathComponent("c.txt") // created, must be removed
    try Data("A".utf8).write(to: existing)
    try Data("B".utf8).write(to: toDelete)

    // Capture BEFORE the (simulated failed) mutation.
    let snapshots = AtomicFileTransaction.snapshot([existing, toDelete, toCreate])

    // Mutate the tree as a half-applied resolve would.
    try Data("A-edited".utf8).write(to: existing)
    try FileManager.default.removeItem(at: toDelete)
    try Data("C-new".utf8).write(to: toCreate)

    #expect(AtomicFileTransaction.restore(snapshots))

    #expect(try String(contentsOf: existing, encoding: .utf8) == "A") // reverted
    #expect(try String(contentsOf: toDelete, encoding: .utf8) == "B") // restored
    #expect(!FileManager.default.fileExists(atPath: toCreate.path)) // removed
  }

  @Test func restoreReportsFailureWhenAFileCannotBeWritten() throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let ok = dir.appendingPathComponent("ok.txt")
    try Data("x".utf8).write(to: ok)
    // A snapshot whose URL points into a non-existent, unwritable location forces a
    // restore-write failure → restore() returns false (caller surfaces a hard error).
    let bad = URL(fileURLWithPath: "/this/path/should/not/exist/\(UUID().uuidString)/f.txt")
    let snapshots = [FileSnapshot(url: ok, data: Data("x".utf8)), FileSnapshot(url: bad, data: Data("y".utf8))]
    #expect(AtomicFileTransaction.restore(snapshots) == false)
  }

  @Test func anUnreadableFileIsNotRestoredAsAbsence() throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let snapshots = AtomicFileTransaction.snapshot([dir])
    let shot = try #require(snapshots.first)
    #expect(shot.data == nil)
    #expect(shot.unreadable)
    #expect(AtomicFileTransaction.restore(snapshots) == false)
    #expect(FileManager.default.fileExists(atPath: dir.path))
  }
}
