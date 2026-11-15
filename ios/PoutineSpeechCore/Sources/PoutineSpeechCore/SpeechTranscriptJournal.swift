import Foundation
import Synchronization
import PoutineFileProtection

// Background-recording durability (E2). iOS may kill the app while it
// records in the background; the web view may be suspended at that moment,
// so finals it has not committed to the transcript yet would be lost. The
// native speech pipeline therefore appends every final segment to this
// journal as it arrives — durably (fsync), in the app container (never the
// vault), TEXT ONLY (never keep audio after transcription). On
// the next launch/resume the web layer recovers uncommitted segments into
// the transcript, keyed by recording id + segment index so recovery is
// idempotent, and acknowledges them, which removes them here.

/// One final, as journaled.
public struct SpeechJournalSegment: Codable, Equatable, Sendable {
  public var recordingId: String
  /// The transcript the recording belongs to.
  public var ownerId: String
  public var index: Int
  public var text: String
  /// Milliseconds since 1970.
  public var recordedAt: Double

  public init(recordingId: String, ownerId: String, index: Int, text: String, recordedAt: Double) {
    self.recordingId = recordingId
    self.ownerId = ownerId
    self.index = index
    self.text = text
    self.recordedAt = recordedAt
  }
}

public final class SpeechTranscriptJournal: Sendable {
  /// Journals nobody recovered within this time are dropped.
  public static let lifetime: TimeInterval = 7 * 24 * 60 * 60

  public let directory: URL
  // isolation: FileManager is not Sendable; every use holds `nextIndex`.
  nonisolated(unsafe) private let fileManager: FileManager
  /// Next index per recording (recovered from the file on first use).
  private let nextIndex = Mutex<[String: Int]>([:])

  public init(directory: URL, fileManager: FileManager = .default) {
    self.directory = directory
    self.fileManager = fileManager
  }

  /// The app container's journal directory (Application Support, not the vault).
  public static func defaultDirectory(fileManager: FileManager = .default) -> URL {
    let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? fileManager.temporaryDirectory
    return base.appendingPathComponent("PoutineSpeechJournal", isDirectory: true)
  }

