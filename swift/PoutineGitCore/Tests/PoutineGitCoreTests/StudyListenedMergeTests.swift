import Foundation
@testable import PoutineGitCore
import Testing

// Learn listening mode (docs/learn/listening-mode-design.md, "Resume across devices"): the resume
// position lives on the concept's `study` file as listenedAt / listenedUnit / listenedSentence.
// Two devices listening to the same concept between syncs both change all three; the newer
// listenedAt wins the WHOLE position (never a unit from one device with the other's sentence),
// the same on every device, and never as a conflict.
@Suite("study listening position merge")
struct StudyListenedMergeTests {
  init() {
    TestJSRuntime.install()
  }

  private let path = "study/study_softmax.md"

  private func study(updatedAt: String, listened: (at: String, unit: String, sentence: Int)?, notebook: String = "my notes") -> String {
    var lines = [
      "format = \"poutine.study.v1\"",
      "id = \"study_softmax\"",
      "createdAt = \"2026-10-01T08:00:00.000Z\"",
      "updatedAt = \"\(updatedAt)\"",
      "pinned = false",
      "archived = false",
      "slug = \"softmax\"",
      "state = \"in-progress\"",
      "known = false",
    ]
    if let listened {
      lines += [
        "listenedAt = \"\(listened.at)\"",
        "listenedUnit = \"\(listened.unit)\"",
        "listenedSentence = \(listened.sentence)",
      ]
    }
    return "+++\n" + lines.joined(separator: "\n") + "\n+++\n\(notebook)\n"
  }

  private func merged(base: String, ours: String, theirs: String) -> String? {
    guard case let .merged(text) = PoutineConflictResolver.mergeWorkspaceObject(path: path, objectType: "study", base: base, ours: ours, theirs: theirs) else { return nil }
    return text
  }

  @Test func newerListenedAtWinsTheWholePositionOnBothDevices() throws {
    let base = study(updatedAt: "2026-10-04T08:00:00.000Z", listened: ("2026-10-04T08:00:00.000Z", "section:softmax:sentence", 0))
    // The Mac got further in the morning; the phone listened later (a different unit, an earlier sentence).
    let mac = study(updatedAt: "2026-10-04T09:00:00.000Z", listened: ("2026-10-04T09:00:00.000Z", "section:softmax:why", 3))
    let phone = study(updatedAt: "2026-10-04T18:30:00.000Z", listened: ("2026-10-04T18:30:00.000Z", "section:softmax:how", 1))

    let onMac = try #require(merged(base: base, ours: mac, theirs: phone), "listening on two devices must merge, not conflict")
    let onPhone = try #require(merged(base: base, ours: phone, theirs: mac))
    for text in [onMac, onPhone] {
      #expect(text.contains("listenedAt = 2026-10-04T18:30:00.000Z"))
      #expect(text.contains("listenedUnit = \"section:softmax:how\""))
      #expect(text.contains("listenedSentence = 1"))
      #expect(text.contains("updatedAt = 2026-10-04T18:30:00.000Z"))
    }
    #expect(onMac == onPhone)
  }

  @Test func equalListenedAtStillConvergesDeterministically() throws {
    let base = study(updatedAt: "2026-10-04T08:00:00.000Z", listened: nil)
    let mac = study(updatedAt: "2026-10-04T09:00:00.000Z", listened: ("2026-10-04T09:00:00.000Z", "section:softmax:why", 3))
    let phone = study(updatedAt: "2026-10-04T09:00:00.000Z", listened: ("2026-10-04T09:00:00.000Z", "section:softmax:how", 1))
    let onMac = try #require(merged(base: base, ours: mac, theirs: phone))
    let onPhone = try #require(merged(base: base, ours: phone, theirs: mac))
    #expect(onMac == onPhone)
  }

  @Test func aPositionOnOneSideAndANotebookEditOnTheOtherBothSurvive() throws {
    let base = study(updatedAt: "2026-10-04T08:00:00.000Z", listened: nil)
    let mac = study(updatedAt: "2026-10-04T09:00:00.000Z", listened: nil, notebook: "my notes, edited")
    let phone = study(updatedAt: "2026-10-04T10:00:00.000Z", listened: ("2026-10-04T10:00:00.000Z", "section:softmax:how", 2))
    let text = try #require(merged(base: base, ours: mac, theirs: phone))
    #expect(text.contains("listenedUnit = \"section:softmax:how\""))
    #expect(text.contains("listenedSentence = 2"))
    #expect(text.contains("my notes, edited"))
  }
}
