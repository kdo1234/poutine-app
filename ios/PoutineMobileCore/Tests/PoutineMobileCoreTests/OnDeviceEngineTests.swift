import Foundation
import Testing

@testable import PoutineMobileCore

private let gib: Int64 = 1024 * 1024 * 1024

private struct FakeLlmEngine: LlmEngine {
  let id = "fake-llm"
  let label = "Fake LLM"
  let isLocal = true

  func availability(modelId _: String?) async -> EngineAvailability {
    EngineAvailability(state: .ready)
  }

  func prepare(modelId _: String, options _: EnginePrepareOptions) async throws {}

  func stream(messages _: [LlmMessage], options _: LlmStreamOptions) -> AsyncThrowingStream<LlmStreamChunk, Error> {
    AsyncThrowingStream { continuation in
      continuation.yield(.token("Hi"))
      continuation.yield(.done(text: "Hi"))
      continuation.finish()
    }
  }

  func unload(modelId _: String?) async {}

  func estimateMemory(modelId _: String, contextTokens: Int) -> EngineMemoryEstimate? {
    EngineMemoryEstimate.llm(weightsBytes: gib, kvBytesPerToken: 1024, contextTokens: contextTokens)
  }
}

private struct FakeSpeechEngine: SpeechEngine {
  let id = "fake-speech"
  let label = "Fake speech"
  let isLocal = true

  func availability(locale _: Locale) async -> EngineAvailability {
    EngineAvailability(state: .needsDownload, sizeBytes: 100, managedBySystem: true)
  }

  func prepare(locale _: Locale, options: EnginePrepareOptions) async throws {
    guard options.consentToSystemDownload else { throw OnDeviceEngineError.systemDownloadNeedsConsent }
  }

  func startStream(options _: SpeechStreamOptions) async throws -> AsyncThrowingStream<SpeechStreamEvent, Error> {
    AsyncThrowingStream { continuation in
      continuation.yield(.volatile("hel"))
      continuation.yield(.final(SpeechSegment(text: "Hello.")))
      continuation.yield(.end)
      continuation.finish()
    }
  }

  func stop() async {}

  func unload() async {}

  func estimateMemory() -> EngineMemoryEstimate? { nil }
}

private let sharedLimits = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent()
  .appendingPathComponent("shared/contracts/limits.json")

private struct EngineLimits: Decodable {
  let engineOverheadBytes: Int64
  let engineMemoryMarginBytes: Int64
}

@Suite("On-device engine protocols")
struct OnDeviceEngineTests {
  @Test func memoryEstimateAddsWeightsKvAndOverhead() {
    let estimate = EngineMemoryEstimate.llm(weightsBytes: 2 * gib, kvBytesPerToken: 64 * 1024, contextTokens: 8192)
    #expect(estimate.kvCacheBytes == 64 * 1024 * 8192)
    #expect(estimate.totalBytes == estimate.weightsBytes + estimate.kvCacheBytes + estimate.overheadBytes)
  }

  @Test func memoryFitRequiresMargin() {
    let estimate = EngineMemoryEstimate.llm(weightsBytes: 2 * gib, kvBytesPerToken: 0, contextTokens: 0, overheadBytes: 0)
    #expect(estimate.fits(availableBytes: 4 * gib))
    #expect(!estimate.fits(availableBytes: 2 * gib))
  }

  /// N9: the overhead and margin are the shared limits the TS engine sizing reads (src/domain/limits.ts).
  @Test func engineSizingIsTheSharedLimits() throws {
    let limits = try JSONDecoder().decode(EngineLimits.self, from: Data(contentsOf: sharedLimits))
    #expect(EngineMemoryEstimate.defaultOverheadBytes == limits.engineOverheadBytes)
    #expect(EngineMemoryEstimate.defaultMarginBytes == limits.engineMemoryMarginBytes)
  }

  @Test func fakeEnginesConform() async throws {
    let llm: any LlmEngine = FakeLlmEngine()
    var text = ""
    for try await chunk in llm.stream(messages: [LlmMessage(role: .user, content: "hi")], options: LlmStreamOptions(modelId: "x")) {
      if case .done(let final, _) = chunk { text = final }
    }
    #expect(text == "Hi")

    let speech: any SpeechEngine = FakeSpeechEngine()
    await #expect(throws: OnDeviceEngineError.systemDownloadNeedsConsent) {
      try await speech.prepare(locale: Locale(identifier: "en_US"), options: EnginePrepareOptions())
    }
    var kinds: [String] = []
    for try await event in try await speech.startStream(options: SpeechStreamOptions(locale: Locale(identifier: "en_US"))) {
      switch event {
      case .volatile: kinds.append("volatile")
      case .final: kinds.append("final")
      case .level: kinds.append("level")
      case .error: kinds.append("error")
      case .end: kinds.append("end")
      }
    }
    #expect(kinds == ["volatile", "final", "end"])
  }
}
