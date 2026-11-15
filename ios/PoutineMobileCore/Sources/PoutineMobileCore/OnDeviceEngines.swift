import Foundation
import PoutineSyncCore

// Engine abstractions for speech-to-text and LLM inference — the Swift mirror
// of src/services/engines/engineTypes.ts (reports/tech-stt-local-models.md §5).
// Implementations: SpeechAnalyzer / SFSpeech (speech), Apple Foundation
// Models / MLX Swift / Ollama (LLM). Other slices implement these protocols,
// so changes must stay additive.

// MARK: - Shared

public enum EngineAvailabilityState: String, Codable, Sendable {
  /// Assets present; `prepare` only loads.
  case ready
  /// Needs a download (user- or OS-managed) before use.
  case needsDownload
  /// A download started by `prepare` is in progress.
  case downloading
  /// The host can never run this engine (hardware, OS, Apple Intelligence off, …).
  case unsupported
  /// Temporarily unavailable (permission denied, low memory, service down, …).
  case unavailable
}

public struct EngineAvailability: Equatable, Codable, Sendable {
  public var state: EngineAvailabilityState
  /// Download size when `needsDownload`, size on disk otherwise.
  public var sizeBytes: Int64?
  /// BCP-47 locales the engine can serve.
  public var languages: [String]
  /// Assets owned by the OS (SpeechAnalyzer locales, Foundation Models); downloads need consent.
  public var managedBySystem: Bool
  public var reason: String?

  public init(
    state: EngineAvailabilityState,
    sizeBytes: Int64? = nil,
    languages: [String] = [],
    managedBySystem: Bool = false,
    reason: String? = nil
  ) {
    self.state = state
    self.sizeBytes = sizeBytes
    self.languages = languages
    self.managedBySystem = managedBySystem
    self.reason = reason
  }
}

public struct EnginePrepareProgress: Equatable, Sendable {
  public enum Phase: String, Sendable { case download, verify, load }

  public var phase: Phase
  /// 0…1, or nil when the runtime cannot tell.
  public var fraction: Double?
  public var bytesCompleted: Int64?
  public var bytesTotal: Int64?

  public init(phase: Phase, fraction: Double?, bytesCompleted: Int64? = nil, bytesTotal: Int64? = nil) {
    self.phase = phase
    self.fraction = fraction
    self.bytesCompleted = bytesCompleted
    self.bytesTotal = bytesTotal
  }
}

public struct EnginePrepareOptions: Sendable {
  public var onProgress: (@Sendable (EnginePrepareProgress) -> Void)?
  /// The user consented to an OS-managed download. Engines reporting
  /// `managedBySystem` must throw `OnDeviceEngineError.systemDownloadNeedsConsent` without it.
  public var consentToSystemDownload: Bool

  public init(consentToSystemDownload: Bool = false, onProgress: (@Sendable (EnginePrepareProgress) -> Void)? = nil) {
    self.consentToSystemDownload = consentToSystemDownload
    self.onProgress = onProgress
  }
}

public struct EngineMemoryEstimate: Equatable, Codable, Sendable {
  /// Runtime/allocator overhead added on top of weights + KV when not given.
  /// SharedLimits.engineOverheadBytes from shared/contracts/limits.json, checked by OnDeviceEngineTests.
  public static let defaultOverheadBytes: Int64 = Int64(SharedLimits.engineOverheadBytes)
  /// Headroom kept free for the rest of the app/OS when checking a fit.
  /// SharedLimits.engineMemoryMarginBytes from shared/contracts/limits.json.
  public static let defaultMarginBytes: Int64 = Int64(SharedLimits.engineMemoryMarginBytes)

  public var weightsBytes: Int64
  public var kvCacheBytes: Int64
  public var overheadBytes: Int64
  public var totalBytes: Int64 { weightsBytes + kvCacheBytes + overheadBytes }

  public init(weightsBytes: Int64, kvCacheBytes: Int64, overheadBytes: Int64) {
    self.weightsBytes = weightsBytes
    self.kvCacheBytes = kvCacheBytes
    self.overheadBytes = overheadBytes
  }

  public static func llm(
    weightsBytes: Int64,
    kvBytesPerToken: Int64,
    contextTokens: Int,
    overheadBytes: Int64 = defaultOverheadBytes
  ) -> EngineMemoryEstimate {
    EngineMemoryEstimate(
      weightsBytes: max(0, weightsBytes),
      kvCacheBytes: max(0, kvBytesPerToken) * Int64(max(0, contextTokens)),
      overheadBytes: overheadBytes
    )
  }

  /// `available ≥ weights + KV(ctx) + overhead + margin` (report §5.5).
  public func fits(availableBytes: Int64, marginBytes: Int64 = defaultMarginBytes) -> Bool {
    availableBytes >= totalBytes + marginBytes
  }
}

public enum OnDeviceEngineError: Error, Equatable, LocalizedError {
  case systemDownloadNeedsConsent
  case unsupported(String)
  case unavailable(String)
  case insufficientMemory(requiredBytes: Int64, availableBytes: Int64)
  case cancelled

