import Foundation
import Testing
@testable import PoutineCapture

// Rule: press to start, press again to stop; auto-stop
// after 10 s of silence or at 2 min. Fed with synthetic audio in 100 ms buffers.

private let sampleRate = 16_000.0

private func silence(seconds: Double) -> [Int16] {
  [Int16](repeating: 0, count: Int(seconds * sampleRate))
}

/// Feeds audio in 100 ms buffers; returns the stop and when it happened.
private func run(_ monitor: inout CaptureAutoStopMonitor, _ audio: [Int16]) -> (CaptureAutoStop, TimeInterval)? {
  let buffer = Int(sampleRate / 10)
  var offset = 0
  while offset < audio.count {
    let chunk = Array(audio[offset..<min(offset + buffer, audio.count)])
    offset += chunk.count
    if let stop = monitor.observe(samples: chunk, sampleRate: sampleRate) {
      return (stop, monitor.elapsed)
    }
  }
  return nil
}

@Test func theDefaultsAreTenSecondsOfSilenceAndTwoMinutes() {
  #expect(CaptureRecordingPolicy.standard.silenceTimeout == 10)
  #expect(CaptureRecordingPolicy.standard.maxDuration == 120)
}

@Test func tenSecondsOfSilenceAfterSpeechStopsTheRecording() throws {
  var monitor = CaptureAutoStopMonitor(policy: .standard)
  let result = try #require(run(&monitor, sineSamples(seconds: 3) + silence(seconds: 12)))
  #expect(result.0 == .silence)
  #expect(abs(result.1 - 13) < 0.15)
}

@Test func pausesShorterThanTheTimeoutKeepRecordingUntilTheCap() throws {
  var monitor = CaptureAutoStopMonitor(policy: .standard)
  var audio: [Int16] = []
  for _ in 0..<12 { audio += sineSamples(seconds: 1) + silence(seconds: 9) }
  audio += sineSamples(seconds: 5)
  let result = try #require(run(&monitor, audio))
  #expect(result.0 == .maxDuration)
  #expect(abs(result.1 - 120) < 0.15)
}

@Test func silenceFromTheStartAlsoStopsAfterTheTimeout() throws {
  var monitor = CaptureAutoStopMonitor(policy: .standard)
  let result = try #require(run(&monitor, silence(seconds: 11)))
  #expect(result.0 == .silence)
  #expect(abs(result.1 - 10) < 0.15)
}

@Test func quietRoomNoiseCountsAsSilence() throws {
  var monitor = CaptureAutoStopMonitor(policy: .standard)
  let hiss = sineSamples(seconds: 11, amplitude: 0.001)
  #expect(try #require(run(&monitor, hiss)).0 == .silence)
}

@Test func theConstantsAreConfigurable() throws {
  var monitor = CaptureAutoStopMonitor(policy: CaptureRecordingPolicy(silenceTimeout: 2, maxDuration: 5))
  let result = try #require(run(&monitor, sineSamples(seconds: 10)))
  #expect(result.0 == .maxDuration)
  #expect(abs(result.1 - 5) < 0.15)
}

@Test func theLevelIsReportedForTheMeter() {
  var monitor = CaptureAutoStopMonitor(policy: .standard)
  _ = monitor.observe(samples: sineSamples(seconds: 0.1), sampleRate: sampleRate)
  #expect(monitor.lastLevel > 0.2)
  _ = monitor.observe(samples: silence(seconds: 0.1), sampleRate: sampleRate)
  #expect(monitor.lastLevel == 0)
}

@Test func captureVaultFallsBackToTheLastUsedVault() {
  let available = ["/vaults/home", "/vaults/work"]
  #expect(CaptureVaultResolver.resolve(setting: "/vaults/work", lastUsed: "/vaults/home", available: available) == "/vaults/work")
  #expect(CaptureVaultResolver.resolve(setting: nil, lastUsed: "/vaults/home", available: available) == "/vaults/home")
  #expect(CaptureVaultResolver.resolve(setting: "/vaults/gone", lastUsed: "/vaults/home", available: available) == "/vaults/home")
  #expect(CaptureVaultResolver.resolve(setting: "/vaults/gone", lastUsed: "/vaults/also-gone", available: available) == "/vaults/home")
  #expect(CaptureVaultResolver.resolve(setting: nil, lastUsed: nil, available: []) == nil)
}

@Test func captureSettingsRoundTripThroughTheSharedDefaults() throws {
  let suite = "PoutineCaptureTests-\(UUID().uuidString)"
  let defaults = try #require(UserDefaults(suiteName: suite))
  defer { defaults.removePersistentDomain(forName: suite) }
  let store = CaptureSettingsStore(defaults: defaults)

  store.captureVaultRoot = "/vaults/work"
  store.lastUsedVaultRoot = "/vaults/home"
  store.context = CaptureContext(
    vaults: [CaptureVaultOption(root: "/vaults/home", name: "Home"), CaptureVaultOption(root: "/vaults/work", name: "Work")],
    projectsByVault: ["/vaults/home": [CaptureProjectOption(id: "project_house", name: "House")]]
  )

  let reread = CaptureSettingsStore(defaults: defaults)
  #expect(reread.captureVaultRoot == "/vaults/work")
  #expect(reread.lastUsedVaultRoot == "/vaults/home")
  #expect(reread.context.projects(forVault: "/vaults/home").map(\.name) == ["House"])
  #expect(reread.resolvedVaultRoot == "/vaults/work")
  reread.captureVaultRoot = nil
  #expect(reread.resolvedVaultRoot == "/vaults/home")
}