  /// A file name that stays inside the journal directory whatever the id.
  public static func fileName(recordingId: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    let safe = String(recordingId.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" })
    return "\(safe.isEmpty ? "recording" : safe).jsonl"
  }

  /// Appends one final durably and returns its segment index.
  @discardableResult
  public func append(recordingId: String, ownerId: String, text: String, recordedAt: Date = Date()) throws -> Int {
    try nextIndex.withLock { nextIndex in
      try appendLocked(recordingId: recordingId, ownerId: ownerId, text: text, recordedAt: recordedAt, nextIndex: &nextIndex)
    }
  }

  private func appendLocked(recordingId: String, ownerId: String, text: String, recordedAt: Date, nextIndex: inout [String: Int]) throws -> Int {
    try ensureDirectory()
    let url = fileURL(recordingId)
    let index = nextIndex[recordingId] ?? ((readSegments(url).map(\.index).max() ?? -1) + 1)
    let segment = SpeechJournalSegment(recordingId: recordingId, ownerId: ownerId, index: index, text: text, recordedAt: recordedAt.timeIntervalSince1970 * 1_000)
    var line = try JSONEncoder().encode(segment)
    line.append(0x0A)
    if !fileManager.fileExists(atPath: url.path) {
      guard VaultFileAccess.createFile(atPath: url.path, contents: nil, attributes: VaultFileProtection.creationAttributes, fileManager: fileManager) else {
        throw CocoaError(.fileWriteUnknown)
      }
    }
    let handle = try FileHandle(forUpdating: url)
    defer { try? handle.close() } // best-effort: the write already finished or threw; closing the handle cannot change that
    let end = try handle.seekToEnd()
    if end > 0 {
      // A kill mid-write can leave a torn last line: start on a fresh line.
      try handle.seek(toOffset: end - 1)
      if try handle.read(upToCount: 1) != Data([0x0A]) { try handle.write(contentsOf: Data([0x0A])) }
      _ = try handle.seekToEnd()
    }
    try handle.write(contentsOf: line)
    try handle.synchronize()
    nextIndex[recordingId] = index + 1
    return index
  }

  /// Every journaled segment not yet acknowledged, oldest recording first.
  /// `excluding`: recordings still being recorded (in any window): their segments are not
  /// left over, and recovering them would put a live transcript into another window.
  public func pending(excluding live: Set<String> = []) -> [SpeechJournalSegment] {
    nextIndex.withLock { _ in pendingLocked(excluding: live) }
  }

  private func pendingLocked(excluding live: Set<String>) -> [SpeechJournalSegment] {
    // best-effort: a journal directory that cannot be listed has nothing to recover yet
    let files = (try? fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
    let recordings = files
      .filter { $0.pathExtension == "jsonl" }
      .map { readSegments($0).sorted { $0.index < $1.index } }
      .filter { !$0.isEmpty && !live.contains($0[0].recordingId) }
    return recordings
      .sorted { ($0.first?.recordedAt ?? 0) < ($1.first?.recordedAt ?? 0) }
      .flatMap(\.self)
  }

  /// Drops segments `0...throughIndex` of a recording (they are in the
  /// transcript now); removes the file once nothing is left.
  public func acknowledge(recordingId: String, throughIndex: Int) throws {
    try nextIndex.withLock { nextIndex in
      try acknowledgeLocked(recordingId: recordingId, throughIndex: throughIndex, nextIndex: &nextIndex)
    }
  }

  private func acknowledgeLocked(recordingId: String, throughIndex: Int, nextIndex: inout [String: Int]) throws {
    let url = fileURL(recordingId)
    guard fileManager.fileExists(atPath: url.path) else { return }
    let segments = readSegments(url)
    let remaining = segments.filter { $0.index > throughIndex }
    if let highest = segments.map(\.index).max() {
      nextIndex[recordingId] = max(nextIndex[recordingId] ?? 0, highest + 1)
    }
    if remaining.isEmpty {
      try fileManager.removeItem(at: url)
      return
    }
    let encoder = JSONEncoder()
    var data = Data()
    for segment in remaining {
      data.append(try encoder.encode(segment))
      data.append(0x0A)
    }
    try VaultFileAccess.replace(data, at: url)
    // Writable while the phone is locked after first unlock (background recording).
    try VaultFileProtection.apply(to: url, fileManager: fileManager)
  }

  /// Deletes journals untouched for longer than `lifetime`.
  public func prune(now: Date = Date(), lifetime: TimeInterval = SpeechTranscriptJournal.lifetime) {
    nextIndex.withLock { _ in pruneLocked(now: now, lifetime: lifetime) }
  }

  private func pruneLocked(now: Date, lifetime: TimeInterval) {
    // best-effort: prune is cleanup; a directory that cannot be listed is tried again next launch
    let files = (try? fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
    for file in files where file.pathExtension == "jsonl" {
      let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? now // best-effort: an unreadable date is kept, not deleted
      if now.timeIntervalSince(modified) > lifetime { try? fileManager.removeItem(at: file) } // best-effort: an old journal that cannot be removed is tried again next launch
    }
  }

  private func fileURL(_ recordingId: String) -> URL {
    directory.appendingPathComponent(Self.fileName(recordingId: recordingId))
  }

  private func ensureDirectory() throws {
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: VaultFileProtection.creationAttributes)
  }

  /// Undecodable (torn) lines are skipped. A missing or unreadable file is an empty recovery.
  private func readSegments(_ url: URL) -> [SpeechJournalSegment] {
    guard let data = try? Data(contentsOf: url) else { return [] } // best-effort: a missing or unreadable journal is an empty recovery
    let decoder = JSONDecoder()
    return data.split(separator: 0x0A).compactMap { try? decoder.decode(SpeechJournalSegment.self, from: Data($0)) } // best-effort: a torn journal line is skipped
  }
}
