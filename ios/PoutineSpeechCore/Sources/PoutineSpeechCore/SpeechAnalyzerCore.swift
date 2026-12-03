import Foundation
import Synchronization

// Pure pieces of the SpeechAnalyzer engine shared by the iOS plugin and the
// Mac speech helper: which engine to use, and how SpeechTranscriber's
// volatile/final results turn into ghost text and committed text.

// MARK: Engine selection

public enum SpeechEngineChoice: Equatable, Sendable {
  /// `SpeechAnalyzer` + `SpeechTranscriber` (always on-device, punctuated).
  case speechAnalyzer
  /// Legacy `SFSpeechRecognizer`, only where SpeechAnalyzer is unavailable.
  case sfSpeech
  case unavailable(String)
}

/// Locale model readiness for SpeechAnalyzer. `installed` is the live default:
/// SpeechAnalyzer stays selected until the assets themselves are missing.
public enum SpeechAnalyzerAssetReadiness: Equatable, Sendable {
  case installed
  case needsDownload
  case downloading
  case unsupported
}

public struct SpeechEngineSelectionInput: Equatable, Sendable {
  /// `SpeechTranscriber.isAvailable` (false on unsupported hardware).
  public var analyzerAvailable: Bool
  /// `SpeechTranscriber.supportedLocale(equivalentTo:)` found a match.
  public var analyzerLocaleSupported: Bool
  public var sfSpeechAvailable: Bool
  public var sfSpeechSupportsOnDevice: Bool
  public var requireOnDevice: Bool
  public var localeIdentifier: String
  /// Defaults to installed so callers that have not looked at assets keep SpeechAnalyzer.
  public var analyzerAssetReadiness: SpeechAnalyzerAssetReadiness
  /// Mac names Settings → On-device models. Phone and pad do not.
  public var downloadSurface: SpeechSystemDownloadSurface
  /// A file transcription already kept the recording. Live start has not.
  public var recordingKept: Bool

  public init(
    analyzerAvailable: Bool,
    analyzerLocaleSupported: Bool,
    sfSpeechAvailable: Bool,
    sfSpeechSupportsOnDevice: Bool,
    requireOnDevice: Bool,
    localeIdentifier: String = "en-US",
    analyzerAssetReadiness: SpeechAnalyzerAssetReadiness = .installed,
    downloadSurface: SpeechSystemDownloadSurface = .mac,
    recordingKept: Bool = false
  ) {
    self.analyzerAvailable = analyzerAvailable
    self.analyzerLocaleSupported = analyzerLocaleSupported
    self.sfSpeechAvailable = sfSpeechAvailable
    self.sfSpeechSupportsOnDevice = sfSpeechSupportsOnDevice
    self.requireOnDevice = requireOnDevice
    self.localeIdentifier = localeIdentifier
    self.analyzerAssetReadiness = analyzerAssetReadiness
    self.downloadSurface = downloadSurface
    self.recordingKept = recordingKept
  }
}

/// Where the user allows the system speech download.
public enum SpeechSystemDownloadSurface: Equatable, Sendable {
  case mac
  case phone
  case pad
}

/// The words for a missing Apple speech model. Callers return this; they do not write their own.
public func speechSystemDownloadMessage(surface: SpeechSystemDownloadSurface, recordingKept: Bool) -> String {
  switch surface {
  case .mac:
    if recordingKept {
      return "This model is downloaded by the system. Allow the download in Settings → On-device models first. The recording stays on this device so it can be retried."
    }
    return "This model is downloaded by the system. Allow the download in Settings → On-device models first."
  case .phone:
    return recordingKept
      ? "Apple's speech model is not on this iPhone yet. The recording is still on this iPhone. Tap Allow download."
      : "Apple's speech model is not on this iPhone yet. Tap Allow download."
  case .pad:
    return recordingKept
      ? "Apple's speech model is not on this iPad yet. The recording is still on this iPad. Tap Allow download."
      : "Apple's speech model is not on this iPad yet. Tap Allow download."
  }
}

