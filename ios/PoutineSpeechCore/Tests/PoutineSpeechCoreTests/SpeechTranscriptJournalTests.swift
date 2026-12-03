import Foundation
import Testing
@testable import PoutineSpeechCore

// E2 background-recording durability: if iOS kills the app while it records
// in the background, finals the web view has not committed yet survive in
// this journal (app container, text only — never audio) and are recovered on
// the next launch (src/app/speechJournalRecovery.ts).

private func temporaryDirectory() -> URL {
  FileManager.default.temporaryDirectory.appendingPathComponent("poutine-journal-tests-\(UUID().uuidString)", isDirectory: true)
}

@Test func appendsFinalsDurablyWithIncreasingSegmentIndexes() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  #expect(try journal.append(recordingId: "rec-1", ownerId: "transcript_a", text: "First sentence.") == 0)
  #expect(try journal.append(recordingId: "rec-1", ownerId: "transcript_a", text: "Second sentence.") == 1)

  // A fresh instance (the app was killed and relaunched) reads the same finals.
  let reopened = SpeechTranscriptJournal(directory: directory)
  let pending = reopened.pending()
  #expect(pending.map(\.text) == ["First sentence.", "Second sentence."])
  #expect(pending.map(\.index) == [0, 1])
  #expect(pending.allSatisfy { $0.recordingId == "rec-1" && $0.ownerId == "transcript_a" })
}

@Test func acknowledgingRemovesCommittedSegmentsAndTheFileWhenEmpty() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  try journal.append(recordingId: "rec-1", ownerId: "t", text: "One.")
  try journal.append(recordingId: "rec-1", ownerId: "t", text: "Two.")
  try journal.append(recordingId: "rec-1", ownerId: "t", text: "Three.")
  try journal.acknowledge(recordingId: "rec-1", throughIndex: 1)
  #expect(journal.pending().map(\.text) == ["Three."])
  // Indexes keep counting after an acknowledgement.
  #expect(try journal.append(recordingId: "rec-1", ownerId: "t", text: "Four.") == 3)
  try journal.acknowledge(recordingId: "rec-1", throughIndex: 3)
  #expect(journal.pending().isEmpty)
  let leftovers = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
  #expect(leftovers.isEmpty)
}

/// Finding: another iPad window recovered the transcript of a recording that was still being
/// recorded. A live recording's segments are not pending: only a finished or killed one's are.
@Test func aRecordingStillBeingRecordedIsNotPending() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  try journal.append(recordingId: "rec-live", ownerId: "transcript_a", text: "Still talking.")
  try journal.append(recordingId: "rec-killed", ownerId: "transcript_b", text: "Left over.")
  #expect(journal.pending(excluding: ["rec-live"]).map(\.recordingId) == ["rec-killed"])
  #expect(Set(journal.pending().map(\.recordingId)) == ["rec-live", "rec-killed"])
}

@Test func acknowledgingIsIdempotent() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  try journal.append(recordingId: "rec-1", ownerId: "t", text: "One.")
  try journal.acknowledge(recordingId: "rec-1", throughIndex: 0)
  try journal.acknowledge(recordingId: "rec-1", throughIndex: 0)
  try journal.acknowledge(recordingId: "unknown", throughIndex: 5)
  #expect(journal.pending().isEmpty)
}

@Test func keepsRecordingsApartAndOrdersPendingSegments() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  try journal.append(recordingId: "rec-b", ownerId: "t2", text: "B0", recordedAt: Date(timeIntervalSince1970: 20))
  try journal.append(recordingId: "rec-a", ownerId: "t1", text: "A0", recordedAt: Date(timeIntervalSince1970: 10))
  try journal.append(recordingId: "rec-a", ownerId: "t1", text: "A1", recordedAt: Date(timeIntervalSince1970: 30))
  try journal.acknowledge(recordingId: "rec-b", throughIndex: 0)
  #expect(journal.pending().map(\.text) == ["A0", "A1"])
}

