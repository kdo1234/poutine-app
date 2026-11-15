import Testing
@testable import PoutineSpeechCore

// MARK: Engine selection — SpeechAnalyzer by default, SFSpeech only where
// SpeechAnalyzer reports unavailable.

@Test func speechAnalyzerIsTheDefault() {
  let input = SpeechEngineSelectionInput(analyzerAvailable: true, analyzerLocaleSupported: true, sfSpeechAvailable: true, sfSpeechSupportsOnDevice: true, requireOnDevice: true)
  #expect(selectSpeechEngine(input) == .speechAnalyzer)
}

@Test func sfSpeechOnlyWhenSpeechAnalyzerIsUnavailable() {
  let noAnalyzer = SpeechEngineSelectionInput(analyzerAvailable: false, analyzerLocaleSupported: false, sfSpeechAvailable: true, sfSpeechSupportsOnDevice: true, requireOnDevice: false)
  #expect(selectSpeechEngine(noAnalyzer) == .sfSpeech)
  let unsupportedLocale = SpeechEngineSelectionInput(analyzerAvailable: true, analyzerLocaleSupported: false, sfSpeechAvailable: true, sfSpeechSupportsOnDevice: true, requireOnDevice: true)
  #expect(selectSpeechEngine(unsupportedLocale) == .sfSpeech)
}

@Test func onDeviceOnlyRejectsAServerOnlyFallback() {
  let input = SpeechEngineSelectionInput(analyzerAvailable: false, analyzerLocaleSupported: false, sfSpeechAvailable: true, sfSpeechSupportsOnDevice: false, requireOnDevice: true)
  guard case .unavailable(let reason) = selectSpeechEngine(input) else {
    Issue.record("expected unavailable")
    return
  }
  #expect(reason.contains("On-device"))
}

@Test func nothingAvailableNamesTheLocale() {
  let input = SpeechEngineSelectionInput(analyzerAvailable: false, analyzerLocaleSupported: false, sfSpeechAvailable: false, sfSpeechSupportsOnDevice: false, requireOnDevice: false, localeIdentifier: "fr-CA")
  #expect(selectSpeechEngine(input) == .unavailable("Speech recognition is not available for fr-CA on this device."))
}

// MARK: Transcript accumulation — volatile results become ghost text,
// finals are committed (punctuated by SpeechTranscriber).

@Test func volatileResultsReplaceTheGhostText() {
  var accumulator = SpeechTranscriptAccumulator()
  #expect(accumulator.apply(.volatile("Hello")) == [.volatile("Hello")])
  #expect(accumulator.apply(.volatile("Hello there")) == [.volatile("Hello there")])
  #expect(accumulator.ghostText == "Hello there")
  #expect(accumulator.committedText.isEmpty)
}

@Test func unchangedVolatileIsNotReEmitted() {
  var accumulator = SpeechTranscriptAccumulator()
  _ = accumulator.apply(.volatile("Hello"))
  #expect(accumulator.apply(.volatile(" Hello ")).isEmpty)
}

@Test func finalCommitsTrimmedTextAndClearsGhost() {
  var accumulator = SpeechTranscriptAccumulator()
  _ = accumulator.apply(.volatile("Hello there"))
  #expect(accumulator.apply(.final(" Hello there.")) == [.final("Hello there.")])
  #expect(accumulator.ghostText.isEmpty)
  _ = accumulator.apply(.final(" Riley will review the vendor notes."))
  #expect(accumulator.committedText == "Hello there. Riley will review the vendor notes.")
}

@Test func emptyFinalOnlyClearsTheGhost() {
  var accumulator = SpeechTranscriptAccumulator()
  _ = accumulator.apply(.volatile("uh"))
  #expect(accumulator.apply(.final("  ")) == [.volatile("")])
  #expect(accumulator.committedText.isEmpty)
}

@Test func flushCommitsTheLastGhostWhenNoFinalArrived() {
  var accumulator = SpeechTranscriptAccumulator()
  _ = accumulator.apply(.final("First."))
  _ = accumulator.apply(.volatile("second part"))
  #expect(accumulator.flush() == [.final("second part")])
  #expect(accumulator.committedText == "First. second part")
  #expect(accumulator.flush().isEmpty)
}

@Test func everyAvailabilityReasonCodeIsReachableAndNothingElseIs() {
  #expect(speechAvailabilityReasonCode(analyzerAvailable: false, readiness: .installed) == .engineUnavailable)
  #expect(speechAvailabilityReasonCode(analyzerAvailable: true, readiness: .unsupported) == .localeUnsupported)
  #expect(speechAvailabilityReasonCode(analyzerAvailable: true, readiness: .needsDownload) == .assetsNeeded)
  #expect(speechAvailabilityReasonCode(analyzerAvailable: true, readiness: .downloading) == .assetsDownloading)
  #expect(speechAvailabilityReasonCode(analyzerAvailable: true, readiness: .installed) == nil)
  let readiness: [SpeechAnalyzerAssetReadiness] = [.installed, .needsDownload, .downloading, .unsupported]
  let reached = Set(readiness.compactMap { speechAvailabilityReasonCode(analyzerAvailable: true, readiness: $0) } + [.engineUnavailable])
  #expect(reached == Set(SpeechAvailabilityReasonCode.allCases))
}
