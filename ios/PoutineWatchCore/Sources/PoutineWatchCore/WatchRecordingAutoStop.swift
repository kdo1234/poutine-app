import Foundation

/// Rule: press to start, press again to stop; a
/// recording also stops by itself after 10 s of silence or at 2 min. The
/// recorder feeds its metered level (dBFS) every ~100 ms.
public struct WatchRecordingAutoStop: Equatable, Sendable {
  public static let defaultSilenceTimeout: TimeInterval = 10
  public static let defaultMaxDuration: TimeInterval = 120
  /// Levels at or below this count as silence. Speech on the Watch mic meters
  /// well above it; a quiet room sits below.
  public static let defaultSilenceThresholdDecibels: Float = -42

  public enum Decision: Equatable, Sendable {
    case keepRecording
    case stop(WatchRecordingStopReason)
  }

  public var silenceTimeout: TimeInterval
  public var maxDuration: TimeInterval
  public var silenceThresholdDecibels: Float
  public private(set) var lastSoundAt: TimeInterval = 0

  public init(
    silenceTimeout: TimeInterval = Self.defaultSilenceTimeout,
    maxDuration: TimeInterval = Self.defaultMaxDuration,
    silenceThresholdDecibels: Float = Self.defaultSilenceThresholdDecibels
  ) {
    self.silenceTimeout = silenceTimeout
    self.maxDuration = maxDuration
    self.silenceThresholdDecibels = silenceThresholdDecibels
  }

  public mutating func observe(elapsed: TimeInterval, levelDecibels: Float) -> Decision {
    if levelDecibels > silenceThresholdDecibels {
      lastSoundAt = elapsed
    }
    if elapsed >= maxDuration - 0.000_1 {
      return .stop(.maxDuration)
    }
    if elapsed - lastSoundAt >= silenceTimeout - 0.000_1 {
      return .stop(.silence)
    }
    return .keepRecording
  }
}

public enum AudioLevel {
  /// What silence (all zeros) meters as — AVAudioRecorder's floor.
  public static let floorDecibels: Float = -160

  /// RMS level of normalized samples in dBFS.
  public static func rmsDecibels(_ samples: ArraySlice<Float>) -> Float {
    guard !samples.isEmpty else { return floorDecibels }
    let meanSquare = samples.reduce(Float(0)) { $0 + $1 * $1 } / Float(samples.count)
    guard meanSquare > 0 else { return floorDecibels }
    return max(floorDecibels, 10 * log10(meanSquare))
  }
}