/// Missing or in-progress system assets. `nil` when the locale model is installed or unsupported.
public func speechAnalyzerAssetsRejection(
  _ readiness: SpeechAnalyzerAssetReadiness,
  surface: SpeechSystemDownloadSurface = .mac,
  recordingKept: Bool = false
) -> String? {
  switch readiness {
  case .needsDownload, .downloading:
    return speechSystemDownloadMessage(surface: surface, recordingKept: recordingKept)
  case .installed, .unsupported:
    return nil
  }
}

/// Why SpeechAnalyzer is not ready, as the contract's code (`SpeechAvailabilityReasonCode`); `nil` when
/// it is ready. Swift sends only the code, and the renderer owns the words shown for it.
public func speechAvailabilityReasonCode(analyzerAvailable: Bool, readiness: SpeechAnalyzerAssetReadiness) -> SpeechAvailabilityReasonCode? {
  guard analyzerAvailable else { return .engineUnavailable }
  switch readiness {
  case .installed: return nil
  case .needsDownload: return .assetsNeeded
  case .downloading: return .assetsDownloading
  case .unsupported: return .localeUnsupported
  }
}

public struct SpeechFileTranscriptionRefusal: Error, Equatable, LocalizedError, Sendable {
  public var message: String

  public init(_ message: String) {
    self.message = message
  }

  public var errorDescription: String? { message }
}

/// File transcription for Quick Capture and Watch. One decision: the consent
/// sentence when assets are missing, SpeechAnalyzer when they are installed,
/// and the SFSpeech file path only when the analyzer itself is unavailable.
public func transcribeCaptureAudioFile(
  at url: URL,
  selection: SpeechEngineSelectionInput,
  analyzer: @Sendable (URL) async throws -> String,
  sfSpeech: @Sendable (URL) async throws -> String
) async throws -> String {
  switch selectSpeechEngine(selection) {
  case .speechAnalyzer:
    return try await analyzer(url)
  case .sfSpeech:
    return try await sfSpeech(url)
  case .unavailable(let reason):
    throw SpeechFileTranscriptionRefusal(reason)
  }
}

public func selectSpeechEngine(_ input: SpeechEngineSelectionInput) -> SpeechEngineChoice {
  if input.analyzerAvailable && input.analyzerLocaleSupported {
    if let reason = speechAnalyzerAssetsRejection(input.analyzerAssetReadiness, surface: input.downloadSurface, recordingKept: input.recordingKept) {
      return .unavailable(reason)
    }
    return .speechAnalyzer
  }
  guard input.sfSpeechAvailable else {
    return .unavailable("Speech recognition is not available for \(input.localeIdentifier) on this device.")
  }
  if input.requireOnDevice && !input.sfSpeechSupportsOnDevice {
    return .unavailable("On-device speech recognition is not available for \(input.localeIdentifier). Turn off \"On-device only\" or pick another language.")
  }
  return .sfSpeech
}

// MARK: Transcript accumulation

public enum SpeechTranscriberResult: Equatable, Sendable {
  case volatile(String)
  case final(String)
}

public enum SpeechTranscriptUpdate: Equatable, Sendable {
  /// Replace the ghost (live partial) text; empty clears it.
  case volatile(String)
  /// Commit this text.
  case final(String)
}

/// SpeechTranscriber reports each utterance as a run of volatile results
/// that replace one another, then one final result for that range. Finals
/// arrive with a leading space and punctuation.
public struct SpeechTranscriptAccumulator: Equatable, Sendable {
  public private(set) var finals: [String] = []
  public private(set) var ghostText = ""

  public init() {}

  public var committedText: String {
    finals.joined(separator: " ")
  }

