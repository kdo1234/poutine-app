import Foundation
@testable import PoutineListeningCore
import XCTest

/// Reads the TypeScript fixtures directly, so the Swift types cannot drift
/// from src/learn/listening/types.ts.
final class ListeningProgramDecodingTests: XCTestCase {
  func testDecodesTheSharedSampleProgram() throws {
    let program = try ListeningFixtures.sampleProgram()
    XCTAssertEqual(program.format, "poutine.listening_program.v1")
    XCTAssertEqual(program.id, "program_fixture")
    XCTAssertEqual(program.chapters.map(\.kind), [.concept, .review])
    let segments = program.chapters.flatMap(\.segments)
    XCTAssertEqual(segments.map(\.kind), [.speech, .speech, .speech, .quizFront, .quizBack])
    XCTAssertEqual(segments.map(\.file), ["fixture-sentence.m4a", "fixture-how.m4a", nil, "fixture-front.m4a", "fixture-back.m4a"])
    XCTAssertEqual(segments[0].sentenceOffsetsMs, [0, 2900])
    XCTAssertEqual(segments[0].durationMs, 6539)
    XCTAssertTrue(segments[2].usesSystemVoice)
    XCTAssertEqual(segments[2].sentenceOffsetsMs, [])
    XCTAssertEqual(segments[3].cardId, "card_fixturesoftmaxsum")
    XCTAssertNil(segments[0].cardId)
    for segment in segments where !segment.usesSystemVoice {
      XCTAssertEqual(segment.sentenceOffsetsMs.count, segment.sentences.count, segment.unitId)
      let file = ListeningFixtures.directory.appendingPathComponent("learn-audio").appendingPathComponent(segment.file ?? "")
      XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), file.path)
    }
  }

  func testRoundTripsAndKeepsFileNullExplicit() throws {
    let program = try ListeningFixtures.sampleProgram()
    let data = try JSONEncoder().encode(program)
    XCTAssertEqual(try ListeningProgram.decode(data), program)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let chapters = try XCTUnwrap(json["chapters"] as? [[String: Any]])
    let segments = try XCTUnwrap(chapters.first?["segments"] as? [[String: Any]])
    XCTAssertTrue(segments[2]["file"] is NSNull, "file must encode as null, not be omitted")
    XCTAssertNil(segments[0]["cardId"])
  }

  func testRejectsAnotherFormatAndAnEmptyProgram() throws {
    let wrongFormat = Data(#"{"format":"poutine.listening_program.v2","id":"p","createdAt":"x","chapters":[]}"#.utf8)
    XCTAssertThrowsError(try ListeningProgram.decode(wrongFormat)) { error in
      XCTAssertEqual(error as? ListeningProgramError, .unsupportedFormat("poutine.listening_program.v2"))
    }
    let empty = Data(#"{"format":"poutine.listening_program.v1","id":"p","createdAt":"x","chapters":[{"id":"c","kind":"concept","conceptSlug":"s","title":"t","segments":[]}]}"#.utf8)
    XCTAssertThrowsError(try ListeningProgram.decode(empty)) { error in
      XCTAssertEqual(error as? ListeningProgramError, .empty)
    }
  }

  func testToleratesFractionalMilliseconds() throws {
    let json = #"{"unitId":"section:a:how","kind":"speech","conceptSlug":"a","title":"A","file":"a.m4a","sentences":["One."],"sentenceOffsetsMs":[0.4],"durationMs":1234.6}"#
    let segment = try JSONDecoder().decode(ListeningSegment.self, from: Data(json.utf8))
    XCTAssertEqual(segment.sentenceOffsetsMs, [0])
    XCTAssertEqual(segment.durationMs, 1235)
  }

  func testDecodesAndReEncodesTheSharedSampleEvents() throws {
    let data = try Data(contentsOf: ListeningFixtures.sampleEventsURL)
    let events = try JSONDecoder().decode([ListeningEvent].self, from: data)
    XCTAssertEqual(events.map(\.payload.type), ["graded", "didntGetIt", "addedToQueue", "conceptCompleted", "position"])
    XCTAssertEqual(events[0].payload, .graded(cardId: "card_fixturesoftmaxsum", result: .gotIt))
    XCTAssertEqual(events[4].payload, .position(ListeningPosition(programId: "program_fixture", chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0)))
    // Same JSON objects back out (key order aside).
    let original = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [NSDictionary])
    let reEncoded = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(events)) as? [NSDictionary])
    XCTAssertEqual(reEncoded, original)
  }

  func testCommandsMatchTheTypeScriptUnionAndQuizMapping() {
    XCTAssertEqual(
      ListeningCommand.allCases.map(\.rawValue),
      ["play", "pause", "togglePlayPause", "nextTrack", "previousTrack", "repeatSentence", "gotIt", "missedIt", "didntGetIt", "addToQueue"]
    )
    XCTAssertEqual(ListeningCommand.nextTrack.duringQuiz, .gotIt)
    XCTAssertEqual(ListeningCommand.previousTrack.duringQuiz, .missedIt)
    XCTAssertEqual(ListeningCommand.togglePlayPause.duringQuiz, .togglePlayPause)
  }

  func testTimestampsLookLikeToISOString() {
    XCTAssertEqual(ListeningEvent.timestamp(Date(timeIntervalSince1970: 1_791_115_200.25)), "2026-10-04T12:00:00.250Z")
  }

  /// The plugin's JSON contract (shared/contracts/native/plugins/PoutineListeningPlayer.json)
  /// types `state()` / `stateChange` as PlayerState: the snapshot must encode exactly those keys.
  func testSnapshotMatchesThePluginContract() throws {
    let contractURL = ListeningFixtures.repoRoot.appendingPathComponent("shared/contracts/native/plugins/PoutineListeningPlayer.json")
    let contract = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: contractURL)) as? [String: Any])
    let types = try XCTUnwrap(contract["types"] as? [String: Any])
    let fields = try XCTUnwrap(types["PlayerState"] as? [String: Any]).keys
    let all = Set(fields.map { $0.hasSuffix("?") ? String($0.dropLast()) : $0 })
    let required = Set(fields.filter { !$0.hasSuffix("?") })

    let core = ListeningPlayerCore(eventLog: ListeningEventLog(fileURL: nil))
    let idle = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(core.snapshot)) as? [String: Any])
    XCTAssertTrue(required.isSubset(of: Set(idle.keys)), "idle snapshot misses \(required.subtracting(idle.keys))")
    XCTAssertTrue(Set(idle.keys).isSubset(of: all))

    core.load(try ListeningFixtures.sampleProgram())
    core.handle(.nextTrack)
    let loaded = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(core.snapshot)) as? [String: Any])
    XCTAssertEqual(Set(loaded.keys), all)

    let commands = try XCTUnwrap(types["Command"] as? String)
      .split(separator: "|")
      .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " '")) }
    XCTAssertEqual(commands, ListeningCommand.allCases.map(\.rawValue))
  }
}
