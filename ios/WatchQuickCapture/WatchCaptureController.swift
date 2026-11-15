import Foundation
import PoutineListeningCore
import PoutineWatchCore
import SwiftUI
import WatchConnectivity
import WatchKit

// isolation: a connectivity dictionary is delivered once and read on the main actor.
private struct WatchConnectivityPayload: @unchecked Sendable {
  let values: [String: Any]
}

/// The Watch app's one capture pipeline: record / type → Watch outbox →
/// WatchConnectivity → iPhone (which transcribes, writes the task, deletes the
/// audio) → receipts back (saved → sent → in Poutine).
@MainActor
final class WatchCaptureController: ObservableObject {
  static let shared = WatchCaptureController()

  /// The one recording state: idle, waiting on the microphone permission and recorder, or recording a capture.
  enum CaptureState: Equatable {
    case idle
    case starting
    case recording(captureId: String)
  }

  @Published private(set) var captureState: CaptureState = .idle
  var isRecording: Bool {
    if case .recording = captureState { return true }
    return false
  }
  @Published private(set) var elapsed: TimeInterval = 0
  @Published private(set) var level: Float = AudioLevel.floorDecibels
  @Published private(set) var items: [WatchCaptureItem] = []
  @Published var message: String?
  @Published var showsTextEntry = false

  let outbox: WatchCaptureOutbox
  /// Learn listening rides this controller's WCSession (the one per process).
  let listening: WatchListeningController
  private let transport: WCSessionCaptureTransport
  private let coordinator: WatchCaptureTransferCoordinator
  private let recorder = WatchAudioRecorder()
  private var levelSum: Double = 0
  private var levelCount = 0
  private static let log = PoutineNativeLogger(category: "watch-capture")

  private init() {
    outbox = WatchCaptureOutbox(root: WatchCaptureOutbox.defaultRoot())
    transport = WCSessionCaptureTransport()
    let deviceId = WKInterfaceDevice.current().identifierForVendor?.uuidString ?? "watch"
    coordinator = WatchCaptureTransferCoordinator(outbox: outbox, transport: transport, sourceDeviceId: deviceId)
    listening = WatchListeningController(transport: transport)

    // A kill mid-recording: keep the audio up to the kill and queue it.
    outbox.recoverInterruptedRecordings()
    outbox.prune()

    transport.onCanSendChanged = { [weak self] in
      Task { @MainActor in
        self?.flush()
        // Activation finished: the iPhone's newest listening state is readable now.
        self?.listening.reloadApplicationContext()
      }
    }
    coordinator.onChange = { [weak self] in
      Task { @MainActor in self?.refresh() }
    }
    transport.onTransferFinished = { [weak self] captureId, error in
      Task { @MainActor in
        self?.coordinator.transferFinished(captureId: captureId, error: error)
        self?.refresh()
      }
    }
    transport.onUserInfo = { [weak self] userInfo in
      let payload = WatchConnectivityPayload(values: userInfo)
      Task { @MainActor in
        // Live listening states arrive as messages; everything else is a capture receipt.
        if self?.listening.receive(payload.values) == true { return }
        if self?.coordinator.receive(payload.values) == true { self?.refresh() }
      }
    }
    transport.onApplicationContext = { [weak self] context in
      let payload = WatchConnectivityPayload(values: context)
      Task { @MainActor in self?.listening.receive(payload.values) }
    }
    recorder.onLevel = { [weak self] elapsed, level in
      guard let self else { return }
      self.elapsed = elapsed
      self.level = level
      levelSum += Double(level)
      levelCount += 1
    }
    recorder.onAutoStop = { [weak self] reason in
      self?.stopRecording(reason: reason)
    }
    transport.activate()
    refresh()
  }

  // MARK: Recording

  func toggleRecording() {
    if isRecording {
      stopRecording(reason: .user)
    } else {
      startRecording()
    }
  }

  func startRecording() {
    guard captureState == .idle else { return }
    listening.disarmAutoOpen()
    captureState = .starting
    message = nil
    let requestedAt = ContinuousClock.now
    Task {
      guard await WatchAudioRecorder.requestPermission() else {
        captureState = .idle
        message = WatchAudioRecorder.RecorderError.microphoneDenied.localizedDescription
        showsTextEntry = true
        return
      }
      let captureId = UUID().uuidString
      do {
        let started = try outbox.beginRecording(captureId: captureId, createdAt: Date())
        try recorder.start(writingTo: started.audioURL)
        captureState = .recording(captureId: captureId)
        elapsed = 0
        levelSum = 0
        levelCount = 0
        WKInterfaceDevice.current().play(.start)
        let latency = ContinuousClock.now - requestedAt
        let latencyMs = latency.components.attoseconds / 1_000_000_000_000_000 + latency.components.seconds * 1000
        Self.log.info("native.watch.capture.recording_started", .safe(["latencyMs": .int(Int(latencyMs))]))
      } catch {
        outbox.discardRecording(captureId: captureId)
        captureState = .idle
        message = Self.userMessage(for: error)
        showsTextEntry = true
      }
      refresh()
    }
  }

