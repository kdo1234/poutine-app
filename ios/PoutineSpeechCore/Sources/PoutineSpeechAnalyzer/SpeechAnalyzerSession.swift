import AVFoundation
import Foundation
import os
import PoutineSpeechCore
import Speech

// SpeechAnalyzer + SpeechTranscriber (iOS 26 / macOS 26) — the default
// speech engine on both the iOS plugin and the Mac speech helper. On-device
// only, punctuated finals, volatile results as live ghost text. Audio never
// touches disk: buffers are converted in memory and handed to the analyzer.

public enum SpeechAnalyzerAssetState: String, Equatable, Sendable {
  /// Locale assets are installed; transcription starts immediately.
  case installed
  /// Supported, but the OS still has to download the locale model.
  case needsDownload
  case downloading
  /// The device or locale can't run SpeechTranscriber.
  case unsupported
}

extension SpeechAnalyzerAssetState {
  public var readiness: SpeechAnalyzerAssetReadiness {
    switch self {
    case .installed: .installed
    case .needsDownload: .needsDownload
    case .downloading: .downloading
    case .unsupported: .unsupported
    }
  }
}

public enum SpeechAnalyzerSessionError: Error, Equatable, LocalizedError {
  case unsupportedLocale(String)
  case unavailable
  case notStarted

  public var errorDescription: String? {
    switch self {
    case .unsupportedLocale(let identifier):
      "On-device speech recognition does not support \(identifier) yet."
    case .unavailable:
      "On-device speech recognition (SpeechAnalyzer) is not available on this device."
    case .notStarted:
      "The speech session has not started."
    }
  }
}

@available(iOS 26, macOS 26, *)
public enum SpeechAnalyzerSupport {
  public static var isAvailable: Bool {
    SpeechTranscriber.isAvailable
  }

  /// The SpeechTranscriber locale matching `locale`, or nil when unsupported.
  public static func supportedLocale(for locale: Locale) async -> Locale? {
    guard SpeechTranscriber.isAvailable else { return nil }
    return await SpeechTranscriber.supportedLocale(equivalentTo: locale)
  }

  public static func assetState(for locale: Locale) async -> SpeechAnalyzerAssetState {
    guard let resolved = await supportedLocale(for: locale) else { return .unsupported }
    let transcriber = SpeechTranscriber(locale: resolved, preset: .progressiveTranscription)
    switch await AssetInventory.status(forModules: [transcriber]) {
    case .installed: return .installed
    case .downloading: return .downloading
    case .supported: return .needsDownload
    case .unsupported: return .unsupported
    @unknown default: return .unsupported
    }
  }

  /// Supported BCP-47 locales (for the On-device models screen).
  public static func supportedLanguages() async -> [String] {
    guard SpeechTranscriber.isAvailable else { return [] }
    return await SpeechTranscriber.supportedLocales.map { $0.identifier(.bcp47) }.sorted()
  }

