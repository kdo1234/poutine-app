import Foundation
@testable import PoutineListeningCore
import XCTest

/// iPhone → Watch state message and the Watch Listening screen's reducer (slice E).
final class ListeningWatchStateTests: XCTestCase {
  private func quizState(sentAtMs: Int64 = 2000) -> ListeningWatchState {
    ListeningWatchState(
      status: .playing,
      awaitingAnswer: true,
      programId: "walk_1",
      chapterIndex: 1,
      chapterCount: 2,
      chapterTitle: "Review: Softmax",
      sectionTitle: ListeningWatchState.awaitingAnswerSection,
      segmentKind: .quizFront,
      sentAtMs: sentAtMs
    )
  }

  // MARK: Encode / decode

  func testStateRoundTripsThroughAPropertyList() throws {
    let state = quizState()
    XCTAssertTrue(ListeningWatchState.isEnvelope(state.payload))
    XCTAssertFalse(ListeningWatchMessage.isEnvelope(state.payload), "A state must not look like a command to the iPhone's handler.")
    // WatchConnectivity carries property lists: numbers come back as NSNumber.
    let data = try PropertyListSerialization.data(fromPropertyList: state.payload, format: .binary, options: 0)
    let decoded = try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
    XCTAssertEqual(try ListeningWatchState.decode(decoded), state)
  }

  func testIdleStateOmitsTheWalkFields() throws {
    let state = ListeningWatchState(status: .idle, sentAtMs: 5)
    XCTAssertNil(state.payload["programId"])
    XCTAssertNil(state.payload["chapterTitle"])
    XCTAssertEqual(try ListeningWatchState.decode(state.payload), state)
    XCTAssertFalse(state.isWalkActive)
  }

  func testRejectsOtherMessagesAndBadValues() {
    XCTAssertThrowsError(try ListeningWatchState.decode(["poutineMessage": "watchCaptureReceipt"])) { error in
      XCTAssertEqual(error as? ListeningWatchStateError, .notAState)
    }
    XCTAssertThrowsError(try ListeningWatchState.decode(ListeningWatchMessage(command: .play).payload)) { error in
      XCTAssertEqual(error as? ListeningWatchStateError, .notAState)
    }
    var payload = quizState().payload
    payload["format"] = "poutine.listening_state.v0"
    XCTAssertThrowsError(try ListeningWatchState.decode(payload)) { error in
      XCTAssertEqual(error as? ListeningWatchStateError, .invalidFormat("poutine.listening_state.v0"))
    }
    payload = quizState().payload
    payload["status"] = "rewinding"
    XCTAssertThrowsError(try ListeningWatchState.decode(payload)) { error in
      XCTAssertEqual(error as? ListeningWatchStateError, .invalidStatus("rewinding"))
    }
  }

  func testUnknownSegmentKindFromANewerPhoneIsDropped() throws {
    var payload = quizState().payload
    payload["segmentKind"] = "interlude"
    XCTAssertNil(try ListeningWatchState.decode(payload).segmentKind)
  }

  func testReplyDecodesWhatTheIPhoneSends() {
    let accepted = ListeningWatchMessage.reply(accepted: true, status: .paused, awaitingAnswer: true)
    XCTAssertEqual(ListeningWatchReply.decode(accepted), ListeningWatchReply(accepted: true, status: .paused, awaitingAnswer: true))
    let refused = ListeningWatchMessage.reply(accepted: false, status: .idle, awaitingAnswer: false, error: "Nothing is loaded.")
    XCTAssertEqual(ListeningWatchReply.decode(refused), ListeningWatchReply(accepted: false, status: .idle, error: "Nothing is loaded."))
    XCTAssertNil(ListeningWatchReply.decode([:]), "An empty reply is not a listening reply.")
  }

  // MARK: From the player snapshot

  func testStateFromTheSampleProgramNamesChapterAndSection() throws {
    let harness = CoreHarness()
    harness.core.load(try ListeningFixtures.sampleProgram())
    harness.core.playCurrentSegmentToEnd()
    let state = ListeningWatchState(snapshot: harness.core.snapshot, sentAt: harness.clock.date)
    XCTAssertEqual(state.status, .playing)
    XCTAssertEqual(state.chapterTitle, "Softmax")
    XCTAssertEqual(state.sectionTitle, "How it works")
    XCTAssertEqual(state.chapterIndex, 0)
    XCTAssertEqual(state.chapterCount, 2)
    XCTAssertTrue(state.isWalkActive)
    XCTAssertEqual(state.sentAtMs, 1_791_115_200_000)
  }

