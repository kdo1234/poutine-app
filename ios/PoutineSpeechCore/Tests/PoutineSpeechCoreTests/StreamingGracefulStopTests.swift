import Testing
@testable import PoutineSpeechCore

@Test func gracefulStopWaitsAtMostOneSecondForTheFinalResult() {
  #expect(StreamingFinalizationPolicy().finalResultTimeout <= 1)
}

@Test func stopWithNothingToFinalizeCompletesImmediately() {
  var finalizing = StreamingFinalizingSegments()
  finalizing.requestStop()
  #expect(finalizing.stopCanComplete)
}

@Test func stopWaitsForTheLastSegmentsFinalBeforeCompleting() {
  var finalizing = StreamingFinalizingSegments()
  var segment = StreamingSegmentState(startedAt: 0)
  segment.recordPartial("the last words", at: 1)
  finalizing.begin(generation: 7, segment: segment)
  finalizing.requestStop()
  #expect(!finalizing.stopCanComplete)

  #expect(finalizing.finish(generation: 7, finalText: "The last words.") == nil)
  #expect(finalizing.stopCanComplete)
}

@Test func stopTimeoutDeliversTheLastPartialThenCompletes() {
  var finalizing = StreamingFinalizingSegments()
  var segment = StreamingSegmentState(startedAt: 0)
  segment.recordPartial("never finalized", at: 1)
  finalizing.begin(generation: 8, segment: segment)
  finalizing.requestStop()

  #expect(finalizing.finish(generation: 8, finalText: nil) == "never finalized")
  #expect(finalizing.stopCanComplete)
}

@Test func completingTheStopClearsTheRequest() {
  var finalizing = StreamingFinalizingSegments()
  finalizing.requestStop()
  finalizing.removeAll()
  #expect(!finalizing.stopRequested)
}
