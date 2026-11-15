import Foundation
@testable import PoutineListeningCore
import XCTest

final class ListeningEventLogTests: XCTestCase {
  private var directory: URL!

  override func setUpWithError() throws {
    try super.setUpWithError()
    directory = FileManager.default.temporaryDirectory.appendingPathComponent("listening-log-\(UUID().uuidString)", isDirectory: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: directory)
    try super.tearDownWithError()
  }

  private var logURL: URL { directory.appendingPathComponent("PoutineListening/events.json") }

  func testPersistenceRoundTripsAcrossARelaunch() throws {
    let harness = CoreHarness(logURL: logURL)
    harness.core.load(try ListeningFixtures.sampleProgram())
    harness.core.handle(.didntGetIt)
    harness.core.handle(.nextTrack)
    harness.core.playCurrentSegmentToEnd()
    harness.core.handle(.gotIt)
    XCTAssertNil(harness.log.lastPersistError)
    XCTAssertTrue(FileManager.default.fileExists(atPath: logURL.path))

    // A new process (the app was suspended and killed) reads the same log.
    let reopened = ListeningEventLog(fileURL: logURL)
    XCTAssertEqual(reopened.events, harness.log.events)
    XCTAssertEqual(reopened.events.map(\.payload.type), ["position", "didntGetIt", "graded"])
  }

  func testDrainEmptiesTheLogOnDiskToo() throws {
    let log = ListeningEventLog(fileURL: logURL)
    log.append(ListeningEvent(id: "lev_1", at: "2026-10-04T12:00:00.000Z", payload: .addedToQueue(conceptSlug: "softmax")))
    log.append(ListeningEvent(id: "lev_2", at: "2026-10-04T12:00:01.000Z", payload: .conceptCompleted(conceptSlug: "softmax")))
    let drained = log.drain()
    XCTAssertEqual(drained.map(\.id), ["lev_1", "lev_2"])
    XCTAssertEqual(log.count, 0)
    XCTAssertEqual(log.drain(), [])
    XCTAssertEqual(ListeningEventLog(fileURL: logURL).events, [])
  }

  func testKeepsOnlyTheNewestUndrainedPosition() {
    let log = ListeningEventLog(fileURL: nil)
    let position = { (sentence: Int) in ListeningPosition(programId: "p", chapterIndex: 0, segmentIndex: 0, sentenceIndex: sentence) }
    log.append(ListeningEvent(id: "a", at: "t", payload: .position(position(0))))
    log.append(ListeningEvent(id: "b", at: "t", payload: .didntGetIt(conceptSlug: "s")))
    log.append(ListeningEvent(id: "c", at: "t", payload: .position(position(1))))
    XCTAssertEqual(log.events.map(\.id), ["b", "c"])
  }

  func testAnUnreadableFileStartsEmpty() throws {
    try FileManager.default.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("not json".utf8).write(to: logURL)
    let log = ListeningEventLog(fileURL: logURL)
    XCTAssertEqual(log.events, [])
    log.append(ListeningEvent(id: "x", at: "t", payload: .didntGetIt(conceptSlug: "s")))
    XCTAssertEqual(ListeningEventLog(fileURL: logURL).events.map(\.id), ["x"])
  }

  func testTheFileIsVersioned() throws {
    let log = ListeningEventLog(fileURL: logURL)
    log.append(ListeningEvent(id: "x", at: "t", payload: .didntGetIt(conceptSlug: "s")))
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: logURL)) as? [String: Any])
    XCTAssertEqual(json["format"] as? String, "poutine.listening_event_log.v1")
  }
}

final class ListeningWatchMessageTests: XCTestCase {
  func testRoundTripsEveryCommand() throws {
    for command in ListeningCommand.allCases {
      let message = ListeningWatchMessage(id: "m1", command: command)
      XCTAssertTrue(ListeningWatchMessage.isEnvelope(message.payload))
      XCTAssertEqual(try ListeningWatchMessage.decode(message.payload), message)
    }
  }

  func testIgnoresCapturesAndRejectsBadCommands() {
    XCTAssertFalse(ListeningWatchMessage.isEnvelope(["poutineMessage": "watchCapture"]))
    var payload = ListeningWatchMessage(command: .play).payload
    payload["command"] = "selfDestruct"
    XCTAssertThrowsError(try ListeningWatchMessage.decode(payload)) { error in
      XCTAssertEqual(error as? ListeningWatchMessageError, .unknownCommand("selfDestruct"))
    }
    payload["format"] = "poutine.listening_command.v0"
    XCTAssertThrowsError(try ListeningWatchMessage.decode(payload)) { error in
      XCTAssertEqual(error as? ListeningWatchMessageError, .invalidFormat("poutine.listening_command.v0"))
    }
  }

  func testReplyCarriesTheState() {
    let reply = ListeningWatchMessage.reply(accepted: true, status: .paused, awaitingAnswer: true)
    XCTAssertEqual(reply["accepted"] as? Bool, true)
    XCTAssertEqual(reply["status"] as? String, "paused")
    XCTAssertEqual(reply["awaitingAnswer"] as? Bool, true)
    XCTAssertNil(reply["error"])
  }
}
