import Foundation
import Testing
@testable import PoutineSyncCore

@Suite struct SyncJournalPruneSuite {
  /// The journal writes one file per phase per sync and is otherwise unbounded;
  /// pruneCompleted must cap it to the most-recent N.
  @Test func pruneCompletedCapsJournalToKeepRecent() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("journal-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let journal = SyncJournalManager(repoPath: tmp)
    let dir = tmp.appendingPathComponent(".poutine/sync/journal")

    for _ in 0..<25 {
      let entry = try await journal.start(phase: .committing)
      try await journal.complete(entry: entry, success: true)
    }
    func jsonCount() -> Int {
      let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
      return files.filter { $0.pathExtension == "json" }.count
    }
    #expect(jsonCount() == 25)

    try await journal.pruneCompleted(keepRecent: 10)
    #expect(jsonCount() == 10)
  }
}
