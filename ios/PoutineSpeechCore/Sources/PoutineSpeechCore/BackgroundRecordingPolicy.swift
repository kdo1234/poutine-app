import Foundation

/// Why a recording ended on its own (not by an explicit Stop). The message is
/// shown to the user as "Recording stopped: …".
public enum SpeechStopReason: String, Equatable, Sendable {
  case interruptionNotResumed
  case lowStorage

  public var message: String {
    switch self {
    case .interruptionNotResumed:
      return "another app took over the microphone and did not give it back."
    case .lowStorage:
      return "the device is almost out of storage."
    }
  }
}

/// Why a recording is paused (it resumes by itself).
public enum SpeechPauseReason: String, Equatable, Sendable {
  case interruption

  public var message: String {
    switch self {
    case .interruption:
      return "Paused while another app uses the microphone (call, Siri or alarm)."
    }
  }
}

/// Audio route changes that matter to an active recording, mapped from
/// `AVAudioSession.RouteChangeReason` by the plugin.
public enum SpeechRouteChange: Equatable, Sendable {
  /// Headphones / Bluetooth input removed.
  case oldDeviceUnavailable
  /// Headphones / Bluetooth input plugged in.
  case newDeviceAvailable
  /// The session category changed underneath us.
  case categoryChange
  case other
}

/// Lifecycle and audio-session events seen by an active recording.
public enum SpeechRecordingEvent: Equatable, Sendable {
  case appDidEnterBackground
  case appWillEnterForeground
  case interruptionBegan
  case interruptionEnded(shouldResume: Bool)
  case routeChanged(SpeechRouteChange)
  case mediaServicesReset
  case storageChecked(availableBytes: Int64)
}

public enum SpeechRecordingAction: Equatable, Sendable {
  case none
  case pause(reason: SpeechPauseReason)
  case resume
  /// Tear down and re-install the input tap (the input format changed).
  case restartEngine
  case stop(reason: SpeechStopReason)
}

/// Rule (E2): iOS keeps recording and transcribing in the
/// background (the app declares the `audio` UIBackgroundMode and keeps its
/// `AVAudioSession` active). A recording ends only on explicit Stop, an
/// interruption that ends without resume, or low storage. Interruptions
/// (calls, Siri, alarms) pause and resume; input route changes restart the
/// engine so capture continues on the new input.
public struct BackgroundRecordingPolicy: Equatable, Sendable {
  /// Stop when the temporary volume has less free space than this.
  public let minimumFreeBytes: Int64
  /// How often the plugin should sample free space while recording.
  public let storageCheckInterval: TimeInterval

  public init(minimumFreeBytes: Int64 = 200 * 1_024 * 1_024, storageCheckInterval: TimeInterval = 30) {
    self.minimumFreeBytes = minimumFreeBytes
    self.storageCheckInterval = storageCheckInterval
  }

  public func action(for event: SpeechRecordingEvent, isPaused: Bool) -> SpeechRecordingAction {
    switch event {
    case .appDidEnterBackground, .appWillEnterForeground:
      return .none
    case .interruptionBegan:
      return .pause(reason: .interruption)
    case .interruptionEnded(let shouldResume):
      guard isPaused else { return .none }
      return shouldResume ? .resume : .stop(reason: .interruptionNotResumed)
    case .routeChanged(let change):
      guard !isPaused else { return .none }
      switch change {
      case .oldDeviceUnavailable, .newDeviceAvailable, .categoryChange:
        return .restartEngine
      case .other:
        return .none
      }
    case .mediaServicesReset:
      return .restartEngine
    case .storageChecked(let availableBytes):
      return availableBytes < minimumFreeBytes ? .stop(reason: .lowStorage) : .none
    }
  }
}