  func testStateInTheQuizPauseAsksForTheAnswer() throws {
    let harness = CoreHarness()
    harness.core.load(try ListeningFixtures.sampleProgram())
    harness.core.handle(.nextTrack)
    XCTAssertEqual(ListeningWatchState(snapshot: harness.core.snapshot, sentAt: harness.clock.date).sectionTitle, "Question")
    harness.core.playCurrentSegmentToEnd()
    let state = ListeningWatchState(snapshot: harness.core.snapshot, sentAt: harness.clock.date)
    XCTAssertTrue(state.awaitingAnswer)
    XCTAssertEqual(state.sectionTitle, ListeningWatchState.awaitingAnswerSection)
    harness.core.handle(.gotIt)
    XCTAssertEqual(ListeningWatchState(snapshot: harness.core.snapshot, sentAt: harness.clock.date).sectionTitle, "Answer")
  }

  func testUnloadedPlayerSendsAnInactiveState() throws {
    let harness = CoreHarness()
    harness.core.load(try ListeningFixtures.sampleProgram())
    harness.core.unload()
    let state = ListeningWatchState(snapshot: harness.core.snapshot, sentAt: harness.clock.date)
    XCTAssertEqual(state.status, .idle)
    XCTAssertNil(state.programId)
    XCTAssertNil(state.chapterTitle)
    XCTAssertFalse(state.isWalkActive)
  }

  func testSectionTitleRules() {
    func section(_ chapter: String?, _ segment: String?, _ kind: ListeningSegmentKind? = .speech, quiz: Bool = false) -> String? {
      ListeningWatchState.sectionTitle(chapterTitle: chapter, segmentTitle: segment, segmentKind: kind, awaitingAnswer: quiz)
    }
    XCTAssertEqual(section("Softmax", "Softmax — Common mistake"), "Common mistake")
    XCTAssertEqual(section("Softmax", "Softmax: Key points"), "Key points")
    XCTAssertNil(section("Softmax", "Softmax"))
    XCTAssertEqual(section("Softmax", "Something else"), "Something else")
    XCTAssertNil(section("Softmax", "  "))
    XCTAssertEqual(section("Review: Softmax", "Review: Softmax", .quizBack), "Answer")
    XCTAssertEqual(section("Review: Softmax", "Review: Softmax", .quizFront, quiz: true), ListeningWatchState.awaitingAnswerSection)
  }

  // MARK: Publisher (iPhone side)

  func testPublisherSendsOnlyWhenWhatTheWatchShowsChanges() throws {
    let harness = CoreHarness()
    var publisher = ListeningWatchStatePublisher()
    harness.core.load(try ListeningFixtures.sampleProgram())
    XCTAssertNotNil(publisher.next(for: harness.core.snapshot, at: harness.clock.date), "The first state is always sent.")

    harness.clock.advance(1)
    harness.core.segmentProgress(elapsedMs: 900)
    XCTAssertNil(publisher.next(for: harness.core.snapshot, at: harness.clock.date), "Progress alone is not sent.")
    harness.core.setRate(1.5)
    XCTAssertNil(publisher.next(for: harness.core.snapshot, at: harness.clock.date), "Rate is not shown on the Watch.")

    harness.core.handle(.pause)
    let paused = try XCTUnwrap(publisher.next(for: harness.core.snapshot, at: harness.clock.date))
    XCTAssertEqual(paused.status, .paused)
    XCTAssertEqual(paused.sentAtMs, 1_791_115_201_000)

    harness.core.handle(.play)
    harness.core.playCurrentSegmentToEnd()
    XCTAssertEqual(publisher.next(for: harness.core.snapshot, at: harness.clock.date)?.sectionTitle, "How it works")

    publisher.reset()
    XCTAssertNotNil(publisher.next(for: harness.core.snapshot, at: harness.clock.date), "After a reset the state is sent again.")
  }

  // MARK: Watch screen reducer

  func testNoStateMeansNoButtonsAndAHint() {
    let screen = ListeningWatchScreenState()
    XCTAssertFalse(screen.isWalkActive)
    XCTAssertFalse(screen.canPlayPause)
    XCTAssertEqual(screen.actionButtons, [])
    XCTAssertEqual(screen.title, "Listening")
    XCTAssertEqual(screen.subtitle, ListeningWatchScreenState.nothingLoadedMessage)
  }

