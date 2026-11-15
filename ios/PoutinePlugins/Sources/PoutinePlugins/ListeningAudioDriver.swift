import AVFoundation
import Foundation
import PoutineListeningCore
import PoutineSyncCore

/// Plays one listening segment at a time for `ListeningPlayerRuntime`:
/// bundled `.m4a` files through AVPlayer (rate with `.timeDomain` pitch, so
/// speed keeps the voice's pitch), and segments without a file — or whose
/// file is missing or fails to load — through AVSpeechSynthesizer, one
/// utterance per sentence so sentence offsets come from utterance
/// boundaries. Reports progress, sentence starts and the segment's end; the
/// state machine (PoutineListeningCore) decides what happens next.
@MainActor
final class ListeningAudioDriver: NSObject {
  enum Mode: Equatable {
    case idle
    case file
    case systemVoice
  }

  /// Elapsed milliseconds within the current segment (about 4× a second while playing).
  var onProgress: ((Int) -> Void)?
  /// System voice: sentence index started at elapsed milliseconds.
  var onSentenceStarted: ((Int, Int) -> Void)?
  var onFinished: (() -> Void)?

  private(set) var mode: Mode = .idle
  private let player = AVPlayer()
  private let synthesizer = AVSpeechSynthesizer()
  private var rate: Float = 1
  /// Bumped on every start/stop so callbacks from a replaced item are ignored.
  private var generation = 0
  private var timeObserver: Any?
  private var itemObservers: [NSObjectProtocol] = []
  private var statusObservation: NSKeyValueObservation?

  private var segment: ListeningSegment?
  private var startSentence = 0
  private var startOffsetMs = 0

  private var utterances: [AVSpeechUtterance] = []
  private var utteranceSentence: [ObjectIdentifier: Int] = [:]
  private var speechBaseMs = 0
  private var speechClockStartedAt: Date?
  private var speechTimer: Timer?

  private static let log = PoutineNativeLogger(category: "listening-audio")
  /// DEBUG UI tests (`--poutine-ui-test-listening-muted`): play silently; the clock still runs.
  private var muted = false