  public mutating func apply(_ result: SpeechTranscriberResult) -> [SpeechTranscriptUpdate] {
    switch result {
    case .volatile(let raw):
      let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard text != ghostText else { return [] }
      ghostText = text
      return [.volatile(text)]
    case .final(let raw):
      let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      let hadGhost = !ghostText.isEmpty
      ghostText = ""
      guard !text.isEmpty else { return hadGhost ? [.volatile("")] : [] }
      finals.append(text)
      return [.final(text)]
    }
  }

  /// Stop without a final for the last utterance: commit the ghost text.
  public mutating func flush() -> [SpeechTranscriptUpdate] {
    guard !ghostText.isEmpty else { return [] }
    let text = ghostText
    ghostText = ""
    finals.append(text)
    return [.final(text)]
  }
}

public enum SpeechAnalyzerLiveStartError: Error, Equatable, LocalizedError {
  case assetsNotReady(String)
  case cancelled

  public var errorDescription: String? {
    switch self {
    case .assetsNotReady(let reason): reason
    case .cancelled: "Speech recognition stopped."
    }
  }
}

/// Live SpeechAnalyzer startup. `stop` rotates the generation before any await in the
/// caller, so a start that has not reached `sessionStart` never calls it, and a start
/// still inside `sessionStart` does not call `engineStart`.
public final class SpeechAnalyzerLiveStart: Sendable {
  private let generation = Mutex(UUID())

  public init() {}

  public func stop() {
    generation.withLock { $0 = UUID() }
  }

  private func currentGeneration() -> UUID {
    generation.withLock { $0 }
  }

  @MainActor
  public func startStreaming(
    downloadSurface: SpeechSystemDownloadSurface = .mac,
    assetState: @MainActor () async -> SpeechAnalyzerAssetReadiness,
    sessionStart: @MainActor () async throws -> Void,
    engineStart: @MainActor () throws -> Void,
    sessionCancel: @MainActor () async -> Void
  ) async throws {
    let captured = currentGeneration()
    let readiness = await assetState()
    if let reason = speechAnalyzerAssetsRejection(readiness, surface: downloadSurface, recordingKept: false) {
      throw SpeechAnalyzerLiveStartError.assetsNotReady(reason)
    }
    guard currentGeneration() == captured else {
      throw SpeechAnalyzerLiveStartError.cancelled
    }
    try await sessionStart()
    guard currentGeneration() == captured else {
      await sessionCancel()
      throw SpeechAnalyzerLiveStartError.cancelled
    }
    try engineStart()
  }
}

/// After `session.finish()`, stop and release only when this turn is still the current one.
public func speechAnalyzerFinishShouldRelease(capturedSessionId: UUID, currentSessionId: UUID, capturedEngineIsCurrent: Bool) -> Bool {
  capturedSessionId == currentSessionId && capturedEngineIsCurrent
}

public enum SpeechAnalyzerStartDecision: Equatable, Sendable {
  /// `engine.start` finished and this generation is still current.
  case resolveStarted
  /// Cancelled during `session.start`, or the generation changed before the start call can resolve.
  case rejectCancelled
}

/// `{ ok: true, engine }` only after `engine.start` for this generation. A cancel during `session.start` rejects.
public func speechAnalyzerStartDecision(engineStarted: Bool, generationStillCurrent: Bool) -> SpeechAnalyzerStartDecision {
  engineStarted && generationStillCurrent ? .resolveStarted : .rejectCancelled
}

/// `session.finish()` must not hang the microphone. The first of finish or the timeout wins.
public func boundedSpeechAnalyzerFinish(
  timeoutNanoseconds: UInt64 = 2_000_000_000,
  _ finish: @escaping @Sendable () async -> Void
) async {
  await withTaskGroup(of: Void.self) { group in
    group.addTask { await finish() }
    group.addTask { try? await Task.sleep(nanoseconds: timeoutNanoseconds) } // best-effort: the timeout task ends when the group is cancelled
    _ = await group.next()
    group.cancelAll()
  }
}