  func testPlayingShowsRepeatDidntGetItAndAddToQueue() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.stateReceived(ListeningWatchState(status: .playing, programId: "walk_1", chapterIndex: 0, chapterCount: 7, chapterTitle: "Softmax", sectionTitle: "How it works", segmentKind: .speech, sentAtMs: 1)))
    XCTAssertTrue(screen.isWalkActive)
    XCTAssertTrue(screen.isPlaying)
    XCTAssertTrue(screen.canPlayPause)
    XCTAssertEqual(screen.playPauseCommand, .pause)
    XCTAssertFalse(screen.showsQuizAnswers)
    XCTAssertEqual(screen.actionButtons, [.repeatSentence, .didntGetIt, .addToQueue])
    XCTAssertEqual(screen.title, "Softmax")
    XCTAssertEqual(screen.subtitle, "How it works")
    XCTAssertEqual(screen.progressLabel, "1 of 7")
  }

  func testQuizPauseShowsGotItAndMissedIt() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.stateReceived(quizState()))
    XCTAssertTrue(screen.showsQuizAnswers)
    XCTAssertEqual(screen.actionButtons, [.gotIt, .missedIt, .repeatSentence, .didntGetIt, .addToQueue])
    XCTAssertEqual(screen.subtitle, ListeningWatchState.awaitingAnswerSection)
  }

  func testOlderStateIsIgnored() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.stateReceived(quizState(sentAtMs: 2000)))
    screen.reduce(.stateReceived(ListeningWatchState(status: .paused, programId: "walk_1", sentAtMs: 1000)))
    XCTAssertEqual(screen.player, quizState(sentAtMs: 2000))
    screen.reduce(.stateReceived(ListeningWatchState(status: .paused, programId: "walk_1", sentAtMs: 3000)))
    XCTAssertEqual(screen.player?.status, .paused)
    XCTAssertEqual(screen.playPauseCommand, .play)
  }

  func testCommandThenReplyUpdatesTheState() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.stateReceived(quizState()))
    screen.reduce(.commandSent(.gotIt))
    XCTAssertEqual(screen.pendingCommand, .gotIt)
    XCTAssertEqual(screen.lastSentCommand, .gotIt)
    screen.reduce(.replyReceived(ListeningWatchReply(accepted: true, status: .playing, awaitingAnswer: false)))
    XCTAssertNil(screen.pendingCommand)
    XCTAssertFalse(screen.showsQuizAnswers, "The answer ends the quiz pause before the next state arrives.")
    XCTAssertNil(screen.player?.sectionTitle)
    XCTAssertEqual(screen.lastSentCommand, .gotIt)
    XCTAssertNil(screen.message)
  }

  func testRefusedCommandWhenNothingIsLoaded() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.stateReceived(ListeningWatchState(status: .paused, programId: "walk_1", chapterTitle: "Softmax", sentAtMs: 1)))
    screen.reduce(.commandSent(.play))
    screen.reduce(.replyReceived(ListeningWatchReply(accepted: false, status: .idle, error: "Nothing is loaded.")))
    XCTAssertFalse(screen.isWalkActive)
    XCTAssertEqual(screen.message, ListeningWatchScreenState.nothingLoadedMessage)
    screen.reduce(.stateReceived(ListeningWatchState(status: .playing, programId: "walk_2", sentAtMs: 2)))
    XCTAssertNil(screen.message, "A walk starting clears the hint.")
  }

  func testRefusedCommandShowsTheIPhonesError() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.commandSent(.play))
    screen.reduce(.replyReceived(ListeningWatchReply(accepted: false, error: "Unknown listening command: x")))
    XCTAssertEqual(screen.message, "Unknown listening command: x")
  }

  func testSendFailureClearsPendingAndExplains() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.stateReceived(quizState()))
    screen.reduce(.commandSent(.togglePlayPause))
    screen.reduce(.sendFailed(""))
    XCTAssertNil(screen.pendingCommand)
    XCTAssertEqual(screen.message, ListeningWatchScreenState.unreachableMessage)
    XCTAssertTrue(screen.showsQuizAnswers, "A failed send leaves the iPhone's state as it was.")
    screen.reduce(.commandSent(.gotIt))
    XCTAssertNil(screen.message, "Sending again clears the message.")
  }

  func testFinishedWalk() {
    var screen = ListeningWatchScreenState()
    screen.reduce(.stateReceived(ListeningWatchState(status: .finished, programId: "walk_1", chapterTitle: "Softmax", sentAtMs: 1)))
    XCTAssertFalse(screen.isWalkActive)
    XCTAssertFalse(screen.canPlayPause)
    XCTAssertEqual(screen.title, "Walk finished")
    XCTAssertNil(screen.subtitle)
    XCTAssertEqual(screen.actionButtons, [])
  }

  // MARK: Deep links and labels

  func testDeepLinksRoundTrip() throws {
    XCTAssertEqual(ListeningWatchDeepLink.resume.absoluteString, "poutine-watch://listen/resume")
    XCTAssertEqual(ListeningWatchDeepLink.action(for: ListeningWatchDeepLink.resume), .resume)
    XCTAssertEqual(ListeningWatchDeepLink.action(for: ListeningWatchDeepLink.open), .open)
    XCTAssertNil(ListeningWatchDeepLink.action(for: try XCTUnwrap(URL(string: "poutine-watch://capture/record"))))
    XCTAssertNil(ListeningWatchDeepLink.action(for: try XCTUnwrap(URL(string: "poutine-watch://listen/rewind"))))
  }

  func testEveryCommandHasALabelIconAndIdentifier() {
    for command in ListeningCommand.allCases {
      XCTAssertFalse(command.watchLabel.isEmpty)
      XCTAssertFalse(command.watchSystemImage.isEmpty)
      XCTAssertEqual(command.watchAccessibilityIdentifier, "watchListening.\(command.rawValue)")
    }
  }
}
