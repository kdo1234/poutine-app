import Foundation
import PoutineFileProtection

/// How a recorded (file-based) dictation ended.
public enum RecordedAudioOutcome: String, Equatable, Sendable {
  /// A transcript was produced and handed back to be saved.
  case transcribed
  /// The recognizer heard nothing; there is nothing to retry.
  case noSpeech
  /// The user discarded the recording.
  case discarded
  /// Transcription failed (engine error, missing assets, …).
  case failed
}

public enum RecordedAudioDisposition: Equatable, Sendable {
  case delete
  /// Move to the temp retry directory (never the vault) until a retry
  /// succeeds or it expires.
  case keepForRetry
}

/// Rule (E2): never keep audio for any transcript,
/// anywhere in the app. Audio exists only in temp until its transcript is
/// saved, then it is deleted; it is never written to a vault or synced. A
/// failed transcription keeps the audio in temp for a retry.
/// Names a kept clip so one failure retries its own recording: the renderer's
/// retry id (the id the transcript's untranscribed-audio marker carries), the
/// transcript that owns it, and how it was being transcribed.
public struct RecordedRetryTag: Codable, Equatable, Sendable {
  public let retryId: String
  public let ownerId: String
  public let language: String?
  public let requireOnDevice: Bool

  public init(retryId: String, ownerId: String, language: String? = nil, requireOnDevice: Bool = false) {
    self.retryId = retryId
    self.ownerId = ownerId
    self.language = language
    self.requireOnDevice = requireOnDevice
  }
}

/// A clip kept after a failed transcription, found by its retry id.
public struct RetainedRecording: Equatable, Sendable {
  public let tag: RecordedRetryTag
  public let url: URL
  public let createdAt: Date
}

public enum RecordedAudioRetention {
  private struct Sidecar: Codable {
    let tag: RecordedRetryTag
    let createdAt: Date
  }

  private static let sidecarSuffix = ".retry.json"

  private static func sidecarURL(for clip: URL) -> URL {
    clip.deletingLastPathComponent().appendingPathComponent(clip.lastPathComponent + sidecarSuffix)
  }

  /// File-name prefix of every recording the speech plugin writes to temp.
  public static let recordingPrefix = "poutine-speech-"
  public static let retryDirectoryName = "poutine-speech-retry"
  /// Retry audio older than this is deleted on the next sweep.
  public static let retryLifetime: TimeInterval = 24 * 60 * 60

  public static func disposition(for outcome: RecordedAudioOutcome) -> RecordedAudioDisposition {
    outcome == .failed ? .keepForRetry : .delete
  }

  public static func retryDirectory(temporaryDirectory: URL = FileManager.default.temporaryDirectory) -> URL {
    temporaryDirectory.appendingPathComponent(retryDirectoryName, isDirectory: true)
  }

  public static func isExpired(createdAt: Date, now: Date = Date()) -> Bool {
    now.timeIntervalSince(createdAt) > retryLifetime
  }

  /// Applies the rule to a recorded file once its outcome is known: deleted
  /// after a transcript / no speech / discard; moved into the temp retry
  /// directory (never the vault) after a failure, but only with a retry tag:
  /// a clip nothing can name is never kept. Returns the kept URL.
  @discardableResult
  public static func finish(
    _ url: URL,
    outcome: RecordedAudioOutcome,
    tag: RecordedRetryTag? = nil,
    temporaryDirectory: URL = FileManager.default.temporaryDirectory
  ) -> URL? {
    let fileManager = FileManager.default
    switch disposition(for: outcome) {
    case .delete:
      try? fileManager.removeItem(at: url) // best-effort: temp recording cleanup; sweep retries a file that is still there
      try? fileManager.removeItem(at: sidecarURL(for: url)) // best-effort: a missing sidecar means an untagged clip
      return nil
    case .keepForRetry:
      let retryDir = retryDirectory(temporaryDirectory: temporaryDirectory)
      if url.deletingLastPathComponent().standardizedFileURL.path == retryDir.standardizedFileURL.path {
        return url
      }
      guard let tag else {
        try? fileManager.removeItem(at: url) // best-effort: an untagged clip cannot be retried, so it is not kept
        return nil
      }
      try? fileManager.createDirectory(at: retryDir, withIntermediateDirectories: true) // best-effort: the move below reports a missing retry directory
      let target = retryDir.appendingPathComponent(url.lastPathComponent)
      try? fileManager.removeItem(at: target) // best-effort: a leftover retry file is replaced by the move, or removed below
      do {
        try fileManager.moveItem(at: url, to: target)
        let sidecar = try JSONEncoder().encode(Sidecar(tag: tag, createdAt: Date()))
        try VaultFileAccess.replace(sidecar, at: sidecarURL(for: target))
        return target
      } catch {
        // Could not keep it for a retry: never leave it somewhere else.
        try? fileManager.removeItem(at: url) // best-effort: temp recording cleanup; sweep retries a file that is still there
        try? fileManager.removeItem(at: target) // best-effort: a clip without its sidecar cannot be retried
        return nil
      }
    }
  }