  func stopRecording(reason: WatchRecordingStopReason) {
    guard case .recording(let captureId) = captureState else { return }
    let stoppedAt = ContinuousClock.now
    let duration = recorder.stop()
    captureState = .idle
    do {
      _ = try outbox.finishRecording(captureId: captureId, durationSeconds: duration, stopReason: reason)
      let saveTime = ContinuousClock.now - stoppedAt
      let meanLevel = levelCount > 0 ? levelSum / Double(levelCount) : Double(AudioLevel.floorDecibels)
      let saveMs = saveTime.components.attoseconds / 1_000_000_000_000_000 + saveTime.components.seconds * 1000
      Self.log.info("native.watch.capture.recording_stopped", .safe([
        "stopReason": .string(reason.rawValue),
        "durationSeconds": .double(duration),
        "saveMs": .int(Int(saveMs)),
        "meanLevelDbfs": .double(meanLevel),
      ]))
      WKInterfaceDevice.current().play(.stop)
      message = reason == .user ? nil : Self.autoStopMessage(reason)
    } catch {
      message = Self.userMessage(for: error)
    }
    flush()
  }

  func cancelRecording() {
    guard case .recording(let captureId) = captureState else { return }
    recorder.cancel()
    outbox.discardRecording(captureId: captureId)
    captureState = .idle
    refresh()
  }

  // MARK: Text

  func saveText(_ text: String) {
    do {
      _ = try outbox.saveText(text, captureId: UUID().uuidString, createdAt: Date())
      message = nil
      WKInterfaceDevice.current().play(.success)
    } catch {
      message = Self.userMessage(for: error)
    }
    flush()
  }

  // MARK: Transfer

  func retry(_ item: WatchCaptureItem) {
    outbox.retry(captureId: item.captureId)
    flush()
  }

  func flush() {
    coordinator.flush()
    refresh()
  }

  func refresh() {
    items = outbox.items().filter { $0.status != .recording }
  }

  /// Background WatchConnectivity delivery (receipts from the iPhone).
  func drainWatchConnectivity() async {
    transport.activate()
    for _ in 0 ..< 50 where WCSession.default.hasContentPending {
      try? await Task.sleep(for: .milliseconds(100)) // best-effort: a short wait for pending WatchConnectivity content; cancellation ends it
    }
    refresh()
  }

  // MARK: Deep links / intents

  func handle(_ url: URL) {
    if let action = ListeningWatchDeepLink.action(for: url) {
      listening.open(resume: action == .resume)
      return
    }
    switch WatchCaptureDeepLink.action(for: url) {
    case .record:
      listening.close()
      startRecording()
    case .type:
      listening.close()
      showsTextEntry = true
    case nil: break
    }
  }

  #if DEBUG
  /// Simulator automation (simctl can't open URLs on watchOS):
  /// `-PoutineWatchOpenURL poutine-watch://capture/record`, `-PoutineWatchSaveText "…"`,
  /// `-PoutineWatchListeningFixture playing|quiz` (WatchListeningController).
  func handleDebugLaunchArguments(_ arguments: [String] = ProcessInfo.processInfo.arguments) {
    // First, so a capture link below still wins over the walk it seeds.
    listening.handleDebugLaunchArguments(arguments)
    if let index = arguments.firstIndex(of: "-PoutineWatchOpenURL"), index + 1 < arguments.count,
       let url = URL(string: arguments[index + 1]) {
      handle(url)
    }
    if let index = arguments.firstIndex(of: "-PoutineWatchSaveText"), index + 1 < arguments.count {
      saveText(arguments[index + 1])
    }
  }
  #endif

  private static func autoStopMessage(_ reason: WatchRecordingStopReason) -> String {
    switch reason {
    case .silence: "Stopped after 10 s of silence"
    case .maxDuration: "Stopped at 2 min"
    case .user, .interrupted: ""
    }
  }

  static func userMessage(for error: Error) -> String {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain, nsError.code == NSFileWriteOutOfSpaceError {
      return "Apple Watch is full. Free some space, or type instead."
    }
    return error.localizedDescription
  }
}
