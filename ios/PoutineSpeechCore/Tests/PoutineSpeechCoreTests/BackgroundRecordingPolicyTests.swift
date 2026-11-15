import Testing
@testable import PoutineSpeechCore

// Rule (E2): iOS keeps recording and transcribing in the
// background. Only an explicit Stop, an interruption that ends without
// resume, or low storage ends a recording; interruptions pause and resume.

@Test func backgroundingKeepsRecording() {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.action(for: .appDidEnterBackground, isPaused: false) == .none)
  #expect(policy.action(for: .appWillEnterForeground, isPaused: false) == .none)
}

@Test func interruptionPausesThenResumes() {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.action(for: .interruptionBegan, isPaused: false) == .pause(reason: .interruption))
  #expect(policy.action(for: .interruptionEnded(shouldResume: true), isPaused: true) == .resume)
}

@Test func interruptionEndingWithoutResumeStops() {
  let policy = BackgroundRecordingPolicy()
  let action = policy.action(for: .interruptionEnded(shouldResume: false), isPaused: true)
  #expect(action == .stop(reason: .interruptionNotResumed))
  #expect(SpeechStopReason.interruptionNotResumed.message.contains("another app"))
}

@Test func interruptionEndWhileNotPausedIsIgnored() {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.action(for: .interruptionEnded(shouldResume: true), isPaused: false) == .none)
}

@Test(arguments: [SpeechRouteChange.oldDeviceUnavailable, .newDeviceAvailable, .categoryChange])
func inputRouteChangesRestartTheEngine(change: SpeechRouteChange) {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.action(for: .routeChanged(change), isPaused: false) == .restartEngine)
}

@Test func routeChangeWhilePausedWaitsForResume() {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.action(for: .routeChanged(.oldDeviceUnavailable), isPaused: true) == .none)
}

@Test func otherRouteChangesAreIgnored() {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.action(for: .routeChanged(.other), isPaused: false) == .none)
}

@Test func mediaServicesResetRestartsTheEngine() {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.action(for: .mediaServicesReset, isPaused: false) == .restartEngine)
}

@Test func lowStorageStops() {
  let policy = BackgroundRecordingPolicy(minimumFreeBytes: 100)
  #expect(policy.action(for: .storageChecked(availableBytes: 99), isPaused: false) == .stop(reason: .lowStorage))
  #expect(policy.action(for: .storageChecked(availableBytes: 100), isPaused: false) == .none)
  #expect(SpeechStopReason.lowStorage.message.contains("storage"))
}

@Test func defaultLowStorageThresholdIsSane() {
  let policy = BackgroundRecordingPolicy()
  #expect(policy.minimumFreeBytes >= 50 * 1_024 * 1_024)
}
