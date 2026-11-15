import Foundation

/// When the streaming recognizer should be forced to finalize its current
/// request. Apple's recognizer only emits a final when it decides to (often
/// never during continuous speech), so without forced finalization all text
/// stays in an in-memory partial that a crash, jetsam kill or backgrounding
/// loses.
public struct StreamingFinalizationPolicy: Equatable, Sendable {
  /// No new partial for this long after speech means the speaker paused.
  public let silenceInterval: TimeInterval
  /// Continuous speech is finalized at least this often.
  public let maxSegmentDuration: TimeInterval
  /// How long a finalizing request (rotation or graceful stop) may take to
  /// deliver its final result before the last partial is used instead.
  public let finalResultTimeout: TimeInterval

  public init(silenceInterval: TimeInterval = 2, maxSegmentDuration: TimeInterval = 45, finalResultTimeout: TimeInterval = 1) {
    self.silenceInterval = silenceInterval
    self.maxSegmentDuration = maxSegmentDuration
    self.finalResultTimeout = finalResultTimeout
  }
}

/// Bookkeeping for one recognition request (segment). Times are monotonic
/// seconds supplied by the caller so the logic is deterministic in tests.
public struct StreamingSegmentState: Equatable, Sendable {
  public let startedAt: TimeInterval
  public private(set) var lastPartialAt: TimeInterval?
  public private(set) var latestPartialText = ""

  public init(startedAt: TimeInterval) {
    self.startedAt = startedAt
  }

  public mutating func recordPartial(_ text: String, at time: TimeInterval) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    latestPartialText = trimmed
    lastPartialAt = time
  }

  public mutating func recordFinal() {
    latestPartialText = ""
    lastPartialAt = nil
  }

  /// Text to deliver as final if the recognizer never finalizes this segment.
  public var fallbackFinalText: String? {
    latestPartialText.isEmpty ? nil : latestPartialText
  }

  public func shouldFinalize(at now: TimeInterval, policy: StreamingFinalizationPolicy) -> Bool {
    guard let lastPartialAt, !latestPartialText.isEmpty else { return false }
    if now - startedAt >= policy.maxSegmentDuration { return true }
    return now - lastPartialAt >= policy.silenceInterval
  }
}

/// Recognition requests that were ended (`endAudio()`) and are waiting for
/// their final result, keyed by recognition generation. A rotation starts the
/// next request first, so audio keeps flowing into it while the previous one
/// finalizes; if no usable final arrives (error or timeout), the last partial
/// is delivered instead so no words are lost.
public struct StreamingFinalizingSegments: Equatable, Sendable {
  public private(set) var segments: [Int: StreamingSegmentState] = [:]
  /// A graceful stop was requested: capture has ended and the session stops
  /// once every finalizing segment delivered its final (or timed out).
  public private(set) var stopRequested = false

  public init() {}

  public mutating func requestStop() {
    stopRequested = true
  }

  public var stopCanComplete: Bool { stopRequested && segments.isEmpty }

  public var isEmpty: Bool { segments.isEmpty }

  public func isFinalizing(generation: Int) -> Bool {
    segments[generation] != nil
  }

  public mutating func begin(generation: Int, segment: StreamingSegmentState) {
    segments[generation] = segment
  }

  public mutating func recordPartial(generation: Int, text: String, at time: TimeInterval) {
    segments[generation]?.recordPartial(text, at: time)
  }

  /// Ends a finalizing segment. `finalText` is the recognizer's final (nil on
  /// error/timeout). Returns fallback text to deliver as final, if any.
  public mutating func finish(generation: Int, finalText: String?) -> String? {
    guard let segment = segments.removeValue(forKey: generation) else { return nil }
    let final = finalText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return final.isEmpty ? segment.fallbackFinalText : nil
  }

  public mutating func removeAll() {
    segments.removeAll()
    stopRequested = false
  }
}