  /// Deletes the clip kept for `retryId` once its recovered text is saved (the
  /// renderer's discard). Returns whether a clip was there.
  @discardableResult
  public static func discard(retryId: String, temporaryDirectory: URL = FileManager.default.temporaryDirectory, now: Date = Date()) -> Bool {
    guard let kept = retained(retryId: retryId, temporaryDirectory: temporaryDirectory, now: now) else { return false }
    let fileManager = FileManager.default
    try? fileManager.removeItem(at: kept.url) // best-effort: temp retry audio; the sweep removes it by age
    try? fileManager.removeItem(at: sidecarURL(for: kept.url)) // best-effort: same
    return true
  }

  /// The unexpired clips kept for `ownerId`, oldest first.
  public static func retained(
    ownerId: String,
    temporaryDirectory: URL = FileManager.default.temporaryDirectory,
    now: Date = Date()
  ) -> [RetainedRecording] {
    allRetained(temporaryDirectory: temporaryDirectory, now: now)
      .filter { $0.tag.ownerId == ownerId }
      .sorted { $0.createdAt < $1.createdAt }
  }

  /// The clip kept for `retryId`, or nil when none is kept or it is past the
  /// one-day retention (an expired clip is deleted here).
  public static func retained(
    retryId: String,
    temporaryDirectory: URL = FileManager.default.temporaryDirectory,
    now: Date = Date()
  ) -> RetainedRecording? {
    allRetained(temporaryDirectory: temporaryDirectory, now: now).first { $0.tag.retryId == retryId }
  }

  /// Every sidecar in the retry directory with a live clip; expired ones (and
  /// their clips) are removed on the way.
  private static func allRetained(temporaryDirectory: URL, now: Date) -> [RetainedRecording] {
    let fileManager = FileManager.default
    let retryDir = retryDirectory(temporaryDirectory: temporaryDirectory)
    // best-effort: a missing retry directory has nothing kept
    let entries = (try? fileManager.contentsOfDirectory(at: retryDir, includingPropertiesForKeys: nil)) ?? []
    var found: [RetainedRecording] = []
    for sidecarFile in entries where sidecarFile.lastPathComponent.hasSuffix(sidecarSuffix) {
      let clip = retryDir.appendingPathComponent(String(sidecarFile.lastPathComponent.dropLast(sidecarSuffix.count)))
      // best-effort: an unreadable sidecar names no clip; the sweep removes it by age
      guard let data = try? Data(contentsOf: sidecarFile), let sidecar = try? JSONDecoder().decode(Sidecar.self, from: data) else { continue }
      if isExpired(createdAt: sidecar.createdAt, now: now) {
        try? fileManager.removeItem(at: clip) // best-effort: expired retry audio; the sweep retries it
        try? fileManager.removeItem(at: sidecarFile) // best-effort: same
        continue
      }
      if fileManager.fileExists(atPath: clip.path) { found.append(RetainedRecording(tag: sidecar.tag, url: clip, createdAt: sidecar.createdAt)) }
    }
    return found
  }

  /// Run when nothing is recording (plugin load): deletes recordings a crash
  /// or kill left in temp, and expired retry audio.
  public static func sweep(
    temporaryDirectory: URL = FileManager.default.temporaryDirectory,
    now: Date = Date(),
    creationDate: (URL) -> Date? = { url in
      (try? url.resourceValues(forKeys: [.creationDateKey]))?.creationDate // best-effort: nil counts as old below
    }
  ) {
    let fileManager = FileManager.default
    // best-effort: temp cleanup; a directory that cannot be listed is swept on the next launch
    let strays = (try? fileManager.contentsOfDirectory(at: temporaryDirectory, includingPropertiesForKeys: nil)) ?? []
    for url in strays where url.lastPathComponent.hasPrefix(recordingPrefix) && url.lastPathComponent != retryDirectoryName {
      try? fileManager.removeItem(at: url) // best-effort: temp recording cleanup; the next sweep retries it
    }
    let retryDir = retryDirectory(temporaryDirectory: temporaryDirectory)
    // best-effort: a missing retry directory has nothing to expire
    let retries = (try? fileManager.contentsOfDirectory(at: retryDir, includingPropertiesForKeys: [.creationDateKey])) ?? []
    for url in retries {
      let created = creationDate(url) ?? .distantPast // best-effort: an unreadable creation date counts as old, so the temp file is removed
      if isExpired(createdAt: created, now: now) {
        try? fileManager.removeItem(at: url) // best-effort: temp recording cleanup; the next sweep retries it
      }
    }
  }
}