  override init() {
    super.init()
    synthesizer.delegate = self
    player.automaticallyWaitsToMinimizeStalling = false
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--poutine-ui-test-listening-muted") {
        muted = true
        player.isMuted = true
      }
    #endif
    timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] time in
      MainActor.assumeIsolated {
        self?.fileProgress(time)
      }
    }
  }

  // MARK: Control

  func start(segment: ListeningSegment, fileURL: URL?, sentenceIndex: Int, offsetMs: Int) {
    stopCurrent()
    self.segment = segment
    startSentence = sentenceIndex
    startOffsetMs = offsetMs
    if let fileURL, Self.isReachable(fileURL) {
      startFile(fileURL, offsetMs: offsetMs)
    } else {
      if segment.file != nil {
        Self.log.warn("native.listening.audio.file_missing", .safe(["unitId": .string(segment.unitId)]))
      }
      startSystemVoice(segment, sentenceIndex: sentenceIndex, offsetMs: offsetMs)
    }
  }

  func pause() {
    switch mode {
    case .file:
      player.pause()
    case .systemVoice:
      if synthesizer.isSpeaking { synthesizer.pauseSpeaking(at: .immediate) }
      stopSpeechClock()
    case .idle:
      break
    }
  }

  func resume() {
    switch mode {
    case .file:
      player.defaultRate = rate
      player.play()
    case .systemVoice:
      if synthesizer.isPaused { synthesizer.continueSpeaking() }
      startSpeechClock()
    case .idle:
      break
    }
  }

  func stop() {
    stopCurrent()
  }

  func setRate(_ newRate: Double) {
    rate = Float(newRate)
    player.defaultRate = rate
    if mode == .file, player.rate != 0 { player.rate = rate }
    // System voice: applies from the next sentence (an utterance's rate is fixed once queued).
  }

  // MARK: Bundled files

  private static func isReachable(_ url: URL) -> Bool {
    url.isFileURL ? FileManager.default.fileExists(atPath: url.path) : true
  }

  private func startFile(_ url: URL, offsetMs: Int) {
    mode = .file
    let generation = generation
    let item = AVPlayerItem(url: url)
    item.audioTimePitchAlgorithm = .timeDomain
    let center = NotificationCenter.default
    itemObservers.append(center.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, self.generation == generation else { return }
        self.finish()
      }
    })
    itemObservers.append(center.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.fileFailed(generation: generation)
      }
    })
    statusObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
      guard item.status == .failed else { return }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          self?.fileFailed(generation: generation)
        }
      }
    }
    player.replaceCurrentItem(with: item)
    if offsetMs > 0 {
      player.seek(to: CMTime(value: CMTimeValue(offsetMs), timescale: 1000), toleranceBefore: .zero, toleranceAfter: .zero)
    }
    player.defaultRate = rate
    player.play()
  }

  private func fileFailed(generation: Int) {
    guard self.generation == generation, mode == .file, let segment else { return }
    Self.log.warn("native.listening.audio.file_failed", .safe(["unitId": .string(segment.unitId)]))
    let sentence = startSentence
    let offset = startOffsetMs
    stopCurrent()
    self.segment = segment
    startSystemVoice(segment, sentenceIndex: sentence, offsetMs: offset)
  }

  private func fileProgress(_ time: CMTime) {
    guard mode == .file, player.currentItem != nil, time.isNumeric else { return }
    onProgress?(Int((time.seconds * 1000).rounded()))
  }

  // MARK: System voice

  private func startSystemVoice(_ segment: ListeningSegment, sentenceIndex: Int, offsetMs: Int) {
    mode = .systemVoice
    speechBaseMs = offsetMs
    let first = segment.sentences.indices.contains(sentenceIndex) ? sentenceIndex : 0
    let voice = AVSpeechSynthesisVoice(language: "en-US")
    for index in first ..< segment.sentences.count {
      let utterance = AVSpeechUtterance(string: segment.sentences[index])
      utterance.rate = speechRate()
      utterance.voice = voice
      utterance.postUtteranceDelay = 0.25
      if muted { utterance.volume = 0 }
      utterances.append(utterance)
      utteranceSentence[ObjectIdentifier(utterance)] = index
      synthesizer.speak(utterance)
    }
    startSpeechClock()
    if utterances.isEmpty { finish() }
  }

  private func speechRate() -> Float {
    let scaled = AVSpeechUtteranceDefaultSpeechRate * rate
    return min(max(scaled, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
  }

  private var speechElapsedMs: Int {
    guard let started = speechClockStartedAt else { return speechBaseMs }
    return speechBaseMs + Int(Date().timeIntervalSince(started) * 1000)
  }

  private func startSpeechClock() {
    guard mode == .systemVoice, speechClockStartedAt == nil else { return }
    speechClockStartedAt = Date()
    speechTimer?.invalidate()
    speechTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, self.mode == .systemVoice else { return }
        self.onProgress?(self.speechElapsedMs)
      }
    }
  }

  private func stopSpeechClock() {
    speechBaseMs = speechElapsedMs
    speechClockStartedAt = nil
    speechTimer?.invalidate()
    speechTimer = nil
  }

  private func utteranceStarted(_ id: ObjectIdentifier) {
    guard mode == .systemVoice, let sentence = utteranceSentence[id] else { return }
    onSentenceStarted?(sentence, speechElapsedMs)
  }

  private func utteranceFinished(_ id: ObjectIdentifier) {
    guard mode == .systemVoice, let last = utterances.last, ObjectIdentifier(last) == id else { return }
    finish()
  }

  #if DEBUG
    /// What is actually playing, for the DEBUG UI-test probe: the AVPlayer item's file, clock and rate.
    var diagnosticsForUITesting: (file: String?, timeMs: Int, rate: Float) {
      let file = (player.currentItem?.asset as? AVURLAsset)?.url.lastPathComponent
      let time = player.currentTime()
      return (file, time.isNumeric ? Int((time.seconds * 1000).rounded()) : 0, player.rate)
    }
  #endif

  // MARK: Shared

  private func finish() {
    guard mode != .idle else { return }
    if mode == .systemVoice { stopSpeechClock() }
    onFinished?()
  }

  private func stopCurrent() {
    generation += 1
    statusObservation?.invalidate()
    statusObservation = nil
    for observer in itemObservers {
      NotificationCenter.default.removeObserver(observer)
    }
    itemObservers = []
    if player.currentItem != nil {
      player.pause()
      player.replaceCurrentItem(with: nil)
    }
    if synthesizer.isSpeaking || synthesizer.isPaused {
      synthesizer.stopSpeaking(at: .immediate)
    }
    utterances = []
    utteranceSentence = [:]
    speechTimer?.invalidate()
    speechTimer = nil
    speechClockStartedAt = nil
    speechBaseMs = 0
    segment = nil
    mode = .idle
  }
}

extension ListeningAudioDriver: AVSpeechSynthesizerDelegate {
  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
    let id = ObjectIdentifier(utterance)
    Task { @MainActor [weak self] in
      self?.utteranceStarted(id)
    }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    let id = ObjectIdentifier(utterance)
    Task { @MainActor [weak self] in
      self?.utteranceFinished(id)
    }
  }
}
