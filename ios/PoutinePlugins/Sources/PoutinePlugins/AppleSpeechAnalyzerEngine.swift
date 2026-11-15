import Foundation
import os
import PoutineMobileCore
import PoutineSpeechAnalyzer
import PoutineSpeechCore

/// `apple-speechanalyzer`: the E1 `SpeechEngine` backed by SpeechAnalyzer +
/// SpeechTranscriber. Locale assets are OS-managed, so `prepare` refuses to
/// download without consent. Microphone capture stays in PoutineSpeechPlugin
/// (it owns the AVAudioSession and background/interruption handling); this
/// engine streams from a `.pcm` source.
final class AppleSpeechAnalyzerEngine: SpeechEngine, Sendable {
  let id = "apple-speechanalyzer"
  let label = "Apple Speech (on-device)"
  let isLocal = true

  private let live = OSAllocatedUnfairLock<SpeechAnalyzerLiveSession?>(uncheckedState: nil)

  func availability(locale: Locale) async -> EngineAvailability {
    let available = SpeechAnalyzerSupport.isAvailable
    let languages = available ? await SpeechAnalyzerSupport.supportedLanguages() : []
    let assetState = available ? await SpeechAnalyzerSupport.assetState(for: locale) : .unsupported
    return Self.availability(analyzerAvailable: available, assetState: assetState, languages: languages)
  }

  /// `reason` carries only a `SpeechAvailabilityReasonCode` raw value; the renderer owns the words.
  static func availability(analyzerAvailable: Bool, assetState: SpeechAnalyzerAssetState, languages: [String]) -> EngineAvailability {
    let code = speechAvailabilityReasonCode(analyzerAvailable: analyzerAvailable, readiness: assetState.readiness)
    let state: EngineAvailabilityState
    switch (analyzerAvailable, assetState) {
    case (false, _), (_, .unsupported): state = .unsupported
    case (_, .installed): state = .ready
    case (_, .needsDownload): state = .needsDownload
    case (_, .downloading): state = .downloading
    }
    return EngineAvailability(state: state, languages: languages, managedBySystem: true, reason: code?.rawValue)
  }

  func prepare(locale: Locale, options: EnginePrepareOptions) async throws {
    let state = await SpeechAnalyzerSupport.assetState(for: locale)
    switch state {
    case .installed:
      return
    case .unsupported:
      throw OnDeviceEngineError.unsupported(SpeechAnalyzerSessionError.unsupportedLocale(locale.identifier).errorDescription ?? "Unsupported locale.")
    case .needsDownload, .downloading:
      guard options.consentToSystemDownload else { throw OnDeviceEngineError.systemDownloadNeedsConsent }
      let onProgress = options.onProgress
      try await SpeechAnalyzerSupport.installAssets(for: locale) { fraction in
        onProgress?(EnginePrepareProgress(phase: .download, fraction: fraction))
      }
    }
  }

  func startStream(options: SpeechStreamOptions) async throws -> AsyncThrowingStream<SpeechStreamEvent, Error> {
    guard case .pcm(let frames) = options.source else {
      throw OnDeviceEngineError.unsupported("PoutineSpeechPlugin owns microphone capture on iOS; stream PCM to this engine.")
    }
    guard let format = SpeechPCMFormat.format else {
      throw OnDeviceEngineError.unavailable("16 kHz PCM is not supported.")
    }
    let (stream, continuation) = AsyncThrowingStream<SpeechStreamEvent, Error>.makeStream()
    let partials = options.partials
    let session = SpeechAnalyzerLiveSession(
      locale: options.locale,
      reportVolatile: partials,
      onUpdate: { update in
        switch update {
        case .volatile(let text): continuation.yield(.volatile(text))
        case .final(let text): continuation.yield(.final(SpeechSegment(text: text)))
        }
      },
      onError: { error in
        continuation.yield(.error(message: error.localizedDescription, fatal: true, code: .unknown))
      }
    )
    try await session.start(inputFormat: format)
    live.withLockUnchecked { $0 = session }
    Task {
      for await frame in frames {
        if let buffer = SpeechPCMFormat.buffer(fromInt16LE: frame.samples) {
          session.append(buffer)
        }
      }
      await session.finish()
      continuation.yield(.end)
      continuation.finish()
    }
    return stream
  }

  func stop() async {
    let current = live.withLockUnchecked { live -> SpeechAnalyzerLiveSession? in
      let current = live
      live = nil
      return current
    }
    await current?.finish()
  }

  func unload() async {
    let current = live.withLockUnchecked { live -> SpeechAnalyzerLiveSession? in
      let current = live
      live = nil
      return current
    }
    await current?.cancel()
  }

  /// SpeechAnalyzer runs in a system process; the app pays no model memory.
  func estimateMemory() -> EngineMemoryEstimate? {
    nil
  }
}
