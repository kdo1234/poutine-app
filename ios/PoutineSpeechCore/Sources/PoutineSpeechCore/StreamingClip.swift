#if canImport(AVFoundation) // Apple audio buffers and files
import AVFoundation
import Foundation
import os

/// The audio of one streaming recording, written beside the stream (no second
/// recording) so a failed transcription can be retried. It lives in temp only:
/// deleted when the recording went well, kept in the retry directory under its
/// retry tag when it did not (`RecordedAudioRetention`).
public final class StreamingClip: Sendable {
  /// A recording that heard nothing for this long counts as failed, not as silence.
  public static let minimumFailedSeconds: Double = 2

  private struct State {
    var file: AVAudioFile?
    var frames: AVAudioFramePosition = 0
    var writeFailed = false
  }

  private let state: OSAllocatedUnfairLock<State>
  private let temporaryDirectory: URL
  private let tag: RecordedRetryTag
  private let url: URL
  private let sampleRate: Double

  /// Nil when the file cannot be created: the recording then simply keeps no clip.
  public init?(format: AVAudioFormat, tag: RecordedRetryTag, temporaryDirectory: URL = FileManager.default.temporaryDirectory) {
    self.tag = tag
    self.temporaryDirectory = temporaryDirectory
    let url = temporaryDirectory.appendingPathComponent("\(RecordedAudioRetention.recordingPrefix)\(UUID().uuidString).caf")
    guard let file = try? AVAudioFile(forWriting: url, settings: format.settings) else { return nil } // best-effort: no clip is kept when the file cannot be created
    self.url = url
    self.sampleRate = format.sampleRate
    self.state = OSAllocatedUnfairLock(uncheckedState: State(file: file)) // AVAudioFile is only touched under this lock
  }

  /// Called from the audio tap.
  public func append(_ buffer: AVAudioPCMBuffer) {
    state.withLockUnchecked { state in
      guard let file = state.file, !state.writeFailed else { return }
      do {
        try file.write(from: buffer)
        state.frames += AVAudioFramePosition(buffer.frameLength)
      } catch {
        state.writeFailed = true // a clip with a hole is not kept
      }
    }
  }

  /// Whether the recording counts as failed: the stream stopped on an error, or it
  /// produced no finished sentence although it heard audio for a while.
  public static func isFailure(hadFatalError: Bool, finalCount: Int, seconds: Double) -> Bool {
    hadFatalError || (finalCount == 0 && seconds >= minimumFailedSeconds)
  }

  /// Closes the file and applies the retention rule: a good recording is deleted; a failed
  /// one moves to the retry directory under its tag. Returns the kept URL.
  @discardableResult
  public func finish(hadFatalError: Bool, finalCount: Int) -> URL? {
    let (frames, writeFailed) = state.withLockUnchecked { state -> (AVAudioFramePosition, Bool) in
      state.file = nil // closes the file
      return (state.frames, state.writeFailed)
    }
    let seconds = sampleRate > 0 ? Double(frames) / sampleRate : 0
    let failed = Self.isFailure(hadFatalError: hadFatalError, finalCount: finalCount, seconds: seconds) && !writeFailed
    return RecordedAudioRetention.finish(url, outcome: failed ? .failed : .transcribed, tag: failed ? tag : nil, temporaryDirectory: temporaryDirectory)
  }
}
#endif