  public var errorDescription: String? {
    switch self {
    case .systemDownloadNeedsConsent:
      // Not the user sentence. Callers map this case to speechSystemDownloadMessage.
      "system-download-needs-consent"
    case .unsupported(let reason), .unavailable(let reason):
      reason
    case .insufficientMemory(let required, let available):
      "Not enough free memory: needs about \(ByteCountFormatter.string(fromByteCount: required, countStyle: .memory)), "
        + "\(ByteCountFormatter.string(fromByteCount: available, countStyle: .memory)) available."
    case .cancelled:
      "Cancelled."
    }
  }
}

// MARK: - Speech

public enum SpeechErrorCode: String, Codable, Sendable {
  case permissionMicrophone = "permission-microphone"
  case permissionSpeech = "permission-speech"
  case noSpeech = "no-speech"
  case unsupportedLocale = "unsupported-locale"
  case assetMissing = "asset-missing"
  case interrupted
  case helperCrashed = "helper-crashed"
  case unknown
}

public struct SpeechSegment: Equatable, Codable, Sendable {
  public var text: String
  public var startMs: Int?
  public var endMs: Int?
  public var confidence: Double?

  public init(text: String, startMs: Int? = nil, endMs: Int? = nil, confidence: Double? = nil) {
    self.text = text
    self.startMs = startMs
    self.endMs = endMs
    self.confidence = confidence
  }
}

public enum SpeechStreamEvent: Equatable, Sendable {
  /// Live partial ("ghost text"); replaces the previous volatile text.
  case volatile(String)
  /// Committed, punctuated text.
  case final(SpeechSegment)
  /// Input level 0…1.
  case level(Float)
  case error(message: String, fatal: Bool, code: SpeechErrorCode)
  /// Stream finished after `stop()` flushed all finals (or after a fatal error).
  case end
}

public struct SpeechPCMFrame: Sendable {
  /// 16 kHz mono Int16 little-endian samples.
  public var samples: Data

  public init(samples: Data) {
    self.samples = samples
  }
}

public enum SpeechAudioSource: Sendable {
  /// The engine captures from the default input itself.
  case microphone
  /// The caller streams 16 kHz mono PCM frames (e.g. the Mac helper fed by the renderer).
  case pcm(AsyncStream<SpeechPCMFrame>)
}

public struct SpeechStreamOptions: Sendable {
  public var locale: Locale
  public var requireOnDevice: Bool
  public var partials: Bool
  public var source: SpeechAudioSource

  public init(locale: Locale, requireOnDevice: Bool = true, partials: Bool = true, source: SpeechAudioSource = .microphone) {
    self.locale = locale
    self.requireOnDevice = requireOnDevice
    self.partials = partials
    self.source = source
  }
}

public protocol SpeechEngine: Sendable {
  var id: String { get }
  var label: String { get }
  /// Runs entirely on this device.
  var isLocal: Bool { get }
  func availability(locale: Locale) async -> EngineAvailability
  func prepare(locale: Locale, options: EnginePrepareOptions) async throws
  func startStream(options: SpeechStreamOptions) async throws -> AsyncThrowingStream<SpeechStreamEvent, Error>
  /// Stop capture; the stream flushes remaining finals then yields `.end`.
  func stop() async
  func unload() async
  func estimateMemory() -> EngineMemoryEstimate?
}

// MARK: - LLM

public struct LlmMessage: Equatable, Codable, Sendable {
  public enum Role: String, Codable, Sendable { case system, user, assistant }

  public var role: Role
  public var content: String

  public init(role: Role, content: String) {
    self.role = role
    self.content = content
  }
}

public struct LlmStreamOptions: Equatable, Sendable {
  public var modelId: String
  public var temperature: Double?
  public var maxTokens: Int?
  public var contextTokens: Int?
  public var json: Bool

  public init(modelId: String, temperature: Double? = nil, maxTokens: Int? = nil, contextTokens: Int? = nil, json: Bool = false) {
    self.modelId = modelId
    self.temperature = temperature
    self.maxTokens = maxTokens
    self.contextTokens = contextTokens
    self.json = json
  }
}

public struct LlmUsage: Equatable, Codable, Sendable {
  public var inputTokens: Int?
  public var outputTokens: Int?

  public init(inputTokens: Int? = nil, outputTokens: Int? = nil) {
    self.inputTokens = inputTokens
    self.outputTokens = outputTokens
  }
}

public enum LlmStreamChunk: Equatable, Sendable {
  case token(String)
  /// Final chunk: the full text.
  case done(text: String, usage: LlmUsage? = nil)
}

public protocol LlmEngine: Sendable {
  var id: String { get }
  var label: String { get }
  var isLocal: Bool { get }
  func availability(modelId: String?) async -> EngineAvailability
  func prepare(modelId: String, options: EnginePrepareOptions) async throws
  /// Cancel by cancelling the consuming task.
  func stream(messages: [LlmMessage], options: LlmStreamOptions) -> AsyncThrowingStream<LlmStreamChunk, Error>
  /// Unload one model, or every model this engine holds when nil.
  func unload(modelId: String?) async
  func estimateMemory(modelId: String, contextTokens: Int) -> EngineMemoryEstimate?
}
