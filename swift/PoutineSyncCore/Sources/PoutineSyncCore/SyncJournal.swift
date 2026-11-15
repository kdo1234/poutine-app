import Foundation
import PoutineFileProtection

public enum SyncPhase: String, Codable, CaseIterable, Sendable {
  case draftSaving
  case committing
  case headExchange
  case planning
  case bundleCreate
  case bundleSend
  case bundleReceive
  case bundleVerify
  case `import`
  case merge
  case conflictResolution
  case complete
}

public struct SyncJournalEntry: Codable, Sendable {
  public var id: String
  public var phase: SyncPhase
  public var startedAt: Date
  public var endedAt: Date?
  public var success: Bool?
  public var errorMessage: String?
  public var resumeHints: [String: String]?

  public init(id: String, phase: SyncPhase, startedAt: Date = Date(), resumeHints: [String: String]? = nil) {
    self.id = id
    self.phase = phase
    self.startedAt = startedAt
    self.resumeHints = resumeHints
  }
}

public struct SyncHealth: Codable, Sendable {
  public var lastSuccessfulSyncAt: Date?
  public var lastCommitAt: Date?
  public var pendingJournalSteps: [SyncPhase]
  public var pendingConflicts: Int
  public var staleLock: Bool

  public init(lastSuccessfulSyncAt: Date? = nil, lastCommitAt: Date? = nil, pendingJournalSteps: [SyncPhase] = [], pendingConflicts: Int = 0, staleLock: Bool = false) {
    self.lastSuccessfulSyncAt = lastSuccessfulSyncAt
    self.lastCommitAt = lastCommitAt
    self.pendingJournalSteps = pendingJournalSteps
    self.pendingConflicts = pendingConflicts
    self.staleLock = staleLock
  }
}

public actor SyncJournalManager {
  private let journalDirectory: URL
  private let encoder: JSONEncoder
  private let decoder: JSONDecoder

  public init(repoPath: URL) {
    journalDirectory = repoPath
      .appendingPathComponent(".poutine/sync/journal", isDirectory: true)
    encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    decoder = JSONDecoder()
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
  }

  public func start(phase: SyncPhase, resumeHints: [String: String]? = nil) throws -> SyncJournalEntry {
    try VaultRuntimeFolder.createDirectory(journalDirectory)
    let entry = SyncJournalEntry(id: UUID().uuidString, phase: phase, resumeHints: resumeHints)
    let url = entryURL(for: entry)
    let data = try encoder.encode(entry)
    try VaultFileAccess.replace(data, at: url)
    return entry
  }

  public func complete(entry: SyncJournalEntry, success: Bool, errorMessage: String? = nil) throws {
    var updated = entry
    updated.endedAt = Date()
    updated.success = success
    updated.errorMessage = errorMessage
    let url = entryURL(for: updated)
    let data = try encoder.encode(updated)
    try VaultFileAccess.replace(data, at: url)
  }

  public func pendingPhases() throws -> [SyncJournalEntry] {
    guard FileManager.default.fileExists(atPath: journalDirectory.path) else { return [] }
    let contents = try FileManager.default.contentsOfDirectory(at: journalDirectory, includingPropertiesForKeys: nil)
    return try contents.compactMap { url -> SyncJournalEntry? in
      guard url.pathExtension == "json" else { return nil }
      let data = try Data(contentsOf: url)
      let entry = try decoder.decode(SyncJournalEntry.self, from: data)
      return entry.endedAt == nil ? entry : nil
    }
  }

  public func computeHealth(pendingConflicts: Int = 0, staleLock: Bool = false) throws -> SyncHealth {
    let pending = try pendingPhases().map(\.phase)
    var lastSuccess: Date?
    var lastCommit: Date?
    if FileManager.default.fileExists(atPath: journalDirectory.path) {
      let contents = try FileManager.default.contentsOfDirectory(at: journalDirectory, includingPropertiesForKeys: nil)
      for url in contents {
        guard url.pathExtension == "json" else { continue }
        if let data = SurfacedSyncFailure.optional("sync.sync_journal.compute_health_3766", absentIfMissing: true, { try Data(contentsOf: url) }),
           let entry = SurfacedSyncFailure.optional("sync.sync_journal.compute_health_3817", { try decoder.decode(SyncJournalEntry.self, from: data) }),
           entry.success == true {
          let date = entry.endedAt ?? entry.startedAt
          if entry.phase == .complete { lastSuccess = max(lastSuccess, date) }
          if entry.phase == .committing { lastCommit = max(lastCommit, date) }
        }
      }
    }
    return SyncHealth(
      lastSuccessfulSyncAt: lastSuccess,
      lastCommitAt: lastCommit,
      pendingJournalSteps: pending,
      pendingConflicts: pendingConflicts,
      staleLock: staleLock
    )
  }

  public func pruneCompleted(keepRecent: Int = 20) throws {
    guard FileManager.default.fileExists(atPath: journalDirectory.path) else { return }
    let contents = try FileManager.default.contentsOfDirectory(at: journalDirectory, includingPropertiesForKeys: [.contentModificationDateKey])
    let completed = contents
      .filter { $0.pathExtension == "json" }
      .sorted {
        let d1 = (try? $0.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast // best-effort: a file with no modification date sorts as the oldest
        let d2 = (try? $1.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast // best-effort: a file with no modification date sorts as the oldest
        return d1 > d2
      }
    for url in completed.dropFirst(keepRecent) {
      try? FileManager.default.removeItem(at: url) // best-effort: an old journal file that is already gone needs no removal
    }
  }

  private func entryURL(for entry: SyncJournalEntry) -> URL {
    journalDirectory.appendingPathComponent("\(entry.phase.rawValue)_\(entry.id).json")
  }
}

private func max(_ a: Date?, _ b: Date) -> Date? {
  guard let a else { return b }
  return a > b ? a : b
}
