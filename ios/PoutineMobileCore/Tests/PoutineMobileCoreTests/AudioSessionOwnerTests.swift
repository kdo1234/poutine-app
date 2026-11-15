import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore

/// The process's one audio session behind several iPad windows (each with its own
/// `PoutineSpeech` and `PoutineListeningPlayer` plugin instances) and the quick-capture runtime
/// (APP-5): one holder; a recording is never cut off; playback yields to a recording.
@Suite struct AudioSessionOwnerSuite {

  @Test func aSecondWindowsRecordingIsRefusedWhileTheFirstRecords() throws {
    let owner = AudioSessionOwner()
    let (windowA, windowB) = (UUID(), UUID())
    try owner.claim(windowA, kind: .streaming)
    #expect(throws: MicrophoneBusyError(heldBy: .streaming)) { try owner.claim(windowB, kind: .recording) }
    // The refused start changed nothing: A still holds it, and B may not touch the session.
    #expect(owner.current == AudioSessionClaim(owner: windowA, kind: .streaming))
    #expect(owner.mayDeactivateSession(windowB) == false)
    #expect(owner.mayDeactivateSession(windowA))
    // B's stop is a no-op for the session; A's release frees it for B.
    owner.release(windowB)
    #expect(owner.holds(windowA))
    owner.release(windowA)
    #expect(owner.current == nil)
    #expect(owner.mayDeactivateSession(windowB))
    try owner.claim(windowB, kind: .recording)
    #expect(owner.holds(windowB))
  }

  /// Finding: another window recovered a recording's transcript journal while it was still
  /// recording. The live recording is the one the owner holds, whichever window streams it.
  @Test func theRecordingBeingStreamedIsLiveForEveryWindowUntilItStops() throws {
    let owner = AudioSessionOwner()
    let window = UUID()
    #expect(owner.liveRecordingIds.isEmpty)
    try owner.claim(window, kind: .streaming, recordingId: "rec-1")
    #expect(owner.liveRecordingIds == ["rec-1"])
    owner.release(window)
    #expect(owner.liveRecordingIds.isEmpty)
    try owner.claim(window, kind: .recording)
    #expect(owner.liveRecordingIds.isEmpty)
  }

  @Test func theHolderMayStartANewRecordingInItsOwnWindow() throws {
    let owner = AudioSessionOwner()
    let window = UUID()
    try owner.claim(window, kind: .recording)
    try owner.claim(window, kind: .streaming)
    #expect(owner.current?.kind == .streaming)
  }

  @Test func aQuickCaptureAndADictationShareOneMicrophone() throws {
    let owner = AudioSessionOwner()
    let (quickCapture, window) = (UUID(), UUID())
    try owner.claim(quickCapture, kind: .quickCapture)
    let error = #expect(throws: MicrophoneBusyError.self) { try owner.claim(window, kind: .streaming) }
    #expect(error?.errorDescription?.contains("quick capture") == true)
    #expect(MicrophoneBusyError.code == "MICROPHONE_BUSY")
  }

  @Test func playbackIsRefusedWhileAnyRecordingHoldsTheSession() throws {
    let owner = AudioSessionOwner()
    let (speechA, playerA, playerB) = (UUID(), UUID(), UUID())
    try owner.claim(speechA, kind: .recording)
    // Neither this window's player nor another window's may cut the recording off.
    #expect(throws: AudioSessionBusyError(heldBy: .recording)) { try owner.claim(playerA, kind: .playback) }
    #expect(throws: AudioSessionBusyError(heldBy: .recording)) { try owner.claim(playerB, kind: .playback) }
    #expect(owner.current == AudioSessionClaim(owner: speechA, kind: .recording))
    #expect(owner.mayDeactivateSession(playerA) == false)
    #expect(AudioSessionBusyError.code == "AUDIO_SESSION_BUSY")
    let quick = AudioSessionOwner()
    try quick.claim(UUID(), kind: .quickCapture)
    let error = #expect(throws: AudioSessionBusyError.self) { try quick.claim(playerA, kind: .playback) }
    #expect(error?.heldBy == .quickCapture)
    // Once the recording stops, the player may start.
    owner.release(speechA)
    try owner.claim(playerA, kind: .playback)
    #expect(owner.holds(playerA))
  }

