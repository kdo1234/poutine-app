import Foundation
import Synchronization
import PoutineFileProtection
import PoutineLogging

public enum WatchCaptureOutboxError: Error, Equatable, LocalizedError {
  case emptyText
  case emptyRecording
  case unknownCapture(String)

  public var errorDescription: String? {
    switch self {
    case .emptyText: "Add text first"
    case .emptyRecording: "Nothing was recorded"
    case .unknownCapture(let captureId): "Unknown capture \(captureId)"
    }
  }
}

/// The Watch's zero-loss capture outbox. Every capture is written here before
/// anything else happens (transfer, transcription, vault write): one folder
/// per capture holding `item.json` and, for voice, `audio.caf`. The manifest
/// is written *before* recording starts, so a kill mid-recording leaves a
/// `.recording` item whose audio `recoverInterruptedRecordings()` keeps.
///
/// Audio is never kept once it is safe elsewhere: the Watch deletes its copy
/// when the iPhone confirms the capture is in its own outbox, and the iPhone
/// deletes it once the transcript is saved.
///
/// Files use `completeUntilFirstUserAuthentication`, so captures work while
/// the Watch is locked (after the first unlock since boot).
public final class WatchCaptureOutbox: Sendable {
  private static let logger = PoutineNativeLogger(category: "watch-outbox")
  public static let audioFileName = "audio.caf"
  static let manifestFileName = "item.json"
  /// Captures that reached Poutine drop off the Watch list after this long.
  public static let inPoutineRetention: TimeInterval = 24 * 60 * 60

  public let root: URL
  private let now: @Sendable () -> Date
  private let lock = Mutex(())

  public init(root: URL, now: @escaping @Sendable () -> Date = { Date() }) {
    self.root = root
    self.now = now
  }

