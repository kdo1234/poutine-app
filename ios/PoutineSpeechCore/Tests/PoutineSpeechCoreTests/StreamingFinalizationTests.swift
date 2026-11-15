import Testing
@testable import PoutineSpeechCore

private let policy = StreamingFinalizationPolicy(silenceInterval: 2, maxSegmentDuration: 45, finalResultTimeout: 1)

@Test func segmentWithoutSpeechIsNeverForcedToFinalize() {
  let segment = StreamingSegmentState(startedAt: 0)
  #expect(!segment.shouldFinalize(at: 60, policy: policy))
}

@Test func emptyPartialsDoNotCountAsSpeech() {
  var segment = StreamingSegmentState(startedAt: 0)
  segment.recordPartial("   ", at: 1)
  #expect(!segment.shouldFinalize(at: 10, policy: policy))
}

@Test func pauseAfterSpeechFinalizesTheSegment() {
  var segment = StreamingSegmentState(startedAt: 0)
  segment.recordPartial("hello", at: 1)
  segment.recordPartial("hello there", at: 2)
  #expect(!segment.shouldFinalize(at: 3.9, policy: policy))
  #expect(segment.shouldFinalize(at: 4, policy: policy))
  #expect(segment.latestPartialText == "hello there")
}

@Test func continuousSpeechIsFinalizedPeriodically() {
  var segment = StreamingSegmentState(startedAt: 100)
  var now: Double = 100
  while now < 144 {
    now += 1
    segment.recordPartial("words \(now)", at: now)
    #expect(!segment.shouldFinalize(at: now, policy: policy))
  }
  segment.recordPartial("still talking", at: 145)
  #expect(segment.shouldFinalize(at: 145, policy: policy))
}

@Test func unfinalizedPartialIsTheFallbackWhenNoFinalArrives() {
  var segment = StreamingSegmentState(startedAt: 0)
  #expect(segment.fallbackFinalText == nil)
  segment.recordPartial("the last words", at: 1)
  #expect(segment.fallbackFinalText == "the last words")
  segment.recordFinal()
  #expect(segment.fallbackFinalText == nil)
}

@Test func rotatedSegmentDeliversItsFinalAndNoFallback() {
  var finalizing = StreamingFinalizingSegments()
  var segment = StreamingSegmentState(startedAt: 0)
  segment.recordPartial("first half", at: 1)
  finalizing.begin(generation: 3, segment: segment)
  finalizing.recordPartial(generation: 3, text: "first half of it", at: 2)
  #expect(finalizing.isFinalizing(generation: 3))
  #expect(finalizing.finish(generation: 3, finalText: "First half of it.") == nil)
  #expect(!finalizing.isFinalizing(generation: 3))
}

@Test func rotatedSegmentFallsBackToItsLastPartialWhenNoFinalArrives() {
  var finalizing = StreamingFinalizingSegments()
  var segment = StreamingSegmentState(startedAt: 0)
  segment.recordPartial("words that were heard", at: 1)
  finalizing.begin(generation: 4, segment: segment)
  #expect(finalizing.finish(generation: 4, finalText: nil) == "words that were heard")
  #expect(finalizing.finish(generation: 4, finalText: nil) == nil)
}

@Test func emptyFinalStillFallsBackToThePartial() {
  var finalizing = StreamingFinalizingSegments()
  var segment = StreamingSegmentState(startedAt: 0)
  segment.recordPartial("kept", at: 1)
  finalizing.begin(generation: 5, segment: segment)
  #expect(finalizing.finish(generation: 5, finalText: "  ") == "kept")
}
