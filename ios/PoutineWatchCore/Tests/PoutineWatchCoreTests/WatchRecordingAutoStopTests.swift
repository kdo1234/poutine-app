import Foundation
import Testing
@testable import PoutineWatchCore

/// Feeds synthetic audio through the level meter in 100 ms windows (the
/// recorder's metering interval) and returns when/why the policy stopped.
private func run(_ samples: [Float], sampleRate: Double = 16000, policy: WatchRecordingAutoStop = WatchRecordingAutoStop()) -> (elapsed: TimeInterval, reason: WatchRecordingStopReason)? {
  var policy = policy
  let window = Int(sampleRate / 10)
  var start = 0
  while start < samples.count {
    let end = min(samples.count, start + window)
    let elapsed = Double(end) / sampleRate
    let level = AudioLevel.rmsDecibels(samples[start ..< end])
    if case .stop(let reason) = policy.observe(elapsed: elapsed, levelDecibels: level) {
      return (elapsed, reason)
    }
    start = end
  }
  return nil
}

private func speech(seconds: Double, sampleRate: Double = 16000) -> [Float] {
  (0 ..< Int(seconds * sampleRate)).map { Float(0.25 * sin(2 * .pi * 220 * Double($0) / sampleRate)) }
}

private func roomTone(seconds: Double, sampleRate: Double = 16000) -> [Float] {
  var generator = SystemRandomNumberGenerator()
  return (0 ..< Int(seconds * sampleRate)).map { _ in Float.random(in: -0.002 ... 0.002, using: &generator) }
}

@Test func defaultsMatchTheOwnerDecision() {
  #expect(WatchRecordingAutoStop.defaultSilenceTimeout == 10)
  #expect(WatchRecordingAutoStop.defaultMaxDuration == 120)
}

@Test func stopsTenSecondsAfterTheLastSpeech() throws {
  let result = try #require(run(speech(seconds: 3) + roomTone(seconds: 4) + speech(seconds: 2) + roomTone(seconds: 20)))
  #expect(result.reason == .silence)
  #expect(abs(result.elapsed - 19) < 0.15)
}

@Test func stopsAtTwoMinutesWhileSpeechContinues() throws {
  let result = try #require(run(speech(seconds: 150)))
  #expect(result.reason == .maxDuration)
  #expect(abs(result.elapsed - 120) < 0.15)
}

@Test func silenceFromTheStartAlsoStopsAfterTenSeconds() throws {
  let result = try #require(run(roomTone(seconds: 30)))
  #expect(result.reason == .silence)
  #expect(abs(result.elapsed - 10) < 0.15)
}

@Test func timeoutsAreConfigurable() throws {
  let policy = WatchRecordingAutoStop(silenceTimeout: 2, maxDuration: 5)
  let silence = try #require(run(speech(seconds: 1) + roomTone(seconds: 10), policy: policy))
  #expect(silence.reason == .silence)
  #expect(abs(silence.elapsed - 3) < 0.15)
  let max = try #require(run(speech(seconds: 10), policy: policy))
  #expect(max.reason == .maxDuration)
  #expect(abs(max.elapsed - 5) < 0.15)
}

@Test func levelMeterMatchesDecibelsFullScale() {
  #expect(AudioLevel.rmsDecibels([Float](repeating: 1, count: 100)[...]) == 0)
  #expect(abs(AudioLevel.rmsDecibels([Float](repeating: 0.1, count: 100)[...]) + 20) < 0.01)
  #expect(AudioLevel.rmsDecibels([Float](repeating: 0, count: 100)[...]) == AudioLevel.floorDecibels)
}
