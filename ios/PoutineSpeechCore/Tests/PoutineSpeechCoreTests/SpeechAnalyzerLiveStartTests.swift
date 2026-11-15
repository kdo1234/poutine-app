import Foundation
import os
import Testing
@testable import PoutineSpeechCore

@Test @MainActor func needsDownloadRejectsStartStreamingBeforeSessionStart() async {
  let gate = SpeechAnalyzerLiveStart()
  var sessionStarted = false
  var engineStarted = false
  do {
    try await gate.startStreaming(
      assetState: { .needsDownload },
      sessionStart: { sessionStarted = true },
      engineStart: { engineStarted = true },
      sessionCancel: {}
    )
    Issue.record("expected a download rejection")
  } catch SpeechAnalyzerLiveStartError.assetsNotReady(let reason) {
    #expect(reason.localizedCaseInsensitiveContains("download") || reason.localizedCaseInsensitiveContains("consent"))
  } catch {
    Issue.record("unexpected \(error)")
  }
  #expect(!sessionStarted)
  #expect(!engineStarted)
}

@Test @MainActor func stopBeforeSessionStartReturnsDoesNotStartTheEngine() async {
  let gate = SpeechAnalyzerLiveStart()
  let entered = OnceSignal()
  let release = OnceSignal()
  var sessionStarted = false
  var engineStarted = false
  let task = Task { @MainActor in
    try await gate.startStreaming(
      assetState: { .installed },
      sessionStart: {
        sessionStarted = true
        entered.fire()
        await release.wait()
      },
      engineStart: { engineStarted = true },
      sessionCancel: {}
    )
  }
  await entered.wait()
  gate.stop()
  release.fire()
  do {
    try await task.value
    Issue.record("expected cancel")
  } catch SpeechAnalyzerLiveStartError.cancelled {
    #expect(sessionStarted)
    #expect(!engineStarted)
  } catch {
    Issue.record("unexpected \(error)")
  }
}

@Test @MainActor func stopBeforeSessionStartDoesNotCallSessionStart() async {
  let gate = SpeechAnalyzerLiveStart()
  let entered = OnceSignal()
  let release = OnceSignal()
  var sessionStarted = false
  let task = Task { @MainActor in
    try await gate.startStreaming(
      assetState: {
        entered.fire()
        await release.wait()
        return .installed
      },
      sessionStart: { sessionStarted = true },
      engineStart: {},
      sessionCancel: {}
    )
  }
  await entered.wait()
  gate.stop()
  release.fire()
  do {
    try await task.value
    Issue.record("expected cancel")
  } catch SpeechAnalyzerLiveStartError.cancelled {
    #expect(!sessionStarted)
  } catch {
    Issue.record("unexpected \(error)")
  }
}

@Test func needsDownloadDoesNotSelectSpeechAnalyzer() {
  let input = SpeechEngineSelectionInput(
    analyzerAvailable: true,
    analyzerLocaleSupported: true,
    sfSpeechAvailable: true,
    sfSpeechSupportsOnDevice: true,
    requireOnDevice: true,
    analyzerAssetReadiness: .needsDownload
  )
  guard case .unavailable(let reason) = selectSpeechEngine(input) else {
    Issue.record("expected unavailable, got \(selectSpeechEngine(input))")
    return
  }
  #expect(reason.localizedCaseInsensitiveContains("download") || reason.localizedCaseInsensitiveContains("consent"))
  let downloading = SpeechEngineSelectionInput(
    analyzerAvailable: true,
    analyzerLocaleSupported: true,
    sfSpeechAvailable: true,
    sfSpeechSupportsOnDevice: true,
    requireOnDevice: true,
    analyzerAssetReadiness: .downloading
  )
  #expect(selectSpeechEngine(downloading) != .speechAnalyzer)
  #expect(selectSpeechEngine(downloading) != .sfSpeech)
}

@Test func suspendedFinishLeavesTheSessionThatStartedAndResolvedRunning() async {
  let firstSession = UUID()
  let secondSession = UUID()
  let finishEntered = OnceSignal()
  let resumeFinish = OnceSignal()
  let finishing = Task {
    await boundedSpeechAnalyzerFinish(timeoutNanoseconds: 5_000_000_000) {
      finishEntered.fire()
      await resumeFinish.wait()
    }
  }
  await finishEntered.wait()
  #expect(speechAnalyzerStartDecision(engineStarted: true, generationStillCurrent: true) == .resolveStarted)
  let releaseSecondEngine = speechAnalyzerFinishShouldRelease(
    capturedSessionId: firstSession,
    currentSessionId: secondSession,
    capturedEngineIsCurrent: false
  )
  resumeFinish.fire()
  await finishing.value
  #expect(!releaseSecondEngine)
}

@Test func startCancelledDuringSessionStartDoesNotResolveStarted() async {
  #expect(speechAnalyzerStartDecision(engineStarted: false, generationStillCurrent: true) == .rejectCancelled)
  #expect(speechAnalyzerStartDecision(engineStarted: true, generationStillCurrent: false) == .rejectCancelled)
  let gate = SpeechAnalyzerLiveStart()
  let entered = OnceSignal()
  let release = OnceSignal()
  let task = Task { @MainActor in
    try await gate.startStreaming(
      assetState: { .installed },
      sessionStart: {
        entered.fire()
        await release.wait()
      },
      engineStart: {},
      sessionCancel: {}
    )
  }
  await entered.wait()
  gate.stop()
  release.fire()
  do {
    try await task.value
    Issue.record("expected cancel")
  } catch SpeechAnalyzerLiveStartError.cancelled {
    #expect(speechAnalyzerStartDecision(engineStarted: false, generationStillCurrent: false) == .rejectCancelled)
  } catch {
    Issue.record("unexpected \(error)")
  }
}

@Test func boundedFinishReturnsWhileSessionFinishIsStillSuspended() async {
  let started = Date()
  await boundedSpeechAnalyzerFinish(timeoutNanoseconds: 50_000_000) {
    try? await Task.sleep(nanoseconds: 5_000_000_000)
  }
  #expect(Date().timeIntervalSince(started) < 1)
}

private final class OnceSignal: Sendable {
  private struct State {
    var continuation: CheckedContinuation<Void, Never>?
    var fired = false
  }

  // isolation: CheckedContinuation is not Sendable; resume runs after `state` is released.
  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  func wait() async {
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      let resumeNow = state.withLockUnchecked { fields -> Bool in
        if fields.fired { return true }
        fields.continuation = cont
        return false
      }
      if resumeNow { cont.resume() }
    }
  }

  func fire() {
    let continuation = state.withLockUnchecked { fields -> CheckedContinuation<Void, Never>? in
      fields.fired = true
      let continuation = fields.continuation
      fields.continuation = nil
      return continuation
    }
    continuation?.resume()
  }
}
