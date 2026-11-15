import Foundation
import PoutineFoundationModels
import Testing
@testable import PoutineSpeechHelperCore

// E3: Apple Foundation Models served by the long-running Mac speech helper
// (`llmAvailability` / `llmGenerate` / `llmCancel` in
// shared/contracts/native/speech-helper.json). The TS half is
// electron/appleFoundationModelsClient.test.ts.

private struct ScriptedFoundationModelsEngine: FoundationModelsEngine {
  var state: FoundationModelsAvailability = .available
  var deltas: [String] = []
  var failure: Error?
  /// Keep the stream open after the deltas until the consumer cancels.
  var hangAfterDeltas = false

  func availability() -> FoundationModelsAvailability { state }

  func respond(prompt: String) async throws -> String { deltas.joined() }

  func streamResponse(_ request: FoundationModelsRequest) -> AsyncThrowingStream<String, Error> {
    AsyncThrowingStream { continuation in
      let task = Task {
        for delta in deltas { continuation.yield(delta) }
        if hangAfterDeltas {
          do {
            try await Task.sleep(for: .seconds(60))
          } catch {
            continuation.finish(throwing: error)
            return
          }
        }
        if let failure { continuation.finish(throwing: failure) } else { continuation.finish() }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }
}

private struct GenerationFailure: Error, LocalizedError {
  var errorDescription: String? { "The model refused." }
}

private func waitFor(_ lines: CapturedLines, _ predicate: (SpeechHelperEvent) -> Bool) async -> [SpeechHelperEvent] {
  for _ in 0..<500 {
    if lines.all.contains(where: predicate) { return lines.all }
    try? await Task.sleep(for: .milliseconds(10))
  }
  return lines.all
}

private func isTerminal(_ id: String) -> (SpeechHelperEvent) -> Bool {
  { $0.id == id && [.done, .error, .ended].contains($0.kind) }
}

@Test func llmAvailabilityReportsReadyWhenTheSystemModelIsAvailable() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: ScriptedFoundationModelsEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "fm-q", command: .llmAvailability))
  let event = lines.all.last
  #expect(event?.kind == .availability)
  #expect(event?.id == "fm-q")
  #expect(event?.engine == "apple-fm")
  #expect(event?.state == "ready")
  #expect(event?.managedBySystem == true)
}

@Test func llmAvailabilityCarriesTheUnavailableReasonKeyAndMessage() async {
  let lines = CapturedLines()
  let engine = ScriptedFoundationModelsEngine(state: .unavailable(.modelNotReady))
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: engine, writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "fm-q", command: .llmAvailability))
  let event = lines.all.last
  #expect(event?.state == "unavailable")
  #expect(event?.code == "modelNotReady")
  #expect(event?.reason?.contains("downloading") == true)

  let ineligible = CapturedLines()
  let other = SpeechHelperController(
    engine: EchoSpeechHelperEngine(),
    llm: ScriptedFoundationModelsEngine(state: .unavailable(.deviceNotEligible)),
    writer: ineligible.writer()
  )
  _ = await other.handle(SpeechHelperCommand(id: "fm-q", command: .llmAvailability))
  #expect(ineligible.all.last?.state == "unsupported")
  #expect(ineligible.all.last?.code == "deviceNotEligible")
}

@Test func llmAvailabilityWithoutAnEngineIsUnsupported() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "fm-q", command: .llmAvailability))
  #expect(lines.all.last?.state == "unsupported")
  #expect(lines.all.last?.code == "deviceNotEligible")
}

@Test func llmGenerateStreamsTokensThenDoneWithTheFullText() async {
  let lines = CapturedLines()
  let engine = ScriptedFoundationModelsEngine(deltas: ["Hel", "lo", "."])
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: engine, writer: lines.writer())
  let keepsReading = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmGenerate, prompt: "user: hi", instructions: "Be brief.", temperature: 0.2, maxTokens: 64))
  #expect(keepsReading)
  let events = await waitFor(lines, isTerminal("g1"))
  #expect(events.map(\.kind) == [.token, .token, .token, .done])
  #expect(events.filter { $0.kind == .token }.compactMap(\.text) == ["Hel", "lo", "."])
  #expect(events.last?.text == "Hello.")
  #expect(events.allSatisfy { $0.id == "g1" })
}

