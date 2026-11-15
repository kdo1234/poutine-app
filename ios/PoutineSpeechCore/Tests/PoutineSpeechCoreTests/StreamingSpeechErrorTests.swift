import Testing
@testable import PoutineSpeechCore

@Test(arguments: [
  ("kAFAssistantErrorDomain", 1101, "Local speech recognition service error"),
  ("kAFAssistantErrorDomain", 1107, "Local speech recognition service error"),
  ("kAFAssistantErrorDomain", 216, "Recognition request was canceled"),
  ("kLSRErrorDomain", 301, "Recognition request was canceled"),
  ("SomeNewDomain", 42, "Temporary failure, please retry"),
])
func transientStreamingErrorsAreRecoverable(domain: String, code: Int, message: String) {
  #expect(classifyStreamingSpeechError(domain: domain, code: code, message: message) == .recoverable)
}

@Test(arguments: [
  ("kAFAssistantErrorDomain", 1700, "Siri and Dictation are disabled"),
  ("kLSRErrorDomain", 201, "Siri and Dictation are disabled"),
  ("kLSRErrorDomain", 102, "Assets are not installed"),
  ("SomeNewDomain", 7, "Speech recognition is not authorized"),
  ("SomeNewDomain", 8, "Microphone access denied"),
  ("SomeNewDomain", 9, "On-device speech recognition is not available for locale en-US"),
])
func permanentStreamingErrorsAreFatal(domain: String, code: Int, message: String) {
  #expect(classifyStreamingSpeechError(domain: domain, code: code, message: message) == .fatal)
}

@Test func recoverableErrorsRestartWithExponentialBackoff() {
  var backoff = StreamingRestartBackoff(baseDelay: 0.2, maxDelay: 1.0, maxConsecutiveFailures: 10)
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 0.2))
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 0.4))
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 0.8))
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 1.0))
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 1.0))
}

@Test func recognizedSpeechResetsTheBackoff() {
  var backoff = StreamingRestartBackoff(baseDelay: 0.2, maxDelay: 5, maxConsecutiveFailures: 3)
  _ = backoff.decisionAfterError(.recoverable)
  _ = backoff.decisionAfterError(.recoverable)
  backoff.recordRecognizedSpeech()
  #expect(backoff.consecutiveFailures == 0)
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 0.2))
}

@Test func repeatedRecoverableFailuresEventuallyStopInsteadOfLoopingForever() {
  var backoff = StreamingRestartBackoff(baseDelay: 0.2, maxDelay: 5, maxConsecutiveFailures: 3)
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 0.2))
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 0.4))
  #expect(backoff.decisionAfterError(.recoverable) == .restart(after: 0.8))
  #expect(backoff.decisionAfterError(.recoverable) == .stop)
}

@Test func fatalErrorsStopImmediately() {
  var backoff = StreamingRestartBackoff()
  #expect(backoff.decisionAfterError(.fatal) == .stop)
}

@Test func silenceIsNotAFailure() {
  #expect(classifyStreamingSpeechError(domain: "kAFAssistantErrorDomain", code: 1110, message: "No speech detected") == .noSpeech)
  #expect(classifyStreamingSpeechError(domain: "SomeNewDomain", code: 1, message: "No speech detected") == .noSpeech)
}

@Test func longSilenceKeepsRestartingWithoutStoppingTheSession() {
  var backoff = StreamingRestartBackoff(baseDelay: 0.2, maxDelay: 5, maxConsecutiveFailures: 2)
  for _ in 0..<20 {
    #expect(backoff.decisionAfterError(.noSpeech) == .restart(after: 0.2))
  }
  #expect(backoff.consecutiveFailures == 0)
}
