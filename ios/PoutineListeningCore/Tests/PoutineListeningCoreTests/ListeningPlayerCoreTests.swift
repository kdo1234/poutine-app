import Foundation
@testable import PoutineListeningCore
import XCTest

/// The playback state machine, driven by the shared fixture program:
/// chapter 0 (concept "softmax"): sentence.m4a [0, 2900] 6539 ms, how.m4a [0, 1900] 4318 ms, mistake (system voice);
/// chapter 1 (review): quizFront (card_fixturesoftmaxsum), quizBack.
final class ListeningPlayerCoreTests: XCTestCase {
  private func loaded(autoplay: Bool = true) throws -> CoreHarness {
    let harness = CoreHarness()
    harness.core.load(try ListeningFixtures.sampleProgram(), autoplay: autoplay)
    return harness
  }

  /// Plays chapter 1's quiz front to its end, leaving the player in the quiz pause.
  private func atQuizPause() throws -> CoreHarness {
    let harness = try loaded()
    harness.core.handle(.nextTrack)
    XCTAssertEqual(harness.core.currentSegment?.kind, .quizFront)
    XCTAssertEqual(harness.core.playCurrentSegmentToEnd(), [])
    XCTAssertTrue(harness.core.awaitingAnswer)
    return harness
  }

  // MARK: Loading and playing

  func testLoadStartsTheFirstSegmentAndRecordsThePosition() throws {
    let harness = CoreHarness()
    let effects = harness.core.load(try ListeningFixtures.sampleProgram())
    XCTAssertEqual(effects, [.setRate(1), .startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.core.status, .playing)
    XCTAssertEqual(harness.events("position").map(\.payload), [.position(ListeningPosition(programId: "program_fixture", chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0))])
  }

  func testLoadWithoutAutoplayWaitsThenPlayStartsAndPauseResumes() throws {
    let harness = try loaded(autoplay: false)
    XCTAssertEqual(harness.core.status, .paused)
    XCTAssertEqual(harness.core.handle(.togglePlayPause), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.core.handle(.pause), [.pause])
    XCTAssertEqual(harness.core.handle(.pause), [])
    XCTAssertEqual(harness.core.handle(.play), [.resume])
    XCTAssertEqual(harness.core.status, .playing)
  }

  func testResumesAtASavedPosition() throws {
    let harness = CoreHarness()
    let resume = ListeningPosition(programId: "program_fixture", chapterIndex: 0, segmentIndex: 1, sentenceIndex: 1)
    let effects = harness.core.load(try ListeningFixtures.sampleProgram(), resume: resume)
    XCTAssertEqual(effects.last, .startSegment(chapterIndex: 0, segmentIndex: 1, sentenceIndex: 1, offsetMs: 1900))
    XCTAssertEqual(harness.core.chapterElapsedMs, 6539 + 1900)

    let other = CoreHarness()
    let ignored = ListeningPosition(programId: "another_program", chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0)
    XCTAssertEqual(other.core.load(try ListeningFixtures.sampleProgram(), resume: ignored).last, .startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0))
  }

