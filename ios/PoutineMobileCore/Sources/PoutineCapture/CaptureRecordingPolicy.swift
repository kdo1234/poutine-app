import Foundation

/// Rule: press to start, press again to stop; a
/// recording also stops by itself after `silenceTimeout` of silence or at
/// `maxDuration`.
public struct CaptureRecordingPolicy: Equatable, Sendable {
  public static let standard = CaptureRecordingPolicy()

  public var silenceTimeout: TimeInterval
  public var maxDuration: TimeInterval
  /// RMS level (0…1 of full scale) below which a buffer counts as silence (≈ -40 dBFS).
  public var silenceLevel: Double

  public init(silenceTimeout: TimeInterval = 10, maxDuration: TimeInterval = 120, silenceLevel: Double = 0.01) {
    self.silenceTimeout = silenceTimeout
    self.maxDuration = maxDuration
    self.silenceLevel = silenceLevel
  }
}

public enum CaptureAutoStop: String, Equatable, Sendable {
  case silence
  case maxDuration

  public var message: String {
    switch self {
    case .silence: "Stopped after 10 seconds of silence."
    case .maxDuration: "Stopped at the 2-minute limit."
    }
  }
}

/// Watches the recorded audio buffer by buffer and says when to auto-stop.
/// Also exposes the latest level for the live meter.
public struct CaptureAutoStopMonitor: Equatable, Sendable {
  public let policy: CaptureRecordingPolicy
  public private(set) var elapsed: TimeInterval = 0
  public private(set) var silentFor: TimeInterval = 0
  /// Latest buffer's RMS level, 0…1.
  public private(set) var lastLevel: Double = 0

  public init(policy: CaptureRecordingPolicy = .standard) {
    self.policy = policy
  }

  public mutating func observe(samples: [Int16], sampleRate: Double) -> CaptureAutoStop? {
    guard !samples.isEmpty, sampleRate > 0 else { return nil }
    var sum = 0.0
    for sample in samples {
      let value = Double(sample) / Double(Int16.max)
      sum += value * value
    }
    return observe(level: (sum / Double(samples.count)).squareRoot(), duration: Double(samples.count) / sampleRate)
  }

  public mutating func observe(level: Double, duration: TimeInterval) -> CaptureAutoStop? {
    lastLevel = level
    elapsed += duration
    silentFor = level < policy.silenceLevel ? silentFor + duration : 0
    if elapsed >= policy.maxDuration - 0.000_1 { return .maxDuration }
    if silentFor >= policy.silenceTimeout - 0.000_1 { return .silence }
    return nil
  }
}