@Test func toleratesATornLastLineFromAKillMidWrite() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  try journal.append(recordingId: "rec-1", ownerId: "t", text: "Whole.")
  let file = try #require(try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil).first)
  let handle = try FileHandle(forWritingTo: file)
  try handle.seekToEnd()
  try handle.write(contentsOf: Data("{\"recordingId\":\"rec-1\",\"ownerId\":\"t\",\"ind".utf8))
  try handle.close()
  let reopened = SpeechTranscriptJournal(directory: directory)
  #expect(reopened.pending().map(\.text) == ["Whole."])
  // The next final still gets the next index after the whole ones.
  #expect(try reopened.append(recordingId: "rec-1", ownerId: "t", text: "Next.") == 1)
  #expect(reopened.pending().map(\.text) == ["Whole.", "Next."])
}

@Test func prunesJournalsOlderThanTheirLifetime() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  try journal.append(recordingId: "old", ownerId: "t", text: "Old.")
  try journal.append(recordingId: "new", ownerId: "t", text: "New.")
  let old = directory.appendingPathComponent(SpeechTranscriptJournal.fileName(recordingId: "old"))
  try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -8 * 24 * 60 * 60)], ofItemAtPath: old.path)
  journal.prune()
  #expect(journal.pending().map(\.recordingId) == ["new"])
}

@Test func storesTextOnlyNeverAudio() throws {
  let directory = temporaryDirectory()
  defer { try? FileManager.default.removeItem(at: directory) }
  let journal = SpeechTranscriptJournal(directory: directory)
  try journal.append(recordingId: "rec-1", ownerId: "t", text: "Hello.")
  let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
  #expect(names.allSatisfy { $0.hasSuffix(".jsonl") })
  #expect(!names.contains { [".m4a", ".wav", ".caf", ".aiff"].contains(where: $0.hasSuffix) })
}

@Test func recordingIdsCannotEscapeTheJournalDirectory() {
  #expect(SpeechTranscriptJournal.fileName(recordingId: "../../etc/passwd").contains("/") == false)
}

// The journal contract cases the TypeScript stand-in (src/app/speechJournalRecovery.test.ts,
// fakeNativeJournal) replays too: shared/contracts/speech-journal/journal-cases.json.

private struct JournalContract: Decodable {
  struct Listed: Decodable, Equatable {
    var recordingId: String
    var ownerId: String
    var index: Int
    var text: String
  }

  struct Step: Decodable {
    var op: String
    var recordingId: String?
    var ownerId: String?
    var text: String?
    var index: Int?
    var throughIndex: Int?
    var excluding: [String]?
    var expect: [Listed]?
  }

  struct Case: Decodable {
    var name: String
    var steps: [Step]
  }

  var cases: [Case]
}

private func journalContractCases() throws -> [JournalContract.Case] {
  // The file the TypeScript side reads too, in place: a symlink to it does not survive a Windows checkout.
  var url = URL(fileURLWithPath: #filePath)
  for _ in 0..<5 { url.deleteLastPathComponent() }
  url.appendPathComponent("shared/contracts/speech-journal/journal-cases.json")
  return try JSONDecoder().decode(JournalContract.self, from: Data(contentsOf: url)).cases
}

@Test func theJournalFollowsEveryContractCase() throws {
  let cases = try journalContractCases()
  #expect(!cases.isEmpty)
  for contractCase in cases {
    let directory = temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let journal = SpeechTranscriptJournal(directory: directory)
    for step in contractCase.steps {
      switch step.op {
      case "append":
        let index = try journal.append(recordingId: try #require(step.recordingId), ownerId: try #require(step.ownerId), text: try #require(step.text))
        #expect(index == step.index, "\(contractCase.name)")
      case "acknowledge":
        try journal.acknowledge(recordingId: try #require(step.recordingId), throughIndex: try #require(step.throughIndex))
      case "pending":
        let listed = journal.pending(excluding: Set(step.excluding ?? []))
          .map { JournalContract.Listed(recordingId: $0.recordingId, ownerId: $0.ownerId, index: $0.index, text: $0.text) }
          .sorted { ($0.recordingId, $0.index) < ($1.recordingId, $1.index) }
        #expect(listed == step.expect, "\(contractCase.name)")
      default:
        Issue.record("unknown journal step \(step.op) in \(contractCase.name)")
      }
    }
  }
}