  func testSegmentsPlayInOrderAndTheWalkFinishes() throws {
    let harness = try loaded()
    let core = harness.core
    XCTAssertEqual(core.playCurrentSegmentToEnd(), [.startSegment(chapterIndex: 0, segmentIndex: 1, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(core.playCurrentSegmentToEnd(), [.startSegment(chapterIndex: 0, segmentIndex: 2, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(core.playCurrentSegmentToEnd(), [.startSegment(chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    core.playCurrentSegmentToEnd()
    XCTAssertEqual(core.handle(.gotIt), [.startSegment(chapterIndex: 1, segmentIndex: 1, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(core.playCurrentSegmentToEnd(), [.stop])
    XCTAssertEqual(core.status, .finished)
    XCTAssertEqual(core.handle(.play), [])
  }

  // MARK: Quiz

  func testTheQuizWaitsForAnAnswer() throws {
    let harness = try atQuizPause()
    let core = harness.core
    harness.clock.advance(30)
    XCTAssertEqual(core.tick(), [])
    XCTAssertEqual(core.segmentDidFinish(), [], "a second end-of-item must not advance")
    XCTAssertEqual(core.segmentProgress(elapsedMs: 9999), [])
    XCTAssertEqual(core.status, .playing)
    XCTAssertTrue(core.awaitingAnswer)
    XCTAssertEqual(core.segmentIndex, 0)
    XCTAssertEqual(core.snapshot.cardId, "card_fixturesoftmaxsum")
    XCTAssertTrue(harness.events("graded").isEmpty)
  }

  func testNoAnswerFor60SecondsPausesAndPlayAsksAgain() throws {
    let harness = try atQuizPause()
    let core = harness.core
    harness.clock.advance(59)
    XCTAssertEqual(core.tick(), [])
    harness.clock.advance(1)
    XCTAssertEqual(core.tick(), [.pause])
    XCTAssertEqual(core.status, .paused)
    XCTAssertTrue(core.awaitingAnswer)
    harness.clock.advance(600)
    XCTAssertEqual(core.tick(), [], "already paused")
    XCTAssertEqual(core.handle(.play), [.startSegment(chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertFalse(core.awaitingAnswer)
  }

  func testAnAnswerAfterTheTimeoutStillGradesAndPlays() throws {
    let harness = try atQuizPause()
    harness.clock.advance(61)
    harness.core.tick()
    XCTAssertEqual(harness.core.handle(.missedIt), [.startSegment(chapterIndex: 1, segmentIndex: 1, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.core.status, .playing)
    XCTAssertEqual(harness.events("graded").map(\.payload), [.graded(cardId: "card_fixturesoftmaxsum", result: .missedIt)])
  }

  func testNextTrackIsGotItDuringTheQuizPause() throws {
    let harness = try atQuizPause()
    XCTAssertEqual(harness.core.handle(.nextTrack), [.startSegment(chapterIndex: 1, segmentIndex: 1, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.events("graded").map(\.payload), [.graded(cardId: "card_fixturesoftmaxsum", result: .gotIt)])
    XCTAssertEqual(harness.core.currentSegment?.kind, .quizBack)
    XCTAssertFalse(harness.core.awaitingAnswer)
  }

  func testPreviousTrackIsMissedItDuringTheQuizPause() throws {
    let harness = try atQuizPause()
    harness.clock.advance(10)
    XCTAssertEqual(harness.core.handle(.previousTrack), [.startSegment(chapterIndex: 1, segmentIndex: 1, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.events("graded").map(\.payload), [.graded(cardId: "card_fixturesoftmaxsum", result: .missedIt)])
  }

  func testNextAndPreviousStayChapterMovesWhileTheFrontIsStillReading() throws {
    let harness = try loaded()
    harness.core.handle(.nextTrack)
    harness.core.segmentProgress(elapsedMs: 500)
    // Not the quiz pause yet: previous (under 3 s) goes back a chapter, no grade.
    XCTAssertEqual(harness.core.handle(.previousTrack), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertTrue(harness.events("graded").isEmpty)
  }

  func testOnScreenAnswerWhileTheFrontIsReadingGrades() throws {
    let harness = try loaded()
    harness.core.handle(.nextTrack)
    XCTAssertEqual(harness.core.handle(.gotIt), [.startSegment(chapterIndex: 1, segmentIndex: 1, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.events("graded").count, 1)
  }

  func testAnswersOutsideAQuizAreIgnored() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.handle(.gotIt), [])
    XCTAssertEqual(harness.core.handle(.missedIt), [])
    // On the back the card is already graded.
    harness.core.handle(.nextTrack)
    harness.core.playCurrentSegmentToEnd()
    harness.core.handle(.gotIt)
    XCTAssertEqual(harness.core.handle(.gotIt), [])
    XCTAssertEqual(harness.events("graded").count, 1)
  }

  func testRepeatSentenceDuringTheQuizPauseRereadsTheQuestion() throws {
    let harness = try atQuizPause()
    XCTAssertEqual(harness.core.handle(.repeatSentence), [.startSegment(chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertFalse(harness.core.awaitingAnswer)
    harness.core.playCurrentSegmentToEnd()
    XCTAssertTrue(harness.core.awaitingAnswer)
  }

  // MARK: Chapter moves

  func testNextTrackMovesToTheNextChapterAndEndsAfterTheLast() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.handle(.nextTrack), [.startSegment(chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    harness.core.handle(.repeatSentence) // still reading the front: a normal repeat
    XCTAssertEqual(harness.core.handle(.nextTrack), [.stop])
    XCTAssertEqual(harness.core.status, .finished)
    XCTAssertTrue(harness.events("conceptCompleted").isEmpty, "skipping a chapter does not complete it")
  }

  func testNextTrackWhilePausedMovesWithoutPlaying() throws {
    let harness = try loaded()
    harness.core.handle(.pause)
    XCTAssertEqual(harness.core.handle(.nextTrack), [])
    XCTAssertEqual(harness.core.chapterIndex, 1)
    XCTAssertEqual(harness.core.handle(.play), [.startSegment(chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
  }

  func testPreviousTrackRestartsTheChapterAfterThreeSeconds() throws {
    let harness = try loaded()
    harness.core.handle(.nextTrack)
    harness.core.segmentProgress(elapsedMs: 3001)
    XCTAssertEqual(harness.core.handle(.previousTrack), [.startSegment(chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.core.chapterIndex, 1)
  }

  func testPreviousTrackGoesBackAtOrUnderThreeSeconds() throws {
    let harness = try loaded()
    harness.core.handle(.nextTrack)
    harness.core.segmentProgress(elapsedMs: 3000)
    XCTAssertEqual(harness.core.handle(.previousTrack), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.core.chapterIndex, 0)
  }

  func testThreeSecondsCountsTheWholeChapterNotJustTheSegment() throws {
    let harness = try loaded()
    harness.core.playCurrentSegmentToEnd() // into segment 1 of chapter 0
    harness.core.segmentProgress(elapsedMs: 100)
    XCTAssertEqual(harness.core.chapterElapsedMs, 6539 + 100)
    XCTAssertEqual(harness.core.handle(.previousTrack), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.core.chapterElapsedMs, 0)
  }

  func testPreviousTrackOnTheFirstChapterRestartsIt() throws {
    let harness = try loaded()
    harness.core.segmentProgress(elapsedMs: 1000)
    XCTAssertEqual(harness.core.handle(.previousTrack), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
  }

  // MARK: Sentences

  func testRepeatSentenceSeeksToTheCurrentSentenceOffset() throws {
    let harness = try loaded()
    harness.core.segmentProgress(elapsedMs: 3500)
    XCTAssertEqual(harness.core.sentenceIndex, 1)
    XCTAssertEqual(harness.core.handle(.repeatSentence), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 1, offsetMs: 2900)])
    harness.core.segmentProgress(elapsedMs: 1200)
    XCTAssertEqual(harness.core.sentenceIndex, 0)
    XCTAssertEqual(harness.core.handle(.repeatSentence), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
  }

  func testRepeatSentenceWhilePausedPlaysTheSentence() throws {
    let harness = try loaded()
    harness.core.playCurrentSegmentToEnd()
    harness.core.segmentProgress(elapsedMs: 2500)
    harness.core.handle(.pause)
    XCTAssertEqual(harness.core.handle(.repeatSentence), [.startSegment(chapterIndex: 0, segmentIndex: 1, sentenceIndex: 1, offsetMs: 1900)])
    XCTAssertEqual(harness.core.status, .playing)
  }

  func testSystemVoiceFallbackSegment() throws {
    let harness = try loaded()
    let core = harness.core
    core.playCurrentSegmentToEnd()
    XCTAssertEqual(core.playCurrentSegmentToEnd(), [.startSegment(chapterIndex: 0, segmentIndex: 2, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertTrue(core.snapshot.usesSystemVoice)
    XCTAssertEqual(core.snapshot.segmentTitle, "Softmax — Common mistake")
    // Offsets come from the synthesizer's utterance boundaries.
    core.speechSentenceStarted(index: 0, elapsedMs: 0)
    core.speechSentenceStarted(index: 1, elapsedMs: 3200)
    XCTAssertEqual(core.sentenceIndex, 1)
    XCTAssertEqual(core.offsetMs(ofSentence: 1), 3200)
    XCTAssertEqual(core.handle(.repeatSentence), [.startSegment(chapterIndex: 0, segmentIndex: 2, sentenceIndex: 1, offsetMs: 3200)])
    XCTAssertEqual(core.speechSentenceStarted(index: 5, elapsedMs: 1), [], "out-of-range sentence is ignored")
    core.segmentProgress(elapsedMs: 5000)
    XCTAssertEqual(core.sentenceIndex, 1, "a system-voice clock tick does not move the sentence")
    // Its end finishes the concept chapter like any other segment.
    XCTAssertEqual(core.segmentDidFinish(), [.startSegment(chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
    XCTAssertEqual(harness.events("conceptCompleted").map(\.payload), [.conceptCompleted(conceptSlug: "softmax")])
  }

  func testSystemVoiceChapterDurationIsEstimated() throws {
    let program = try ListeningFixtures.sampleProgram()
    let mistake = program.chapters[0].segments[2]
    XCTAssertEqual(mistake.durationMs, 0)
    XCTAssertGreaterThan(mistake.estimatedDurationMs, 1000)
    XCTAssertEqual(program.chapters[0].estimatedDurationMs, 6539 + 4318 + mistake.estimatedDurationMs)
  }

  // MARK: Events

  func testDidntGetItAndAddToQueueRecordTheConcept() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.handle(.didntGetIt), [])
    XCTAssertEqual(harness.core.handle(.addToQueue), [])
    XCTAssertEqual(harness.events("didntGetIt").map(\.payload), [.didntGetIt(conceptSlug: "softmax")])
    XCTAssertEqual(harness.events("addedToQueue").map(\.payload), [.addedToQueue(conceptSlug: "softmax")])
    XCTAssertEqual(harness.core.status, .playing, "they do not change playback")
  }

  func testReviewChaptersDoNotRecordConceptCompleted() throws {
    let harness = try loaded()
    harness.core.handle(.nextTrack)
    harness.core.playCurrentSegmentToEnd()
    harness.core.handle(.gotIt)
    harness.core.playCurrentSegmentToEnd()
    XCTAssertEqual(harness.core.status, .finished)
    XCTAssertTrue(harness.events("conceptCompleted").isEmpty)
  }

  func testPositionEventsAreThrottledAndFlushedByTickAndPause() throws {
    let harness = try loaded()
    let core = harness.core
    XCTAssertEqual(harness.events("position").count, 1)
    harness.clock.advance(1)
    core.segmentProgress(elapsedMs: 3000) // sentence 1: within the throttle window
    XCTAssertEqual(harness.events("position").count, 1)
    if case let .position(position) = harness.events("position").last?.payload {
      XCTAssertEqual(position.sentenceIndex, 0)
    } else {
      XCTFail("expected a position event")
    }
    harness.clock.advance(4)
    core.tick()
    XCTAssertEqual(harness.events("position").last?.payload, .position(ListeningPosition(programId: "program_fixture", chapterIndex: 0, segmentIndex: 0, sentenceIndex: 1)))
    // The log keeps only the newest undrained position.
    XCTAssertEqual(harness.events("position").count, 1)
    harness.clock.advance(1)
    core.playCurrentSegmentToEnd()
    core.handle(.pause)
    XCTAssertEqual(harness.events("position").last?.payload, .position(ListeningPosition(programId: "program_fixture", chapterIndex: 0, segmentIndex: 1, sentenceIndex: 0)))
  }

  func testEventIdsAreUnique() throws {
    let harness = CoreHarness(sequentialIds: false)
    harness.core.load(try ListeningFixtures.sampleProgram())
    for _ in 0 ..< 200 {
      harness.core.handle(.didntGetIt)
      harness.core.handle(.addToQueue)
    }
    harness.core.handle(.nextTrack)
    harness.core.playCurrentSegmentToEnd()
    harness.core.handle(.gotIt)
    let ids = harness.log.events.map(\.id)
    XCTAssertEqual(ids.count, 402)
    XCTAssertEqual(Set(ids).count, ids.count)
    XCTAssertTrue(ids.allSatisfy { $0.hasPrefix("lev_") })
  }

  // MARK: Interruptions and route changes

  func testInterruptionPausesAndResumesWhenTheSystemSaysSo() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.interruptionBegan(), [.pause])
    XCTAssertEqual(harness.core.interruptionEnded(shouldResume: true), [.resume])
    XCTAssertEqual(harness.core.status, .playing)

    harness.core.interruptionBegan()
    XCTAssertEqual(harness.core.interruptionEnded(shouldResume: false), [])
    XCTAssertEqual(harness.core.status, .paused)
  }

  func testInterruptionDoesNotResumeWhatTheUserPaused() throws {
    let harness = try loaded()
    harness.core.handle(.pause)
    XCTAssertEqual(harness.core.interruptionBegan(), [])
    XCTAssertEqual(harness.core.interruptionEnded(shouldResume: true), [])
    XCTAssertEqual(harness.core.status, .paused)
  }

  func testLosingTheOutputDevicePausesWithoutAutoResume() throws {
    let harness = try loaded()
    harness.core.interruptionBegan()
    XCTAssertEqual(harness.core.outputDeviceLost(), [])
    XCTAssertEqual(harness.core.interruptionEnded(shouldResume: true), [])
    XCTAssertEqual(harness.core.status, .paused)

    let playing = try loaded()
    XCTAssertEqual(playing.core.outputDeviceLost(), [.pause])
  }

  /// A recording took the audio session (APP-5): paused, never resumed by itself; play resumes
  /// the segment where it stopped.
  func testLosingTheAudioSessionToARecordingPausesWithoutAutoResume() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.audioSessionUnavailable(), [.pause])
    XCTAssertEqual(harness.core.interruptionEnded(shouldResume: true), [])
    XCTAssertEqual(harness.core.status, .paused)
    XCTAssertEqual(harness.core.handle(.play), [.resume])
    // Already paused: nothing to do.
    harness.core.handle(.pause)
    XCTAssertEqual(harness.core.audioSessionUnavailable(), [])
  }

  /// A start refused while a recording holds the session: the segment never began, so the
  /// next play starts it (it does not resume audio that never played).
  func testARefusedStartStartsTheSegmentOnTheNextPlay() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.audioSessionUnavailable(segmentStarted: false), [.pause])
    XCTAssertEqual(harness.core.handle(.play), [.startSegment(chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0, offsetMs: 0)])
  }

  // MARK: Speed and unload

  func testSpeedIsClamped() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.setRate(1.5), [.setRate(1.5)])
    XCTAssertEqual(harness.core.setRate(10), [.setRate(3)])
    XCTAssertEqual(harness.core.setRate(0.1), [.setRate(0.5)])
    XCTAssertEqual(harness.core.setRate(.nan), [])
    XCTAssertEqual(harness.core.snapshot.rate, 0.5)
  }

  func testUnloadStopsAndIgnoresLaterCommands() throws {
    let harness = try loaded()
    XCTAssertEqual(harness.core.unload(), [.stop])
    XCTAssertEqual(harness.core.status, .idle)
    XCTAssertEqual(harness.core.handle(.play), [])
    XCTAssertNil(harness.core.snapshot.programId)
  }
}
