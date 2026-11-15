import Foundation

/// Whether a streaming recognition error can be retried by starting a new
/// recognition request, or means the session cannot continue.
public enum StreamingSpeechErrorDisposition: Equatable, Sendable {
  /// The recognizer heard nothing in its window. Normal during pauses; restart
  /// promptly and never count it as a failure.
  case noSpeech
  case recoverable
  case fatal
}

/// Classifies an `SFSpeechRecognitionTask` error. Transient conditions (no
/// speech in the last window, local service hiccups, a request we cancelled
/// ourselves) are recoverable. Permission, disabled-dictation and missing
/// on-device asset errors are fatal: restarting would only loop forever.
public func classifyStreamingSpeechError(domain: String, code: Int, message: String) -> StreamingSpeechErrorDisposition {
  if (domain == "kAFAssistantErrorDomain" && code == 1110) || message.localizedCaseInsensitiveContains("no speech") {
    return .noSpeech
  }
  switch (domain, code) {
  case ("kAFAssistantErrorDomain", 1700), // Siri and Dictation are disabled
       ("kLSRErrorDomain", 201), // Siri and Dictation are disabled
       ("kLSRErrorDomain", 102): // on-device assets not installed
    return .fatal
  case ("kAFAssistantErrorDomain", 1101), // local recognition service error
       ("kAFAssistantErrorDomain", 1107),
       ("kAFAssistantErrorDomain", 216), // request cancelled
       ("kAFAssistantErrorDomain", 203), // retry
       ("kLSRErrorDomain", 301): // request cancelled
    return .recoverable
  default:
    break
  }
  let fatalMarkers = ["not authorized", "denied", "disabled", "not available", "unavailable", "not installed", "assets"]
  if fatalMarkers.contains(where: { message.localizedCaseInsensitiveContains($0) }) {
    return .fatal
  }
  return .recoverable
}

public enum StreamingRestartDecision: Equatable, Sendable {
  case restart(after: TimeInterval)
  case stop
}

/// Exponential backoff for restarting the streaming recognizer after errors.
/// Recognized speech resets it; too many consecutive failures stop the
/// session instead of restarting forever.
public struct StreamingRestartBackoff: Equatable, Sendable {
  public let baseDelay: TimeInterval
  public let maxDelay: TimeInterval
  public let maxConsecutiveFailures: Int
  public private(set) var consecutiveFailures = 0

  public init(baseDelay: TimeInterval = 0.2, maxDelay: TimeInterval = 5, maxConsecutiveFailures: Int = 8) {
    self.baseDelay = baseDelay
    self.maxDelay = maxDelay
    self.maxConsecutiveFailures = maxConsecutiveFailures
  }

  public mutating func recordRecognizedSpeech() {
    consecutiveFailures = 0
  }

  public mutating func decisionAfterError(_ disposition: StreamingSpeechErrorDisposition) -> StreamingRestartDecision {
    switch disposition {
    case .fatal:
      return .stop
    case .noSpeech:
      return .restart(after: baseDelay)
    case .recoverable:
      break
    }
    consecutiveFailures += 1
    guard consecutiveFailures <= maxConsecutiveFailures else { return .stop }
    let delay = baseDelay * pow(2, Double(consecutiveFailures - 1))
    return .restart(after: min(maxDelay, delay))
  }
}