  /// Download the locale model through the OS (callers must have the user's
  /// consent first — it's an OS-managed download).
  public static func installAssets(for locale: Locale, onProgress: (@Sendable (Double?) -> Void)? = nil) async throws {
    guard let resolved = await supportedLocale(for: locale) else {
      throw SpeechAnalyzerSessionError.unsupportedLocale(locale.identifier)
    }
    let transcriber = SpeechTranscriber(locale: resolved, preset: .progressiveTranscription)
    guard let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) else { return }
    let progress = request.progress
    let observation = progress.observe(\.fractionCompleted, options: [.initial, .new]) { value, _ in
      onProgress?(value.totalUnitCount > 0 ? value.fractionCompleted : nil)
    }
    defer { observation.invalidate() }
    try await request.downloadAndInstall()
    onProgress?(1)
  }

  /// Batch transcription of an audio file already on disk (the recorded
  /// dictation path). Returns the committed, punctuated text.
  /// Missing locale assets fail once with `speechSystemDownloadMessage`.
  public static func transcribeFile(
    at url: URL,
    locale: Locale,
    surface: SpeechSystemDownloadSurface = .mac,
    recordingKept: Bool = true
  ) async throws -> String {
    let readiness = await assetState(for: locale).readiness
    if let reason = speechAnalyzerAssetsRejection(readiness, surface: surface, recordingKept: recordingKept) {
      throw SpeechAnalyzerLiveStartError.assetsNotReady(reason)
    }
    guard readiness != .unsupported else {
      throw SpeechAnalyzerSessionError.unsupportedLocale(locale.identifier)
    }
    guard let resolved = await supportedLocale(for: locale) else {
      throw SpeechAnalyzerSessionError.unsupportedLocale(locale.identifier)
    }
    let transcriber = SpeechTranscriber(locale: resolved, preset: .transcription)
    let file = try AVAudioFile(forReading: url)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let collector = Task { () throws -> SpeechTranscriptAccumulator in
      var accumulator = SpeechTranscriptAccumulator()
      for try await result in transcriber.results {
        let text = String(result.text.characters)
        _ = accumulator.apply(result.isFinal ? .final(text) : .volatile(text))
      }
      return accumulator
    }
    do {
      if let last = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: last)
      } else {
        await analyzer.cancelAndFinishNow()
      }
    } catch {
      collector.cancel()
      throw error
    }
    var accumulator = try await collector.value
    _ = accumulator.flush()
    return accumulator.committedText
  }
}

/// One live transcription: the caller appends PCM buffers (microphone tap on
/// iOS, renderer PCM on the Mac helper) from any thread; updates arrive on an
/// arbitrary task in order (volatile replaces the ghost text, final commits).
@available(iOS 26, macOS 26, *)
public final class SpeechAnalyzerLiveSession: Sendable {
  public typealias UpdateHandler = @Sendable (SpeechTranscriptUpdate) -> Void
  public typealias ErrorHandler = @Sendable (Error) -> Void

  /// Analyzer, converter and transcript. Those types are not Sendable; every use holds `state`.
  private struct State {
    var analyzer: SpeechAnalyzer?
    var inputContinuation: AsyncStream<AnalyzerInput>.Continuation?
    var resultsTask: Task<Void, Never>?
    var analyzerFormat: AVAudioFormat?
    var converter: AVAudioConverter?
    var accumulator = SpeechTranscriptAccumulator()
    var finished = false
  }

  private let locale: Locale
  private let reportVolatile: Bool
  private let onUpdate: UpdateHandler
  private let onError: ErrorHandler
  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  private func locked<T>(_ body: (inout State) throws -> T) rethrows -> T {
    try state.withLockUnchecked { try body(&$0) }
  }

  public init(locale: Locale, reportVolatile: Bool = true, onUpdate: @escaping UpdateHandler, onError: @escaping ErrorHandler) {
    self.locale = locale
    self.reportVolatile = reportVolatile
    self.onUpdate = onUpdate
    self.onError = onError
  }

  /// Everything committed so far (finals, plus the flushed ghost after finish).
  public var committedText: String {
    locked { $0.accumulator.committedText }
  }

