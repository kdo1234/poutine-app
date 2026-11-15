import AVFoundation
import Foundation
import os
import PoutineCapture
import PoutineMobileCore
import PoutineSpeechCore

/// Records a quick capture straight into the outbox (16 kHz mono 16-bit WAV,
/// synced about once a second), meters it, and auto-stops after 10 s of
/// silence or at 2 min. Interruptions (calls, Siri) pause and resume per E2's
/// BackgroundRecordingPolicy; the `audio` background mode keeps it running
/// when the phone locks.
final class QuickCaptureRecorder: Sendable {
  static let sampleRate: Double = 16_000

  enum Event {
    case level(Double, elapsed: TimeInterval)
    case paused(String)
    case resumed
    /// Stopped by itself (silence, the 2-minute cap, a lost interruption); the message says why.
    case autoStop(String)
    case failed(Error)
  }

  let captureId: String
  private let spool: CaptureAudioSpool
  /// The engine stays in its own lock. The tap calls back into `handle`, which takes `state`
  /// and must not take this lock: `removeTap` waits for that callback.
  private let engine = OSAllocatedUnfairLock(uncheckedState: AVAudioEngine())
  private let policy = BackgroundRecordingPolicy()
  private struct State {
    var monitor: CaptureAutoStopMonitor
    var converter: AVAudioConverter?
    var observers: [NSObjectProtocol]
    var paused: Bool
    var resumeGate: RecordingResumeGate
  }
  private let state: OSAllocatedUnfairLock<State>
  private let onEvent: OSAllocatedUnfairLock<(Event) -> Void>

  init(captureId: String, spool: CaptureAudioSpool, recordingPolicy: CaptureRecordingPolicy = .standard, onEvent: @escaping @Sendable (Event) -> Void) {
    self.captureId = captureId
    self.spool = spool
    self.state = OSAllocatedUnfairLock(uncheckedState: State(
      monitor: CaptureAutoStopMonitor(policy: recordingPolicy),
      converter: nil,
      observers: [],
      paused: false,
      resumeGate: RecordingResumeGate()
    ))
    self.onEvent = OSAllocatedUnfairLock(uncheckedState: onEvent)
  }

  private func withEngine<T>(_ body: (AVAudioEngine) throws -> T) rethrows -> T {
    try engine.withLockUnchecked { try body($0) }
  }

  private func emit(_ event: Event) {
    onEvent.withLockUnchecked { $0 }(event)
  }

  var elapsed: TimeInterval {
    state.withLockUnchecked { $0.monitor.elapsed }
  }

  var level: Double {
    state.withLockUnchecked { $0.monitor.lastLevel }
  }

  var isPaused: Bool {
    state.withLockUnchecked { $0.paused }
  }

  func start() throws {
    // Category was set under the claim lock. Activating here does not change it.
    try AVAudioSession.sharedInstance().setActive(true)
    try installTapAndStart()
    observeSession()
  }

  /// Stops capturing and closes the spool (the caller marks the outbox item finished).
  func stop() {
    let (teardown, observers) = state.withLockUnchecked { s -> (Bool, [NSObjectProtocol]) in
      let teardown = s.resumeGate.stop()
      guard teardown else { return (false, []) }
      let observers = s.observers
      s.observers = []
      return (true, observers)
    }
    guard teardown else { return }
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    withEngine { engine in
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
    }
    try? spool.close() // best-effort: closing a finished handle never fails the caller
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) // best-effort: releasing the audio session never fails the caller
  }

  private func installTapAndStart() throws {
    let inputFormat = withEngine { $0.inputNode.outputFormat(forBus: 0) }
    guard let outputFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Self.sampleRate, channels: 1, interleaved: true),
          let converter = AVAudioConverter(from: inputFormat, to: outputFormat) else {
      throw CaptureOutboxError.writeFailed("audio")
    }
    state.withLockUnchecked { $0.converter = converter }
    try withEngine { engine in
      engine.inputNode.installTap(onBus: 0, bufferSize: 4_096, format: inputFormat) { [weak self] buffer, _ in
        self?.handle(buffer, outputFormat: outputFormat)
      }
      engine.prepare()
      try engine.start()
    }
  }

  private func handle(_ buffer: AVAudioPCMBuffer, outputFormat: AVAudioFormat) {
    let (converter, paused) = state.withLockUnchecked { ($0.converter, $0.paused) }
    guard let converter, !paused else { return }
    let ratio = outputFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 32)
    guard let output = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return }
    let supplied = OSAllocatedUnfairLock(uncheckedState: false)
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
      let already = supplied.withLockUnchecked { value -> Bool in
        if value { return true }
        value = true
        return false
      }
      if already {
        status.pointee = .noDataNow
        return nil
      }
      status.pointee = .haveData
      return buffer
    }
    guard error == nil, let channel = output.int16ChannelData else { return }
    let samples = Array(UnsafeBufferPointer(start: channel[0], count: Int(output.frameLength)))
    do {
      try spool.append(samples: samples)
    } catch {
      emit(.failed(error))
      return
    }
    let (stop, level, elapsed) = state.withLockUnchecked { s -> (CaptureAutoStop?, Double, TimeInterval) in
      let stop = s.monitor.observe(samples: samples, sampleRate: Self.sampleRate)
      return (stop, s.monitor.lastLevel, s.monitor.elapsed)
    }
    emit(.level(level, elapsed: elapsed))
    if let stop { emit(.autoStop(stop.message)) }
  }

  private func observeSession() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    let observers = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .began {
          self?.apply(.interruptionBegan)
        } else {
          let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
          self?.apply(.interruptionEnded(shouldResume: options.contains(.shouldResume)))
        }
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
        self?.apply(.mediaServicesReset)
      },
    ]
    state.withLockUnchecked { $0.observers = observers }
  }

  private func apply(_ event: SpeechRecordingEvent) {
    switch policy.action(for: event, isPaused: isPaused) {
    case .none:
      break
    case .pause(let reason):
      state.withLockUnchecked { $0.paused = true }
      emit(.paused(reason.message))
    case .resume:
      let startEngine = state.withLockUnchecked { s -> Bool in
        guard s.resumeGate.beginResume() else { return false }
        s.paused = false
        return true
      }
      guard startEngine else { return }
      _ = SurfacedMobileFailure.optional("plugin.quick_capture_recorder.call_155", { try AVAudioSession.sharedInstance().setActive(true) })
      _ = SurfacedMobileFailure.optional("plugin.quick_capture_recorder.call_156", { try self.withEngine { try $0.start() } })
      let overrun = state.withLockUnchecked { $0.resumeGate.resumeWasOverrun() }
      if overrun {
        withEngine { engine in
          engine.inputNode.removeTap(onBus: 0)
          engine.stop()
        }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) // best-effort: releasing the audio session never fails the caller
        return
      }
      emit(.resumed)
    case .restartEngine:
      withEngine { engine in
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
      }
      do { try installTapAndStart() } catch { emit(.failed(error)) }
    case .stop(let reason):
      emit(.autoStop("Recording stopped: \(reason.message)"))
    }
  }
}
