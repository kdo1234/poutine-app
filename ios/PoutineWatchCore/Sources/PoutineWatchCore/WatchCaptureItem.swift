import Foundation

public enum WatchCaptureMode: String, Codable, Equatable, Sendable {
  /// Recorded on the Watch; the iPhone transcribes the audio.
  case voice
  /// Typed with Scribble or dictated by watchOS into the text field.
  case text
}

/// Where a capture is on its way from the Watch into Poutine. The Watch shows
/// saved → sent → in Poutine (`displayStage`).
public enum WatchCaptureStatus: String, Codable, Equatable, Sendable {
  /// The recorder is writing the audio file (a kill here is recovered).
  case recording
  /// Durably on the Watch, waiting for the iPhone.
  case saved
  /// Queued with WatchConnectivity (transferFile / transferUserInfo).
  case sending
  /// WatchConnectivity delivered it; waiting for the iPhone's receipt.
  case delivered
  /// The iPhone has it in its own capture outbox; the Watch copy of the audio is deleted.
  case sent
  /// The iPhone wrote the task into the vault.
  case inPoutine
  /// The iPhone rejected it (never for a transcription failure — the iPhone retries those).
  case failed
}

public enum WatchCaptureDisplayStage: String, Equatable, Sendable {
  case recording
  case savedOnWatch
  case sentToPhone
  case inPoutine
  case failed

  public var label: String {
    switch self {
    case .recording: "Recording"
    case .savedOnWatch: "Saved on Watch"
    case .sentToPhone: "Sent to iPhone"
    case .inPoutine: "In Poutine"
    case .failed: "Needs attention"
    }
  }

  public var systemImageName: String {
    switch self {
    case .recording: "waveform"
    case .savedOnWatch: "applewatch"
    case .sentToPhone: "iphone"
    case .inPoutine: "checkmark.circle.fill"
    case .failed: "exclamationmark.triangle"
    }
  }
}

public enum WatchRecordingStopReason: String, Codable, Equatable, Sendable {
  case user
  case silence
  case maxDuration
  /// The app was killed or crashed while recording; the audio up to that point was kept.
  case interrupted
}

public struct WatchCaptureItem: Codable, Equatable, Sendable, Identifiable {
  public var captureId: String
  public var createdAt: Date
  public var mode: WatchCaptureMode
  public var text: String?
  public var audioFileName: String?
  public var durationSeconds: Double?
  public var stopReason: WatchRecordingStopReason?
  public var status: WatchCaptureStatus
  public var updatedAt: Date
  public var lastError: String?
  /// Task title reported back by the iPhone once it is in Poutine.
  public var title: String?

  public var id: String { captureId }

  public init(
    captureId: String,
    createdAt: Date,
    mode: WatchCaptureMode,
    text: String? = nil,
    audioFileName: String? = nil,
    durationSeconds: Double? = nil,
    stopReason: WatchRecordingStopReason? = nil,
    status: WatchCaptureStatus,
    updatedAt: Date,
    lastError: String? = nil,
    title: String? = nil
  ) {
    self.captureId = captureId
    self.createdAt = createdAt
    self.mode = mode
    self.text = text
    self.audioFileName = audioFileName
    self.durationSeconds = durationSeconds
    self.stopReason = stopReason
    self.status = status
    self.updatedAt = updatedAt
    self.lastError = lastError
    self.title = title
  }

  public var displayStage: WatchCaptureDisplayStage {
    switch status {
    case .recording: .recording
    case .saved, .sending, .delivered: .savedOnWatch
    case .sent: .sentToPhone
    case .inPoutine: .inPoutine
    case .failed: .failed
    }
  }

  /// Short line for the Watch list: the phone's title, the typed text, or the recording length.
  public var summary: String {
    if let title, !title.isEmpty { return title }
    if let text, !text.isEmpty { return text }
    let seconds = Int((durationSeconds ?? 0).rounded())
    return "Voice capture · \(seconds / 60):\(String(format: "%02d", seconds % 60))"
  }
}
