import AVFoundation
import Foundation
import PoutineSpeechAnalyzer
import PoutineSpeechCore

/// Default helper engine: SpeechAnalyzer + SpeechTranscriber (macOS 26),
/// kept warm by the long-running helper process.
public struct SpeechAnalyzerHelperEngine: SpeechHelperEngine {
  public let id = "apple-speechanalyzer"

  public init() {}

  private static func locale(_ language: String?) -> Locale {
    guard let language, !language.isEmpty, language != "auto" else { return Locale.current }
    return Locale(identifier: language == "en" ? "en-US" : language)
  }

  public func availability(language: String?) async -> SpeechHelperAvailability {
    let locale = Self.locale(language)
    let available = SpeechAnalyzerSupport.isAvailable
    let languages = available ? await SpeechAnalyzerSupport.supportedLanguages() : []
    let state = available ? await SpeechAnalyzerSupport.assetState(for: locale) : .unsupported
    return Self.availability(analyzerAvailable: available, assetState: state, languages: languages)
  }

  /// The wire answer for what the OS reported: a state and, when not ready, only the reason code.
  static func availability(analyzerAvailable: Bool, assetState: SpeechAnalyzerAssetState, languages: [String]) -> SpeechHelperAvailability {
    SpeechHelperAvailability(
      state: wireState(analyzerAvailable: analyzerAvailable, assetState: assetState),
      languages: languages,
      reasonCode: speechAvailabilityReasonCode(analyzerAvailable: analyzerAvailable, readiness: assetState.readiness)
    )
  }

  private static func wireState(analyzerAvailable: Bool, assetState: SpeechAnalyzerAssetState) -> String {
    guard analyzerAvailable else { return "unsupported" }
    return assetState == .installed ? "ready" : assetState.rawValue
  }

  public func prepare(language: String?, onProgress: @escaping @Sendable (Double?) -> Void) async throws {
    try await SpeechAnalyzerSupport.installAssets(for: Self.locale(language), onProgress: onProgress)
  }

  public func startSession(
    language: String?,
    partials: Bool,
    onUpdate: @escaping @Sendable (SpeechTranscriptUpdate) -> Void,
    onError: @escaping @Sendable (Error) -> Void
  ) async throws -> SpeechHelperSession {
    try await startSession(
      language: language,
      partials: partials,
      onUpdate: onUpdate,
      onError: onError,
      assetState: { await SpeechAnalyzerSupport.assetState(for: $0) },
      openSession: { locale, format in
        let session = SpeechAnalyzerLiveSession(locale: locale, reportVolatile: partials, onUpdate: onUpdate, onError: onError)
        do {
          try await session.start(inputFormat: format)
        } catch let error as SpeechAnalyzerSessionError {
          switch error {
          case .unsupportedLocale:
            throw SpeechHelperFailure(error.errorDescription ?? "Unsupported language.", code: "unsupported-locale")
          case .unavailable, .notStarted:
            throw SpeechHelperFailure(error.errorDescription ?? "Speech recognition is unavailable.", code: "unknown")
          }
        }
        return AnalyzerSession(session: session)
      }
    )
  }

  /// Asset check runs before `session.start`. Tests pass a fixed asset state and an `openSession` that must not run.
  func startSession(
    language: String?,
    partials _: Bool,
    onUpdate _: @escaping @Sendable (SpeechTranscriptUpdate) -> Void,
    onError _: @escaping @Sendable (Error) -> Void,
    assetState: @escaping @Sendable (Locale) async -> SpeechAnalyzerAssetState,
    openSession: @escaping @Sendable (Locale, AVAudioFormat) async throws -> SpeechHelperSession
  ) async throws -> SpeechHelperSession {
    let locale = Self.locale(language)
    let readiness = await assetState(locale).readiness
    if let reason = speechAnalyzerAssetsRejection(readiness) {
      throw SpeechHelperFailure(reason, code: "asset-missing")
    }
    guard let format = SpeechPCMFormat.format else {
      throw SpeechHelperFailure("16 kHz PCM is not supported on this Mac.")
    }
    return try await openSession(locale, format)
  }

  final class AnalyzerSession: SpeechHelperSession, Sendable {
    private let session: SpeechAnalyzerLiveSession

    init(session: SpeechAnalyzerLiveSession) {
      self.session = session
    }

    func append(pcm: Data) {
      guard let buffer = SpeechPCMFormat.buffer(fromInt16LE: pcm) else { return }
      session.append(buffer)
    }

    func finish() async {
      await session.finish()
    }

    func cancel() async {
      await session.cancel()
    }
  }
}