  /// `<Application Support>/WatchCaptureOutbox` — the Watch app's own container.
  public static func defaultRoot() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("WatchCaptureOutbox", isDirectory: true)
  }

  // MARK: Writing captures

  /// Creates the capture folder and a `.recording` manifest, and returns where the recorder must write.
  public func beginRecording(captureId: String, createdAt: Date) throws -> (item: WatchCaptureItem, audioURL: URL) {
    try locked {
      let item = WatchCaptureItem(
        captureId: captureId,
        createdAt: createdAt,
        mode: .voice,
        audioFileName: Self.audioFileName,
        status: .recording,
        updatedAt: now()
      )
      try writeManifest(item)
      return (item, folder(for: captureId).appendingPathComponent(Self.audioFileName))
    }
  }

  /// Marks a finished recording `.saved`. Throws `.emptyRecording` (and removes it) when no audio was written.
  public func finishRecording(captureId: String, durationSeconds: Double, stopReason: WatchRecordingStopReason) throws -> WatchCaptureItem {
    try locked {
      guard var item = readManifest(captureId: captureId) else { throw WatchCaptureOutboxError.unknownCapture(captureId) }
      let audioURL = folder(for: captureId).appendingPathComponent(Self.audioFileName)
      guard Self.hasAudio(at: audioURL) else {
        _ = attempt("watch.outbox.drop_empty", { try FileManager.default.removeItem(at: folder(for: captureId)) })
        throw WatchCaptureOutboxError.emptyRecording
      }
      try VaultFileProtection.apply(to: audioURL)
      item.durationSeconds = durationSeconds
      item.stopReason = stopReason
      item.status = .saved
      item.updatedAt = now()
      try writeManifest(item)
      return item
    }
  }

  /// Drops a recording the user cancelled (its audio included).
  public func discardRecording(captureId: String) {
    locked { _ = attempt("watch.outbox.discard", { try FileManager.default.removeItem(at: folder(for: captureId)) }) }
  }

  /// Saves a typed / Scribbled / watchOS-dictated capture.
  public func saveText(_ text: String, captureId: String, createdAt: Date) throws -> WatchCaptureItem {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { throw WatchCaptureOutboxError.emptyText }
    return try locked {
      let item = WatchCaptureItem(captureId: captureId, createdAt: createdAt, mode: .text, text: trimmed, status: .saved, updatedAt: now())
      try writeManifest(item)
      return item
    }
  }

  /// Run at launch before recording: turns captures a kill interrupted into
  /// `.saved` ones (repairing their audio) and drops ones with no audio.
  @discardableResult
  public func recoverInterruptedRecordings() -> [WatchCaptureItem] {
    locked {
      var recovered: [WatchCaptureItem] = []
      for var item in allManifests() where item.status == .recording {
        let audioURL = folder(for: item.captureId).appendingPathComponent(Self.audioFileName)
        guard Self.hasAudio(at: audioURL) else {
          _ = attempt("watch.outbox.drop_interrupted", { try FileManager.default.removeItem(at: folder(for: item.captureId)) })
          continue
        }
        let audio: CAFRecovery.Recovered
        do {
          audio = try CAFRecovery.recover(audioURL)
        } catch {
          Self.logger.exception("watch.outbox.recover_audio", error)
          continue
        }
        guard audio.frames > 0 else {
          _ = attempt("watch.outbox.drop_empty_frames", { try FileManager.default.removeItem(at: folder(for: item.captureId)) })
          continue
        }
        item.durationSeconds = audio.durationSeconds
        item.stopReason = .interrupted
        item.status = .saved
        item.updatedAt = now()
        if attempt("watch.outbox.write_recovered", { try writeManifest(item) }) != nil { recovered.append(item) }
      }
      return recovered
    }
  }

  // MARK: Transfer state

  public func markSending(captureId: String) {
    update(captureId) { item in
      item.status = .sending
      item.lastError = nil
    }
  }

  public func markDelivered(captureId: String) {
    update(captureId) { item in
      guard item.status == .sending || item.status == .saved else { return }
      item.status = .delivered
    }
  }

  /// A transfer failed: back to `.saved` so the next flush retries it.
  public func markTransferFailed(captureId: String, error: String) {
    update(captureId) { item in
      guard item.status == .sending || item.status == .delivered else { return }
      item.status = .saved
      item.lastError = error
    }
  }

  /// The user asked to retry a capture the iPhone rejected.
  public func retry(captureId: String) {
    update(captureId) { item in
      guard item.status == .failed else { return }
      item.status = .saved
    }
  }

  /// Applies the iPhone's receipt. Idempotent; never moves a capture backwards.
  public func apply(_ ack: WatchCaptureAck) {
    update(ack.captureId) { item in
      switch ack.stage {
      case .received:
        guard item.status != .inPoutine else { return }
        item.status = .sent
        item.lastError = nil
        deleteAudio(of: &item)
      case .inPoutine:
        item.status = .inPoutine
        item.lastError = nil
        item.title = ack.title ?? item.title
        deleteAudio(of: &item)
      case .failed:
        guard item.status != .inPoutine, item.status != .sent else { return }
        item.status = .failed
        item.lastError = ack.error
      }
    }
  }

  /// Drops captures that have been in Poutine for longer than `inPoutineRetention`.
  public func prune() {
    locked {
      let cutoff = now().addingTimeInterval(-Self.inPoutineRetention)
      for item in allManifests() where item.status == .inPoutine && item.updatedAt < cutoff {
        _ = attempt("watch.outbox.prune", { try FileManager.default.removeItem(at: folder(for: item.captureId)) })
      }
    }
  }

  // MARK: Reading

  /// Every capture, newest first.
  public func items() -> [WatchCaptureItem] {
    locked { allManifests().sorted { $0.createdAt > $1.createdAt } }
  }

  public func item(captureId: String) -> WatchCaptureItem? {
    locked { readManifest(captureId: captureId) }
  }

  public func audioURL(for item: WatchCaptureItem) -> URL? {
    guard let name = item.audioFileName else { return nil }
    let url = folder(for: item.captureId).appendingPathComponent(name)
    return FileManager.default.fileExists(atPath: url.path) ? url : nil
  }

  // MARK: Private

  private func update(_ captureId: String, _ change: (inout WatchCaptureItem) -> Void) {
    locked {
      guard var item = readManifest(captureId: captureId) else { return }
      let before = item
      change(&item)
      guard item != before else { return }
      item.updatedAt = now()
      _ = attempt("watch.outbox.write_manifest", { try writeManifest(item) })
    }
  }

  private func deleteAudio(of item: inout WatchCaptureItem) {
    guard let name = item.audioFileName else { return }
    _ = attempt("watch.outbox.delete_audio", { try FileManager.default.removeItem(at: folder(for: item.captureId).appendingPathComponent(name)) })
    item.audioFileName = nil
  }

  private func folder(for captureId: String) -> URL {
    root.appendingPathComponent(Self.safeFolderName(captureId), isDirectory: true)
  }

  static func safeFolderName(_ captureId: String) -> String {
    String(captureId.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" })
  }

  private func writeManifest(_ item: WatchCaptureItem) throws {
    let folder = folder(for: item.captureId)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try VaultFileProtection.apply(to: root)
    try VaultFileProtection.apply(to: folder)
    let data = try JSONEncoder().encode(item)
    try VaultFileAccess.replace(data, at: folder.appendingPathComponent(Self.manifestFileName), options: VaultFileProtection.atomicWriteOptions)
  }

  private func readManifest(captureId: String) -> WatchCaptureItem? {
    let url = folder(for: captureId).appendingPathComponent(Self.manifestFileName)
    guard let data = attempt("watch.outbox.read_manifest", { try Data(contentsOf: url) }) else { return nil }
    return attempt("watch.outbox.decode_manifest", { try JSONDecoder().decode(WatchCaptureItem.self, from: data) })
  }

  private func allManifests() -> [WatchCaptureItem] {
    let folders = attempt("watch.outbox.list", { try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) }) ?? []
    return folders.compactMap { folder in
      guard let data = attempt("watch.outbox.read_manifest", { try Data(contentsOf: folder.appendingPathComponent(Self.manifestFileName)) }) else { return nil }
      return attempt("watch.outbox.decode_manifest", { try JSONDecoder().decode(WatchCaptureItem.self, from: data) })
    }
  }

  private static func hasAudio(at url: URL) -> Bool {
    let size: Int
    do {
      size = (try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.intValue ?? 0
    } catch {
      if !isMissing(error) { logger.exception("watch.outbox.audio_stat", error) }
      size = 0
    }
    // More than a bare CAF header (caff + desc + data chunk headers).
    return size > 72
  }

  private func attempt<T>(_ event: String, _ body: () throws -> T) -> T? {
    do { return try body() } catch {
      if !Self.isMissing(error) { Self.logger.exception(event, error) }
      return nil
    }
  }

  private static func isMissing(_ error: Error) -> Bool {
    let ns = error as NSError
    return ns.domain == NSCocoaErrorDomain && (ns.code == CocoaError.fileNoSuchFile.rawValue || ns.code == CocoaError.fileReadNoSuchFile.rawValue)
      || ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOENT)
  }

  private func locked<T>(_ body: () throws -> T) rethrows -> T {
    try lock.withLock { _ in try body() }
  }
}
