import Foundation
import Synchronization

/// What holds the process's audio session.
public enum AudioSessionUse: String, Sendable {
  /// A dictation recording to a file (`PoutineSpeech.startRecording`).
  case recording
  /// A live transcript (`PoutineSpeech.startStreaming`).
  case streaming
  /// A quick capture (Action button, Control Center, Siri, the in-app capture button).
  case quickCapture
  /// Learn listening playback (`ListeningPlayerRuntime`, the process's one player).
  case playback

  /// Recording, streaming and quick capture take the microphone; playback does not.
  public var usesMicrophone: Bool { self != .playback }
}

public struct AudioSessionClaim: Sendable, Equatable {
  /// The claimant: a `PoutineSpeech` or `PoutineListeningPlayer` plugin instance (one per bridge,
  /// i.e. per window) or the process's quick-capture runtime.
  public let owner: UUID
  public let kind: AudioSessionUse
  /// The journaled recording a live transcript streams (`PoutineSpeech.startStreaming`'s
  /// `recordingId`): while it records, no window recovers its journal as left over.
  public let recordingId: String?

  public init(owner: UUID, kind: AudioSessionUse, recordingId: String? = nil) {
    self.owner = owner
    self.kind = kind
    self.recordingId = recordingId
  }
}

/// A recording start refused because another claimant records.
public struct MicrophoneBusyError: LocalizedError, Equatable, Sendable {
  /// The `CAPPluginCall.reject` code the web layer matches.
  public static let code = "MICROPHONE_BUSY"
  public let heldBy: AudioSessionUse

  public init(heldBy: AudioSessionUse) { self.heldBy = heldBy }

  public var errorDescription: String? {
    switch heldBy {
    case .recording, .streaming, .playback:
      return "The microphone is already recording in another Poutine window. Stop that recording first."
    case .quickCapture:
      return "A quick capture is recording. Stop it first."
    }
  }
}

/// A playback start refused because a recording holds the audio session.
public struct AudioSessionBusyError: LocalizedError, Equatable, Sendable {
  /// The `CAPPluginCall.reject` code the web layer matches.
  public static let code = "AUDIO_SESSION_BUSY"
  public let heldBy: AudioSessionUse

  public init(heldBy: AudioSessionUse) { self.heldBy = heldBy }

  public var errorDescription: String? {
    switch heldBy {
    case .quickCapture:
      return "A quick capture is recording. Listening starts once it stops."
    case .recording, .streaming, .playback:
      return "Poutine is recording. Stop the recording to listen."
    }
  }
}

/// The ONE owner of this process's audio session (APP-5): the microphone and playback. Every
/// iPad window has its own `PoutineSpeech` and `PoutineListeningPlayer` plugin instances, and
/// quick capture records with no window, but `AVAudioSession` exists once per process: two
/// users configuring, activating or deactivating it under each other cut each other off.
///
/// The rule, one holder at a time:
/// - A recording (dictation, live transcript, quick capture) is never stopped by anything else
///   that starts. While one records, another claimant's recording is refused with
///   `MicrophoneBusyError` (`MICROPHONE_BUSY`) and playback with `AudioSessionBusyError`
///   (`AUDIO_SESSION_BUSY`). The holder may claim again (a new session in the same window
///   replaces its own).
/// - Playback yields: a recording that starts takes the session from the player, which pauses
///   (as for a phone call; it does not resume by itself). Playback started in another window
///   takes the one player over: the process has one player and the newest window to start it
///   holds it.
/// - Only the holder (or anyone, when nobody holds it) deactivates the session.
///
/// Every change goes out through `events` to every live bridge, which tags it for its web view
/// (this window holds it / something else does).
public final class AudioSessionOwner: Sendable {
  public static let shared = AudioSessionOwner()

  /// The current holder after every change (nil = free).
  public let events = NativeEventFanout<AudioSessionClaim?>()

  private let holder = Mutex<AudioSessionClaim?>(nil)

  public init() {}

  public var current: AudioSessionClaim? {
    holder.withLock { $0 }
  }

  /// The journaled recordings being recorded now (in any window): never left over.
  public var liveRecordingIds: Set<String> {
    current.flatMap(\.recordingId).map { [$0] } ?? []
  }

  /// True when `owner` holds the session.
  public func holds(_ owner: UUID) -> Bool { current?.owner == owner }

  /// True when `owner` may deactivate the shared audio session: it holds it, or nobody does.
  public func mayDeactivateSession(_ owner: UUID) -> Bool {
    guard let current else { return true }
    return current.owner == owner
  }

  /// Take the session for `owner`, or throw `MicrophoneBusyError` (a recording refused) or
  /// `AudioSessionBusyError` (playback refused) when a recording of another claimant holds it.
  /// `configure` runs under the same lock, after the claim is allowed and before it is
  /// published, so a category change cannot land for a claimant who lost the race.
  public func claim(
    _ owner: UUID,
    kind: AudioSessionUse,
    recordingId: String? = nil,
    configure: (() throws -> Void)? = nil
  ) throws {
    let claim = AudioSessionClaim(owner: owner, kind: kind, recordingId: recordingId)
    let changed: Bool = try holder.withLock { holder in
      if let holder, holder.kind.usesMicrophone, holder.owner != owner || !kind.usesMicrophone {
        if kind.usesMicrophone { throw MicrophoneBusyError(heldBy: holder.kind) }
        throw AudioSessionBusyError(heldBy: holder.kind)
      }
      try configure?()
      let changed = holder != claim
      holder = claim
      return changed
    }
    if changed { events.publish(claim) }
  }

  /// Run `body` only while `owner` still holds the session, under the same lock as `claim`.
  /// `body` configures the session (its category). It does not start an engine.
  @discardableResult
  public func configureWhileHeld(by owner: UUID, _ body: () throws -> Void) rethrows -> Bool {
    try holder.withLock { holder in
      guard holder?.owner == owner else { return false }
      try body()
      return true
    }
  }

  /// `owner` is done with the session (no-op unless it holds it).
  public func release(_ owner: UUID) {
    let released: Bool = holder.withLock { holder in
      guard holder?.owner == owner else { return false }
      holder = nil
      return true
    }
    if released { events.publish(nil) }
  }
}
