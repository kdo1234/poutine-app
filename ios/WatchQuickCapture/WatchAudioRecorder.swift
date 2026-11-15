import AVFoundation
import Foundation
import PoutineWatchCore

/// Records the Watch microphone into the capture outbox as 16 kHz mono 16-bit
/// linear PCM in CAF (a killed recording stays readable — `CAFRecovery`), and
/// stops itself after 10 s of silence or at 2 min (`WatchRecordingAutoStop`).
@MainActor
final class WatchAudioRecorder {
  enum RecorderError: Error, LocalizedError {
    case microphoneDenied
    case couldNotStart

    var errorDescription: String? {
      switch self {
      case .microphoneDenied: WatchCaptureWords.microphoneDenied
      case .couldNotStart: "Couldn't start recording. Type instead."
      }
    }
  }

  static let settings: [String: Any] = [
    AVFormatIDKey: kAudioFormatLinearPCM,
    AVSampleRateKey: 16_000,
    AVNumberOfChannelsKey: 1,
    AVLinearPCMBitDepthKey: 16,
    AVLinearPCMIsFloatKey: false,
    AVLinearPCMIsBigEndianKey: false,
  ]
  static let meteringInterval: TimeInterval = 0.1

  private var recorder: AVAudioRecorder?
  private var meterTimer: Timer?
  private var autoStop = WatchRecordingAutoStop()

  /// Called on the main actor with the elapsed time and level (dBFS) every metering tick.
  var onLevel: ((TimeInterval, Float) -> Void)?
  /// Called when the auto-stop policy ends the recording.
  var onAutoStop: ((WatchRecordingStopReason) -> Void)?

  var isRecording: Bool { recorder?.isRecording ?? false }
  var currentTime: TimeInterval { recorder?.currentTime ?? 0 }

  /// The Watch app's permission owner (Z13, concern `permission-owner`): the Watch can't link
  /// PoutineMobileCore's PermissionRequests, and the microphone is the one permission it asks for.
  static func requestPermission() async -> Bool {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return true
    case .denied: return false
    default: return await AVAudioApplication.requestRecordPermission()
    }
  }

  func start(writingTo url: URL) throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .default)
    try session.setActive(true)
    let recorder = try AVAudioRecorder(url: url, settings: Self.settings)
    recorder.isMeteringEnabled = true
    guard recorder.record() else { throw RecorderError.couldNotStart }
    self.recorder = recorder
    autoStop = WatchRecordingAutoStop()
    meterTimer = Timer.scheduledTimer(withTimeInterval: Self.meteringInterval, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
  }

  /// Stops and finalizes the file; returns the recorded duration.
  @discardableResult
  func stop() -> TimeInterval {
    meterTimer?.invalidate()
    meterTimer = nil
    let duration = recorder?.currentTime ?? 0
    recorder?.stop()
    recorder = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) // best-effort: the recorder has already stopped; deactivation only notifies other audio
    return duration
  }

  /// Stops and deletes the file (the user cancelled).
  func cancel() {
    meterTimer?.invalidate()
    meterTimer = nil
    recorder?.stop()
    recorder?.deleteRecording()
    recorder = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) // best-effort: the recorder has already stopped; deactivation only notifies other audio
  }

  private func tick() {
    guard let recorder, recorder.isRecording else { return }
    recorder.updateMeters()
    let level = recorder.averagePower(forChannel: 0)
    let elapsed = recorder.currentTime
    onLevel?(elapsed, level)
    if case .stop(let reason) = autoStop.observe(elapsed: elapsed, levelDecibels: level) {
      onAutoStop?(reason)
    }
  }
}