  @Test func aRecordingTakesTheSessionFromPlayback() throws {
    let owner = AudioSessionOwner()
    let (player, speech) = (UUID(), UUID())
    let seen = Changes()
    owner.events.subscribe { seen.append($0) }
    try owner.claim(player, kind: .playback)
    try owner.claim(speech, kind: .recording)
    // The player hears it lost the session (it pauses) and may no longer deactivate it.
    #expect(seen.values == [AudioSessionClaim(owner: player, kind: .playback), AudioSessionClaim(owner: speech, kind: .recording)])
    #expect(owner.mayDeactivateSession(player) == false)
    // Its stop releases nothing of the recording's.
    owner.release(player)
    #expect(owner.holds(speech))
  }

  /// A streaming start awaits the engine, and stop completes immediately while no segment is
  /// finalizing (`stopCanComplete`). The start must not configure afterwards, and must not
  /// release whoever claimed next.
  @Test func aStreamingClaimReleasedWhileStartingDoesNotStillHold() throws {
    let owner = AudioSessionOwner()
    let (speech, quickCapture) = (UUID(), UUID())
    try owner.claim(speech, kind: .streaming)
    owner.release(speech)
    #expect(owner.holds(speech) == false)
    try owner.claim(quickCapture, kind: .quickCapture)
    owner.release(speech)
    #expect(owner.holds(quickCapture))
    #expect(owner.current?.kind == .quickCapture)
  }

  /// Playback yields to quick capture. The player may not configure the session once it has
  /// lost the claim (quick capture sets `.playAndRecord` off the main actor; the player's
  /// loss handler only pauses).
  @Test func aQuickCaptureClaimKeepsItsCategoryWhenPlaybackConfiguresLate() throws {
    let owner = AudioSessionOwner()
    let (player, quickCapture) = (UUID(), UUID())
    var category = "unset"
    try owner.claim(player, kind: .playback)
    #expect(try owner.configureWhileHeld(by: player) { category = "playback" })
    try owner.claim(quickCapture, kind: .quickCapture) { category = "playAndRecord" }
    #expect(try owner.configureWhileHeld(by: player) { category = "playback" } == false)
    #expect(category == "playAndRecord")
    #expect(owner.holds(quickCapture))
  }

  @Test func playbackThatLostTheClaimToQuickCaptureDoesNotStillHold() throws {
    let owner = AudioSessionOwner()
    let (player, quickCapture) = (UUID(), UUID())
    try owner.claim(player, kind: .playback)
    try owner.claim(quickCapture, kind: .quickCapture)
    #expect(owner.holds(player) == false)
    #expect(owner.holds(quickCapture))
    owner.release(player)
    #expect(owner.holds(quickCapture))
  }

  @Test func playbackStartedInAnotherWindowTakesThePlayerOver() throws {
    let owner = AudioSessionOwner()
    let (playerA, playerB) = (UUID(), UUID())
    try owner.claim(playerA, kind: .playback)
    try owner.claim(playerB, kind: .playback)
    #expect(owner.current == AudioSessionClaim(owner: playerB, kind: .playback))
    #expect(owner.mayDeactivateSession(playerA) == false)
    owner.release(playerA)
    #expect(owner.holds(playerB))
  }

  @Test func everyWindowHearsEveryChange() throws {
    let owner = AudioSessionOwner()
    let (windowA, windowB) = (UUID(), UUID())
    let seenByA = Changes()
    let seenByB = Changes()
    owner.events.subscribe { seenByA.append($0) }
    owner.events.subscribe { seenByB.append($0) }
    try owner.claim(windowA, kind: .recording)
    try owner.claim(windowA, kind: .recording) // unchanged: not re-announced
    _ = try? owner.claim(windowB, kind: .streaming) // refused: nothing changed
    _ = try? owner.claim(windowB, kind: .playback) // refused: nothing changed
    owner.release(windowA)
    try owner.claim(windowB, kind: .playback)
    let expected: [AudioSessionClaim?] = [AudioSessionClaim(owner: windowA, kind: .recording), nil, AudioSessionClaim(owner: windowB, kind: .playback)]
    #expect(seenByA.values == expected)
    #expect(seenByB.values == expected)
  }
}

private final class Changes: Sendable {
  private struct State {
    var stored: [AudioSessionClaim?] = []
  }
  private let state = Mutex(State())
  func append(_ value: AudioSessionClaim?) { state.withLock { s in s.stored.append(value) } }
  var values: [AudioSessionClaim?] { state.withLock { s in s.stored } }
}
