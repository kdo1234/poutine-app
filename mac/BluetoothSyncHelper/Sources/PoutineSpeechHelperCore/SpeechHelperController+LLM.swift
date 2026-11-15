import Foundation
import PoutineFoundationModels

// E3: Apple Foundation Models over the long-running Mac speech helper
// (shared/contracts/native/speech-helper.json `llmAvailability` /
// `llmGenerate` / `llmCancel`). Generations run as tasks so the stdin loop
// (PCM, other sessions) is never blocked; every generation ends with exactly
// one terminal event: `done`, `error` (fatal) or `ended` (cancelled).

public extension SpeechHelperController {
  static let llmEngineId = "apple-fm"
}

extension SpeechHelperController {
  func llmAvailability(id: String) {
    let availability = llm?.availability() ?? .unavailable(.deviceNotEligible)
    switch availability {
    case .available:
      writer.emit(SpeechHelperEvent(kind: .availability, id: id, state: "ready", managedBySystem: true, engine: Self.llmEngineId))
    case .unavailable(let reason):
      writer.emit(SpeechHelperEvent(
        kind: .availability,
        id: id,
        code: reason.wireKey,
        // The OS still provisioning the model is temporary; the rest is
        // this device (or its settings) — EngineAvailabilityState values.
        state: reason == .modelNotReady ? "unavailable" : "unsupported",
        managedBySystem: true,
        reason: FoundationModelsEngineError.unavailable(reason).errorDescription,
        engine: Self.llmEngineId
      ))
    }
  }

  func llmGenerate(_ command: SpeechHelperCommand) {
    let id = command.id
    let writer = writer
    guard let prompt = command.prompt, !prompt.isEmpty else {
      writer.emit(SpeechHelperEvent(kind: .error, id: id, message: "The on-device model needs a prompt.", fatal: true, code: "unknown"))
      return
    }
    let llm = llm ?? UnavailableFoundationModelsEngine()
    if case .unavailable(let reason) = llm.availability() {
      writer.emit(SpeechHelperEvent(
        kind: .error,
        id: id,
        message: FoundationModelsEngineError.unavailable(reason).errorDescription,
        fatal: true,
        code: reason.wireKey
      ))
      return
    }
    let request = FoundationModelsRequest(
      prompt: prompt,
      instructions: command.instructions,
      temperature: command.temperature,
      maximumResponseTokens: command.maxTokens
    )
    generations[id]?.task.cancel()
    let token = UUID()
    // isolation: the model stream must not block the helper's caller.
    let task = Task.detached { [weak self] in
      var text = ""
      do {
        for try await delta in llm.streamResponse(request) {
          try Task.checkCancellation()
          text += delta
          writer.emit(SpeechHelperEvent(kind: .token, id: id, text: delta))
        }
        try Task.checkCancellation()
        writer.emit(SpeechHelperEvent(kind: .done, id: id, text: text))
      } catch {
        if Task.isCancelled || error is CancellationError {
          writer.emit(SpeechHelperEvent(kind: .ended, id: id))
        } else {
          let failure = Self.llmFailure(error)
          writer.emit(SpeechHelperEvent(kind: .error, id: id, message: failure.message, fatal: true, code: failure.code))
        }
      }
      await self?.generationFinished(id: id, token: token)
    }
    generations[id] = (token, task)
  }

  func llmCancel(id: String) {
    guard let task = generations[id]?.task else {
      // Unknown or already finished: still answer so the caller never waits.
      writer.emit(SpeechHelperEvent(kind: .ended, id: id))
      return
    }
    task.cancel()
  }

  func cancelAllGenerations() {
    for generation in generations.values { generation.task.cancel() }
  }

  private func generationFinished(id: String, token: UUID) {
    if generations[id]?.token == token { generations[id] = nil }
  }

  static func llmFailure(_ error: Error) -> SpeechHelperFailure {
    if let engineError = error as? FoundationModelsEngineError, case .unavailable(let reason) = engineError {
      return SpeechHelperFailure(engineError.errorDescription ?? "The on-device model is unavailable.", code: reason.wireKey)
    }
    let message = error.localizedDescription
    return SpeechHelperFailure(message.isEmpty ? "The on-device model failed." : message)
  }
}

/// Stand-in when the helper was started without an LLM engine.
private struct UnavailableFoundationModelsEngine: FoundationModelsEngine {
  func availability() -> FoundationModelsAvailability { .unavailable(.deviceNotEligible) }
  func respond(prompt: String) async throws -> String {
    throw FoundationModelsEngineError.unavailable(.deviceNotEligible)
  }
}

/// Deterministic engine for protocol tests (`POUTINE_SPEECH_HELPER_ENGINE=echo`):
/// streams "Echo: <prompt>" word by word.
public struct EchoFoundationModelsEngine: FoundationModelsEngine {
  public init() {}

  public func availability() -> FoundationModelsAvailability { .available }

  public func respond(prompt: String) async throws -> String { "Echo: \(prompt)" }

  public func streamResponse(_ request: FoundationModelsRequest) -> AsyncThrowingStream<String, Error> {
    let words = "Echo: \(request.prompt)".split(separator: " ", omittingEmptySubsequences: false)
    return AsyncThrowingStream { continuation in
      for (index, word) in words.enumerated() {
        continuation.yield(index == 0 ? String(word) : " \(word)")
      }
      continuation.finish()
    }
  }
}
