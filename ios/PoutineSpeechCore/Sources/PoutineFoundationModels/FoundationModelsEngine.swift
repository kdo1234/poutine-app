import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

// E3: Apple's on-device Foundation Models (`SystemLanguageModel`), used on both
// iOS (PoutineFoundationModels Capacitor plugin) and macOS (the long-running
// Mac speech helper's `llmGenerate`, shared/contracts/native/speech-helper.json)
// — report reports/tech-stt-local-models.md §4.1-4.2: "Apple Foundation Models
// `SystemLanguageModel` as the default on Apple-Intelligence devices".
// Availability is a per-DEVICE capability check (minimum
// macOS 26, no pre-26 fallback path). `SystemLanguageModel.default.availability`
// reports `unavailable` for a non-Apple-Intelligence-eligible device, Apple
// Intelligence turned off, or the model still downloading; those three map
// 1:1 onto `FoundationModelsUnavailableReason` below.

/// Device capability state for the on-device Foundation Models engine.
/// Mirrors `SystemLanguageModel.Availability` without depending on the
/// `FoundationModels` framework, so it stays testable with fakes.
public enum FoundationModelsAvailability: Equatable, Sendable {
  case available
  case unavailable(FoundationModelsUnavailableReason)
}

/// Mirrors `SystemLanguageModel.Availability.UnavailableReason`.
public enum FoundationModelsUnavailableReason: Equatable, Sendable {
  case deviceNotEligible
  case appleIntelligenceNotEnabled
  case modelNotReady

  /// Key on the wire (plugin `reason`, helper `code`); mapped on the TS side
  /// by `appleFoundationModelsAvailability`.
  public var wireKey: String {
    switch self {
    case .deviceNotEligible: "deviceNotEligible"
    case .appleIntelligenceNotEnabled: "appleIntelligenceNotEnabled"
    case .modelNotReady: "modelNotReady"
    }
  }
}

public enum FoundationModelsEngineError: Error, Equatable, LocalizedError {
  case unavailable(FoundationModelsUnavailableReason)

  public var errorDescription: String? {
    switch self {
    case .unavailable(.deviceNotEligible):
      "Apple Intelligence is not supported on this device."
    case .unavailable(.appleIntelligenceNotEnabled):
      "Turn on Apple Intelligence in Settings to use the on-device model."
    case .unavailable(.modelNotReady):
      "The on-device model is still downloading. Try again shortly."
    }
  }

  /// Throws the unavailable reason, if any.
  public static func requireAvailable(_ availability: FoundationModelsAvailability) throws {
    if case .unavailable(let reason) = availability { throw FoundationModelsEngineError.unavailable(reason) }
  }
}

/// One generation: system messages become `instructions`, the rest the prompt.
public struct FoundationModelsRequest: Equatable, Sendable {
  public var prompt: String
  public var instructions: String?
  public var temperature: Double?
  public var maximumResponseTokens: Int?

  public init(prompt: String, instructions: String? = nil, temperature: Double? = nil, maximumResponseTokens: Int? = nil) {
    self.prompt = prompt
    self.instructions = instructions
    self.temperature = temperature
    self.maximumResponseTokens = maximumResponseTokens
  }
}

/// Turns the cumulative snapshots `LanguageModelSession.streamResponse`
/// yields into text deltas. If the model rewrites text it already streamed,
/// only the tail beyond what was shown is emitted; the caller's final text
/// (`text`) is authoritative.
public struct FoundationModelsSnapshotDeltas: Sendable {
  public private(set) var text = ""

  public init() {}

  public mutating func next(_ snapshot: String) -> String {
    let shown = text.count
    text = snapshot
    return snapshot.count > shown ? String(snapshot.dropFirst(shown)) : ""
  }
}

/// The engine surface the `apple-fm` `LlmEngine` (TS) wraps. Kept as a plain
/// async protocol — not tied to Capacitor or the helper's stdio — so the real
/// Apple implementation and fakes for tests share one call shape.
public protocol FoundationModelsEngine: Sendable {
  func availability() -> FoundationModelsAvailability
  func respond(prompt: String) async throws -> String
  /// Streams text deltas. Cancelling the consuming task stops generation.
  func streamResponse(_ request: FoundationModelsRequest) -> AsyncThrowingStream<String, Error>
}

public extension FoundationModelsEngine {
  /// Engines without incremental output yield the whole response once.
  func streamResponse(_ request: FoundationModelsRequest) -> AsyncThrowingStream<String, Error> {
    let prompt = [request.instructions, request.prompt].compactMap(\.self).joined(separator: "\n\n")
    return AsyncThrowingStream { continuation in
      let task = Task {
        do {
          continuation.yield(try await respond(prompt: prompt))
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }
}

#if canImport(FoundationModels)
/// Real engine, backed by `SystemLanguageModel.default` / `LanguageModelSession`.
/// Not unit-tested directly (needs real Apple Intelligence hardware) —
/// `FoundationModelsEngineTests` covers the mapping and streaming helpers with
/// a fake instead.
@available(iOS 26, macOS 26, *)
public struct AppleFoundationModelsEngine: FoundationModelsEngine {
  public init() {}

  public func availability() -> FoundationModelsAvailability {
    switch SystemLanguageModel.default.availability {
    case .available:
      return .available
    case .unavailable(let reason):
      return .unavailable(mapUnavailableReason(reason))
    }
  }

  public func respond(prompt: String) async throws -> String {
    try FoundationModelsEngineError.requireAvailable(availability())
    let session = LanguageModelSession()
    let response = try await session.respond(to: prompt)
    return response.content
  }

  public func streamResponse(_ request: FoundationModelsRequest) -> AsyncThrowingStream<String, Error> {
    AsyncThrowingStream { continuation in
      let task = Task {
        do {
          try FoundationModelsEngineError.requireAvailable(availability())
          // A fresh session per request: callers send the whole conversation.
          let session = LanguageModelSession(instructions: request.instructions)
          let options = GenerationOptions(temperature: request.temperature, maximumResponseTokens: request.maximumResponseTokens)
          var deltas = FoundationModelsSnapshotDeltas()
          for try await snapshot in session.streamResponse(to: request.prompt, options: options) {
            try Task.checkCancellation()
            let delta = deltas.next(snapshot.content)
            if !delta.isEmpty { continuation.yield(delta) }
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  private func mapUnavailableReason(
    _ reason: SystemLanguageModel.Availability.UnavailableReason
  ) -> FoundationModelsUnavailableReason {
    switch reason {
    case .deviceNotEligible: .deviceNotEligible
    case .appleIntelligenceNotEnabled: .appleIntelligenceNotEnabled
    case .modelNotReady: .modelNotReady
    @unknown default: .deviceNotEligible
    }
  }
}
#endif

public enum FoundationModelsEngineFactory {
  /// The real Apple engine wherever the framework exists (iOS 26 / macOS 26);
  /// otherwise an engine that reports `.deviceNotEligible`.
  public static func make() -> any FoundationModelsEngine {
    #if canImport(FoundationModels)
    if #available(iOS 26, macOS 26, *) {
      return AppleFoundationModelsEngine()
    }
    #endif
    return NeverAvailableFoundationModelsEngine()
  }
}

/// Only reachable on an OS or SDK without FoundationModels — reports
/// `.deviceNotEligible` rather than failing to compile or crashing.
struct NeverAvailableFoundationModelsEngine: FoundationModelsEngine {
  func availability() -> FoundationModelsAvailability { .unavailable(.deviceNotEligible) }
  func respond(prompt: String) async throws -> String {
    throw FoundationModelsEngineError.unavailable(.deviceNotEligible)
  }
}