@Test func llmGenerateWhileUnavailableFailsWithTheReasonNeverSilently() async {
  let lines = CapturedLines()
  let engine = ScriptedFoundationModelsEngine(state: .unavailable(.appleIntelligenceNotEnabled))
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: engine, writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmGenerate, prompt: "hi"))
  let events = await waitFor(lines, isTerminal("g1"))
  #expect(events.map(\.kind) == [.error])
  #expect(events.last?.fatal == true)
  #expect(events.last?.code == "appleIntelligenceNotEnabled")
  #expect(events.last?.message?.contains("Settings") == true)
}

@Test func llmGenerateWithoutAPromptIsAnError() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: ScriptedFoundationModelsEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmGenerate))
  #expect(lines.all.map(\.kind) == [.error])
  #expect(lines.all.last?.fatal == true)
}

@Test func llmGenerateFailureMidStreamIsReported() async {
  let lines = CapturedLines()
  let engine = ScriptedFoundationModelsEngine(deltas: ["Part"], failure: GenerationFailure())
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: engine, writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmGenerate, prompt: "hi"))
  let events = await waitFor(lines, isTerminal("g1"))
  #expect(events.map(\.kind) == [.token, .error])
  #expect(events.last?.message == "The model refused.")
  #expect(events.last?.fatal == true)
}

@Test func llmCancelAbortsAGenerationWithEnded() async {
  let lines = CapturedLines()
  let engine = ScriptedFoundationModelsEngine(deltas: ["Thinking"], hangAfterDeltas: true)
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: engine, writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmGenerate, prompt: "hi"))
  _ = await waitFor(lines) { $0.kind == .token }
  _ = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmCancel))
  let events = await waitFor(lines, isTerminal("g1"))
  #expect(events.map(\.kind) == [.token, .ended])
  // Exactly one terminal event, even after the stream winds down.
  try? await Task.sleep(for: .milliseconds(50))
  #expect(lines.all.filter(isTerminal("g1")).count == 1)
}

@Test func llmCancelForAnUnknownGenerationStillAnswers() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: ScriptedFoundationModelsEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "nope", command: .llmCancel))
  #expect(lines.all.map(\.kind) == [.ended])
  #expect(lines.all.last?.id == "nope")
}

@Test func speechSessionsKeepWorkingWhileAGenerationRuns() async {
  let lines = CapturedLines()
  let engine = ScriptedFoundationModelsEngine(deltas: ["…"], hangAfterDeltas: true)
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: engine, writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmGenerate, prompt: "hi"))
  _ = await controller.handle(SpeechHelperCommand(id: "s1", command: .start))
  _ = await controller.handle(SpeechHelperCommand(id: "s1", command: .stop))
  #expect(lines.all.filter { $0.id == "s1" }.map(\.kind) == [.started, .final, .ended])
  _ = await controller.handle(SpeechHelperCommand(id: "g1", command: .llmCancel))
  _ = await waitFor(lines, isTerminal("g1"))
}

@Test func echoEngineStreamsThePromptWordByWord() async throws {
  var tokens: [String] = []
  for try await delta in EchoFoundationModelsEngine().streamResponse(FoundationModelsRequest(prompt: "one two")) {
    tokens.append(delta)
  }
  #expect(tokens.joined() == "Echo: one two")
  #expect(tokens.count > 1)
}

@Test func reusingAGenerationIdCancelsTheOlderOneOnly() async {
  let lines = CapturedLines()
  let engine = ScriptedFoundationModelsEngine(deltas: ["x"], hangAfterDeltas: true)
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), llm: engine, writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "g", command: .llmGenerate, prompt: "one"))
  _ = await waitFor(lines) { $0.kind == .token }
  _ = await controller.handle(SpeechHelperCommand(id: "g", command: .llmGenerate, prompt: "two"))
  _ = await waitFor(lines) { $0.kind == .ended }
  try? await Task.sleep(for: .milliseconds(50))
  // The newer generation is still cancellable (not forgotten by the older one's cleanup).
  _ = await controller.handle(SpeechHelperCommand(id: "g", command: .llmCancel))
  let events = await waitFor(lines) { event in lines.all.filter { $0.kind == .ended }.count == 2 && event.kind == .ended }
  #expect(events.filter { $0.kind == .ended }.count == 2)
}