  /// Prepare the analyzer for buffers in `inputFormat` (the natural format of
  /// the source; converted internally to the analyzer's preferred format).
  public func start(inputFormat: AVAudioFormat) async throws {
    guard SpeechTranscriber.isAvailable else { throw SpeechAnalyzerSessionError.unavailable }
    guard let resolved = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
      throw SpeechAnalyzerSessionError.unsupportedLocale(locale.identifier)
    }
    let transcriber = SpeechTranscriber(locale: resolved, preset: reportVolatile ? .progressiveTranscription : .transcription)
    let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: inputFormat) ?? inputFormat
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    try await analyzer.prepareToAnalyze(in: format)
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .unbounded)
    locked { state in
      state.analyzer = analyzer
      state.analyzerFormat = format
      state.converter = format == inputFormat ? nil : AVAudioConverter(from: inputFormat, to: format)
      state.inputContinuation = continuation
    }
    let task = Task { [weak self] in
      do {
        for try await result in transcriber.results {
          self?.handle(text: String(result.text.characters), isFinal: result.isFinal)
        }
      } catch is CancellationError {
        return
      } catch {
        self?.onError(error)
      }
    }
    locked { $0.resultsTask = task }
    try await analyzer.start(inputSequence: stream)
  }

  /// Thread-safe; drops buffers after `finish()`/`cancel()`.
  public func append(_ buffer: AVAudioPCMBuffer) {
    locked { state in
      guard !state.finished, let continuation = state.inputContinuation, let format = state.analyzerFormat else { return }
      if buffer.format == format {
        continuation.yield(AnalyzerInput(buffer: buffer))
        return
      }
      // The input format can change mid-session (AirPods connected, route
      // change): rebuild the converter for the new source format.
      if state.converter?.inputFormat != buffer.format {
        state.converter = AVAudioConverter(from: buffer.format, to: format)
      }
      guard let converter = state.converter, let converted = Self.convert(buffer, with: converter, to: format) else { return }
      continuation.yield(AnalyzerInput(buffer: converted))
    }
  }

  /// Stop input, let the analyzer finalize everything it heard, then commit
  /// any trailing ghost text. Returns once every final has been delivered.
  public func finish() async {
    let (analyzer, continuation, task) = locked { state -> (SpeechAnalyzer?, AsyncStream<AnalyzerInput>.Continuation?, Task<Void, Never>?) in
      state.finished = true
      let pair = (state.analyzer, state.inputContinuation, state.resultsTask)
      state.inputContinuation = nil
      return pair
    }
    continuation?.finish()
    do {
      try await analyzer?.finalizeAndFinishThroughEndOfInput()
    } catch {
      onError(error)
      await analyzer?.cancelAndFinishNow()
    }
    await task?.value
    let updates = locked { $0.accumulator.flush() }
    updates.forEach(onUpdate)
  }

  /// Abort without finalizing (discard).
  public func cancel() async {
    let (analyzer, continuation, task) = locked { state -> (SpeechAnalyzer?, AsyncStream<AnalyzerInput>.Continuation?, Task<Void, Never>?) in
      state.finished = true
      let pair = (state.analyzer, state.inputContinuation, state.resultsTask)
      state.inputContinuation = nil
      return pair
    }
    continuation?.finish()
    task?.cancel()
    await analyzer?.cancelAndFinishNow()
  }

  private func handle(text: String, isFinal: Bool) {
    let updates = locked { $0.accumulator.apply(isFinal ? .final(text) : .volatile(text)) }
    for update in updates {
      if case .volatile = update, !reportVolatile { continue }
      onUpdate(update)
    }
  }

  private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 1
    guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
    var consumed = false
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, inputStatus in
      if consumed {
        inputStatus.pointee = .noDataNow
        return nil
      }
      consumed = true
      inputStatus.pointee = .haveData
      return buffer
    }
    guard status != .error, error == nil, output.frameLength > 0 else { return nil }
    return output
  }
}

/// 16 kHz mono Int16 little-endian PCM — the wire format the Mac helper
/// receives from the renderer.
public enum SpeechPCMFormat {
  public static let sampleRate: Double = 16_000

  public static var format: AVAudioFormat? {
    AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true)
  }

  public static func buffer(fromInt16LE data: Data) -> AVAudioPCMBuffer? {
    guard let format, data.count >= 2 else { return nil }
    let frames = AVAudioFrameCount(data.count / 2)
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames), let channel = buffer.int16ChannelData?[0] else { return nil }
    buffer.frameLength = frames
    data.withUnsafeBytes { raw in
      let samples = raw.bindMemory(to: Int16.self)
      for index in 0..<Int(frames) {
        channel[index] = Int16(littleEndian: samples[index])
      }
    }
    return buffer
  }
}
