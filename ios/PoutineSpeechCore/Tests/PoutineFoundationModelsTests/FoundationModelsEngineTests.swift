import Testing
@testable import PoutineFoundationModels

// E3: the real `AppleFoundationModelsEngine` needs actual Apple Intelligence
// hardware, so it isn't unit-tested directly. This fake exercises the
// `FoundationModelsEngine` protocol boundary, the reason -> error-copy
// mapping and the streaming helpers every caller depends on (the iOS
// PoutineFoundationModels plugin and the Mac speech helper's `llmGenerate`).
private struct FakeFoundationModelsEngine: FoundationModelsEngine {
  var state: FoundationModelsAvailability
  var respondResult: Result<String, Error> = .success("")

  func availability() -> FoundationModelsAvailability { state }

  func respond(prompt: String) async throws -> String {
    try FoundationModelsEngineError.requireAvailable(state)
    return try respondResult.get()
  }
}

@Test func foundationModelsEngineRespondsWhenAvailable() async throws {
  let engine = FakeFoundationModelsEngine(state: .available, respondResult: .success("hello"))
  #expect(try await engine.respond(prompt: "hi") == "hello")
}

@Test func foundationModelsEngineThrowsWhenDeviceIsNotEligible() async {
  let engine = FakeFoundationModelsEngine(state: .unavailable(.deviceNotEligible))
  await #expect(throws: FoundationModelsEngineError.unavailable(.deviceNotEligible)) {
    try await engine.respond(prompt: "hi")
  }
}

@Test func foundationModelsEngineThrowsWhenAppleIntelligenceIsOff() async {
  let engine = FakeFoundationModelsEngine(state: .unavailable(.appleIntelligenceNotEnabled))
  await #expect(throws: FoundationModelsEngineError.unavailable(.appleIntelligenceNotEnabled)) {
    try await engine.respond(prompt: "hi")
  }
}

@Test func foundationModelsEngineErrorDescriptionsNameTheFix() {
  #expect(FoundationModelsEngineError.unavailable(.deviceNotEligible).errorDescription == "Apple Intelligence is not supported on this device.")
  #expect(FoundationModelsEngineError.unavailable(.appleIntelligenceNotEnabled).errorDescription?.contains("Settings") == true)
  #expect(FoundationModelsEngineError.unavailable(.modelNotReady).errorDescription?.contains("downloading") == true)
}

@Test func unavailableReasonsHaveStableWireKeys() {
  // The TS side (appleFoundationModelsLlmEngine.ts) maps these keys.
  #expect(FoundationModelsUnavailableReason.deviceNotEligible.wireKey == "deviceNotEligible")
  #expect(FoundationModelsUnavailableReason.appleIntelligenceNotEnabled.wireKey == "appleIntelligenceNotEnabled")
  #expect(FoundationModelsUnavailableReason.modelNotReady.wireKey == "modelNotReady")
}

@Test func foundationModelsEngineFactoryProducesAWorkingEngine() {
  // The Apple engine on macOS 26 / iOS 26; asserting on the (testable)
  // availability call proves the factory wiring compiles and runs without
  // depending on real Apple Intelligence hardware being present.
  let engine = FoundationModelsEngineFactory.make()
  _ = engine.availability()
}

@Test func snapshotDeltasTurnCumulativeSnapshotsIntoTokens() {
  var deltas = FoundationModelsSnapshotDeltas()
  #expect(deltas.next("Hel") == "Hel")
  #expect(deltas.next("Hello") == "lo")
  #expect(deltas.next("Hello") == "")
  #expect(deltas.next("Hello, world") == ", world")
  #expect(deltas.text == "Hello, world")
}

@Test func snapshotDeltasNeverRepeatTextWhenTheModelRewritesItsPrefix() {
  var deltas = FoundationModelsSnapshotDeltas()
  _ = deltas.next("The cat")
  // A rewrite of already-streamed text: only the new tail beyond what was
  // shown is emitted; the final `done` text is authoritative.
  #expect(deltas.next("The dog sat") == " sat")
  #expect(deltas.text == "The dog sat")
}

@Test func defaultStreamYieldsTheWholeResponseAsOneDelta() async throws {
  let engine = FakeFoundationModelsEngine(state: .available, respondResult: .success("One shot."))
  var received: [String] = []
  for try await delta in engine.streamResponse(FoundationModelsRequest(prompt: "hi")) {
    received.append(delta)
  }
  #expect(received == ["One shot."])
}

@Test func defaultStreamThrowsTheUnavailableReason() async {
  let engine = FakeFoundationModelsEngine(state: .unavailable(.modelNotReady))
  await #expect(throws: FoundationModelsEngineError.unavailable(.modelNotReady)) {
    for try await _ in engine.streamResponse(FoundationModelsRequest(prompt: "hi")) {}
  }
}
