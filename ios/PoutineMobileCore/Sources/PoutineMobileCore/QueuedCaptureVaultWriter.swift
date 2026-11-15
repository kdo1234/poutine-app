import Foundation
import PoutineCapture
import PoutineSyncCore

/// The app's capture writer: everything one processed capture writes or removes is ONE job of
/// the vault's write queue (STORE-9), reported to the web view as an `external` change, so a
/// capture never spans two commits. Its rules (create-only, Inbox only when missing, Make
/// note's compare-before-write) are checked against the files inside that job (READ-3).
/// Out-of-process capture surfaces (Share and Safari extensions, widgets, the Watch) never
/// write the vault: they write the capture outbox in the App Group container, which the app
/// drains through this writer (`QuickCaptureRuntime`: launch, foreground, unlock, Darwin ping).
public struct QueuedCaptureVaultWriter: CaptureVaultWriting {
  public typealias Referrers = @Sendable (_ root: URL, _ ids: [String]) async -> [String]?

  public let root: URL
  private let referrerLookup: Referrers
  private let device: String

  /// `referrers`: the objects referencing ids, from the device index (nil: unknown, READ-2).
  public init(root: URL, device: String = "This device", referrers: @escaping Referrers = { _, _ in nil }) {
    self.root = root
    self.device = device
    self.referrerLookup = referrers
  }

  public var rootPath: String { root.path }

  private var queue: VaultWriteQueue { .forVault(root) }

  public func apply(_ change: CaptureVaultChange) async throws -> CaptureVaultChangeOutcome {
    let device = device
    return try await queue.perform(.batch, source: .external) { session in
      let decision = try CaptureVaultChangeDecision.decide(change) { path in try Self.read(path, in: session) }
      switch decision {
      case .refuse(.clash(let path, _), let clashing?):
        // STORE-4: the capture's version is kept as a conflict copy. The object file is not written.
        // Both the copy and the inbox go through this session: a Foundation atomic write never
        // enters session.changes, and a kill leaves an `.sb-*` sibling the auto-commit does not record.
        try Self.recordClash(captureId: change.captureId, path: path, captureData: clashing.data, current: try Self.read(path, in: session), device: device, session: session)
        return .refused(.clash(path: path, conflictRecorded: true))
      case .refuse(let refusal, _):
        return .refused(refusal)
      case .write(let plan):
        // One batch (R11): a write that throws undoes the ones before it, so no capture file is orphaned.
        _ = try VaultBatchOperation.apply(plan.writes.map { .writeBinary(path: $0.path, data: $0.data) } + plan.removals.map { .delete(path: $0) }, in: session)
        return .applied(written: plan.writes.map(\.path), kept: plan.kept, removed: plan.removals)
      }
    }
  }

  public func referrers(of ids: [String]) async -> [String]? {
    await referrerLookup(root, ids)
  }

  private static func read(_ path: String, in session: VaultWriteSession) throws -> Data? {
    let url = try session.url(for: path)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    do {
      return try Data(contentsOf: url)
    } catch {
      throw VaultWriteQueueError.unreadableFile(path)
    }
  }

  /// A whole-object conflict (the file on disk against the capture's version) in the vault's
  /// conflict inbox. The copy and the inbox are one session's writes. `ConflictInboxManager.add`
  /// cannot do that: it `Data.write`s the inbox itself, outside the session.
  private static func recordClash(captureId: String, path: String, captureData: Data, current: Data?, device: String, session: VaultWriteSession) throws {
    let id = "capture:\(captureId):\(path)"
    let safeId = id.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
    let copyPath = ".poutine/sync/conflicts/\(safeId).json"
    // SY1: each side as its bytes (a binary capture keeps its raw bytes beside the record).
    let record = ConflictRecord.wholeFile(
      id: id,
      path: path,
      objectType: path.split(separator: "/").first.map(String.init) ?? "",
      base: nil,
      local: current,
      remote: captureData
    )
    let copyFiles = try ConflictCopyFiles.files(for: record, copyPath: copyPath)
    let entry = ConflictInboxEntry(
      id: id,
      objectPath: path,
      objectType: record.objectType,
      device: "\(device) (quick capture)",
      conflictCopyPath: copyPath
    )
    // Prepare the inbox before either write so an unreadable inbox fails the job with nothing written.
    let inboxData = try encodedInbox(try inboxEntries(in: session), adding: entry)
    for file in copyFiles { try session.write(file.data, to: file.path) }
    try session.write(inboxData, to: Self.conflictInboxPath)
  }

  private static let conflictInboxPath = ".poutine/sync/conflict-inbox.json"

  /// Same read as `ConflictInboxManager.list`: missing or blank is empty; a file that
  /// cannot be read as a list of conflicts is left unchanged.
  private static func inboxEntries(in session: VaultWriteSession) throws -> [ConflictInboxEntry] {
    guard session.fileExists(conflictInboxPath) else { return [] }
    let text: String
    do {
      guard let value = try session.readText(conflictInboxPath) else { return [] }
      text = value
    } catch {
      throw ConflictInboxError.unreadableInbox(error.localizedDescription)
    }
    return try ConflictInboxFile.entries(fromText: text)
  }

  private static func encodedInbox(_ existing: [ConflictInboxEntry], adding entry: ConflictInboxEntry) throws -> Data {
    try ConflictInboxFile.encoded(ConflictInboxFile.adding(entry, to: existing))
  }
}
