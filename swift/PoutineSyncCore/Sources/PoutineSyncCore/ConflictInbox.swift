import Foundation
import PoutineFileProtection
import PoutineLogging

public enum ConflictLifecycle: String, Codable, Sendable {
  case temporary
  case promoted
}

/// What an in-app entry is (SD2, STORE-12): absent for a sync field conflict. A whole-object
/// entry of the renderer is typed, so the Sync panel never reads its kind from `device`.
public enum ConflictInboxEntryKind: String, Codable, Sendable {
  /// A copy of an object's file (`task_a 2.toml`): `conflictCopyPath` is the copy itself.
  case objectCopy = "object-copy"
  /// An in-app save that could not be merged with an outside change of the file.
  case localSave = "local-save"
  /// A save left out keys and comments the schema doesn't place (SD5, D4): local is the file as
  /// written, remote keeps them (Restore = keep remote, Discard = keep local).
  case droppedFields = "dropped-fields"
}

public struct ConflictInboxEntry: Codable, Identifiable, Sendable {
  public var id: String
  public var objectPath: String
  public var objectType: String
  /// The peer device of a sync conflict; empty for an in-app copy (`entryKind == .objectCopy`), whose kind is `entryKind`, never text here.
  public var device: String
  public var autoMergedFields: [String]
  public var pendingFields: [String]
  public var conflictCopyPath: String?
  public var manualMergePath: String?
  public var lifecycle: ConflictLifecycle
  public var detectedAt: Date
  /// SY2: the entry was open when the vault was restored from a backup. A restore keeps it
  /// (device-local state is never deleted); the side it names may predate the restored files.
  public var beforeRestore: Bool?
  public var entryKind: ConflictInboxEntryKind?
  /// The keys this build does not name, kept as read and written back by every inbox rewrite
  /// (S27: a restore's `markAllBeforeRestore`, a sync's `add`), so no writer drops another's field.
  public var unknownFields: [String: PreservedJSONValue] = [:]

  private enum CodingKeys: String, CodingKey, CaseIterable {
    case id, objectPath, objectType, device, autoMergedFields, pendingFields, conflictCopyPath
    case manualMergePath, lifecycle, detectedAt, beforeRestore, entryKind
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    objectPath = try container.decode(String.self, forKey: .objectPath)
    objectType = try container.decode(String.self, forKey: .objectType)
    device = try container.decode(String.self, forKey: .device)
    autoMergedFields = try container.decode([String].self, forKey: .autoMergedFields)
    pendingFields = try container.decode([String].self, forKey: .pendingFields)
    conflictCopyPath = try container.decodeIfPresent(String.self, forKey: .conflictCopyPath)
    manualMergePath = try container.decodeIfPresent(String.self, forKey: .manualMergePath)
    lifecycle = try container.decode(ConflictLifecycle.self, forKey: .lifecycle)
    detectedAt = try container.decode(Date.self, forKey: .detectedAt)
    beforeRestore = try container.decodeIfPresent(Bool.self, forKey: .beforeRestore)
    entryKind = try container.decodeIfPresent(ConflictInboxEntryKind.self, forKey: .entryKind)
    let known = Set(CodingKeys.allCases.map(\.rawValue))
    let all = try decoder.container(keyedBy: PreservedJSONKey.self)
    for key in all.allKeys where !known.contains(key.stringValue) {
      unknownFields[key.stringValue] = try all.decode(PreservedJSONValue.self, forKey: key)
    }
  }

  public func encode(to encoder: Encoder) throws {
    var all = encoder.container(keyedBy: PreservedJSONKey.self)
    for (key, value) in unknownFields { try all.encode(value, forKey: PreservedJSONKey(stringValue: key)) }
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(id, forKey: .id)
    try container.encode(objectPath, forKey: .objectPath)
    try container.encode(objectType, forKey: .objectType)
    try container.encode(device, forKey: .device)
    try container.encode(autoMergedFields, forKey: .autoMergedFields)
    try container.encode(pendingFields, forKey: .pendingFields)
    try container.encodeIfPresent(conflictCopyPath, forKey: .conflictCopyPath)
    try container.encodeIfPresent(manualMergePath, forKey: .manualMergePath)
    try container.encode(lifecycle, forKey: .lifecycle)
    try container.encode(detectedAt, forKey: .detectedAt)
    try container.encodeIfPresent(beforeRestore, forKey: .beforeRestore)
    try container.encodeIfPresent(entryKind, forKey: .entryKind)
  }

  public init(
    id: String = UUID().uuidString,
    objectPath: String,
    objectType: String,
    device: String,
    autoMergedFields: [String] = [],
    pendingFields: [String] = [],
    conflictCopyPath: String? = nil,
    manualMergePath: String? = nil,
    lifecycle: ConflictLifecycle = .temporary,
    detectedAt: Date = Date(),
    entryKind: ConflictInboxEntryKind? = nil
  ) {
    self.id = id
    self.objectPath = objectPath
    self.objectType = objectType
    self.device = device
    self.autoMergedFields = autoMergedFields
    self.pendingFields = pendingFields
    self.conflictCopyPath = conflictCopyPath
    self.manualMergePath = manualMergePath
    self.lifecycle = lifecycle
    self.detectedAt = detectedAt
    self.entryKind = entryKind
  }

  /// `self` recorded again over `existing` (same id): the new sides and fields, with the
  /// existing entry's manual merge, promotion, detection time and any field it does not give.
  public func recorded(over existing: ConflictInboxEntry) -> ConflictInboxEntry {
    var entry = ConflictInboxEntry(
      id: id,
      objectPath: objectPath,
      objectType: objectType,
      device: device,
      autoMergedFields: autoMergedFields.isEmpty ? existing.autoMergedFields : autoMergedFields,
      pendingFields: pendingFields,
      conflictCopyPath: conflictCopyPath ?? existing.conflictCopyPath,
      manualMergePath: existing.manualMergePath,
      lifecycle: existing.lifecycle == .promoted ? .promoted : lifecycle,
      detectedAt: existing.detectedAt,
      entryKind: entryKind ?? existing.entryKind
    )
    entry.unknownFields = existing.unknownFields.merging(unknownFields) { _, new in new }
    return entry
  }

  /// The paired device a LAN or relay sync conflict came from: sync entries are
  /// `<deviceId>:<conflict id>` (`SyncCoordinator.recordConflicts`). Nil for the in-app producers
  /// (`local-save:`, `tracker-mirror:`, `capture:`), whose prefix names no paired device: the
  /// resolution service tells them apart by whether a merge from that device is pending.
  public var sourcePrefix: String? { Self.sourcePrefix(ofConflictId: id) }

  /// Every file the conflict copy is: the record and a binary remote side's bytes (SY1); for a
  /// copy of an object's file (SD2), that file alone.
  public var conflictCopyFilePaths: [String] {
    guard let conflictCopyPath else { return [] }
    if entryKind == .objectCopy { return [conflictCopyPath] }
    return [conflictCopyPath, ConflictCopyFiles.remoteBytesPath(copyPath: conflictCopyPath, objectPath: objectPath)]
  }

  public static func sourcePrefix(ofConflictId id: String) -> String? {
    guard let separator = id.firstIndex(of: ":") else { return nil }
    let value = String(id[..<separator])
    return value.isEmpty ? nil : value
  }
}

public enum ConflictResolutionDecision: String, Codable, Sendable {
  case keepLocal
  case keepRemote
  case merge
  case applyManualMerge
}

public enum ConflictInboxError: Error, Equatable, LocalizedError, Sendable {
  case manualMergeRequired
  /// No merge engine was given to write a field conflict's value (`ConflictFieldWriting`).
  case fieldConflictCannotOverwriteWholeFile(String)
  /// The engine could not write the field into the object file: nothing was written.
  case fieldWriteFailed(field: String, reason: String)
  /// The object no longer holds the side the conflict recorded (a later sync or edit changed
  /// it): nothing was written. The next sync records the conflict again if it still stands.
  case staleConflict(path: String, reason: String)
  /// `.poutine/sync/conflict-inbox.json` exists but can't be read as a list of conflicts: it is
  /// left as it is, never rewritten (STORE-4).
  case unreadableInbox(String)
  /// An object file exists but can't be read: nothing is written over it (STORE-4).
  case unreadableObject(String)
  /// SY1: a binary file has no text to merge by hand: keep one side.
  case binaryConflictNeedsSide(String)

  public var errorDescription: String? {
    switch self {
    case .manualMergeRequired:
      return "Automatic conflict merge is not implemented yet. Choose keep local or keep remote, or resolve the file manually."
    case .fieldConflictCannotOverwriteWholeFile(let field):
      return "Cannot apply only the remote value for field \(field) as a whole object file."
    case .fieldWriteFailed(let field, let reason):
      return "Unable to write \(field) into the object (\(reason)); nothing was changed."
    case .staleConflict(let path, let reason):
      return "This conflict on \(path) is out of date (\(reason)); nothing was changed. Sync again to refresh it."
    case .unreadableInbox(let reason):
      return "The conflict inbox can't be read (\(reason)); it was left unchanged."
    case .unreadableObject(let path):
      return "\(path) can't be read; nothing was written over it."
    case .binaryConflictNeedsSide(let path):
      return "\(path) is not a text file, so it can't be merged by hand. Keep this device's copy or the other device's."
    }
  }
}

/// The inbox file's one codec on Swift (shared/contracts/conflict-inbox): every reader and writer of
/// `conflict-inbox.json` on this platform goes through it, so the dates, the unknown keys and the
/// refusal of an unreadable file are the same (STORE-4, STORE-10).
public enum ConflictInboxFile {
  /// The entries in `text`; [] for blank text. Text that is not a list of conflicts throws
  /// `unreadableInbox`, so no caller rewrites the file from an empty list.
  public static func entries(fromText text: String) throws -> [ConflictInboxEntry] {
    if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return [] }
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
    do {
      return try decoder.decode([ConflictInboxEntry].self, from: Data(text.utf8))
    } catch {
      throw ConflictInboxError.unreadableInbox(SyncErrorDescription.describe(error))
    }
  }

  /// `entries` with `entry` added: an entry with the same id is recorded over the existing one.
  public static func adding(_ entry: ConflictInboxEntry, to entries: [ConflictInboxEntry]) -> [ConflictInboxEntry] {
    var result = entries
    if let index = result.firstIndex(where: { $0.id == entry.id }) {
      result[index] = entry.recorded(over: result[index])
    } else {
      result.append(entry)
    }
    return result
  }

  public static func encoded(_ entries: [ConflictInboxEntry]) throws -> Data {
    let encoder = JSONEncoder()
    // STORE-10: milliseconds, like the renderer's own inbox writes; both forms read.
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    return try encoder.encode(entries)
  }
}

public actor ConflictInboxManager {
  private let repoPath: URL
  private let inboxURL: URL
  private let decoder: JSONDecoder
  /// Writes a field conflict's kept value through the one merge engine (SYNC-2). Nil: only
  /// whole-object conflicts can be applied; a field write throws.
  private let fieldWriter: (any ConflictFieldWriting)?

  public init(repoPath: URL, fieldWriter: (any ConflictFieldWriting)? = nil) {
    // Normalize /var vs /private/var (and other symlinks) so a conflict written
    // through one URL form of the repo path (repository.repoPath, set at
    // bootstrap) is read back through another (a re-resolved vaultRoot). Without
    // this the inbox was silently empty — the sync recorded the conflict, but
    // listConflicts looked in a sibling symlinked path and found nothing.
    let normalized = repoPath.resolvingSymlinksInPath()
    self.repoPath = normalized
    inboxURL = normalized.appendingPathComponent(SyncSidecarPaths.conflictInbox)
    decoder = JSONDecoder()
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
    self.fieldWriter = fieldWriter
  }

  /// The inbox; [] only for a missing (or blank) file. A file that exists but can't be read as a
  /// list of conflicts throws `unreadableInbox`, so no caller rewrites it from an empty list and
  /// wipes the renderer's local-save and tracker-mirror entries (STORE-4; the renderer refuses
  /// the same, `src/services/localSaveConflictInbox.ts`).
  public func list() throws -> [ConflictInboxEntry] {
    guard FileManager.default.fileExists(atPath: inboxURL.path) else { return [] }
    let data: Data
    do {
      data = try Data(contentsOf: inboxURL)
    } catch {
      throw ConflictInboxError.unreadableInbox(error.localizedDescription)
    }
    return try ConflictInboxFile.entries(fromText: String(decoding: data, as: UTF8.self))
  }

  public func add(_ entry: ConflictInboxEntry) throws {
    try save(ConflictInboxFile.adding(entry, to: try list()))
  }

  /// SY2: a restore keeps every open entry and marks it as from before the restore (the Mac's
  /// `flagConflictInboxBeforeRestore`). An unreadable inbox throws and is left as it is.
  public func markAllBeforeRestore() throws {
    let entries = try list()
    guard !entries.isEmpty else { return }
    try save(entries.map { entry in
      var flagged = entry
      flagged.beforeRestore = true
      return flagged
    })
  }

  /// Drop the sync conflicts from `deviceId` that its latest merge no longer has (`current`:
  /// the inbox ids that merge recorded; empty after a clean merge): a later sync settled them
  /// (the peer resolved it, or both sides now agree), so keeping them would offer a stale side
  /// whose "keep remote" writes an outdated value. Only that device's entries are touched — the
  /// in-app producers' and other devices' stay — and an entry with a manual merge file in
  /// progress is kept (the user's own text). Returns the ids dropped.
  @discardableResult
  public func settle(syncConflictsFrom deviceId: String, keeping current: Set<String>) throws -> [String] {
    let entries = try list()
    let stale = entries.filter { entry in
      entry.sourcePrefix == deviceId && !current.contains(entry.id) && entry.manualMergePath == nil
    }
    guard !stale.isEmpty else { return [] }
    for entry in stale { removeConflictCopy(for: entry) }
    let dropped = Set(stale.map(\.id))
    try save(entries.filter { !dropped.contains($0.id) })
    return stale.map(\.id)
  }

  public func resolve(id: String, decision: ConflictResolutionDecision, overrideValue: String? = nil) throws {
    try applyDecision(id: id, decision: decision, overrideValue: overrideValue)
    if decision != .merge {
      try dropResolved(ids: [id])
    }
  }

  /// Write the chosen bytes and leave the inbox entry and conflict copy in place.
  /// The git commit that records the choice runs before `dropResolved`, so a kill
  /// in between still has the entry and the copy.
  public func applyDecision(id: String, decision: ConflictResolutionDecision, overrideValue: String? = nil) throws {
    var entries = try list()
    guard let index = entries.firstIndex(where: { $0.id == id }) else {
      throw ConflictResolutionError.conflictNotFound
    }
    let entry = entries[index]
    if let overrideValue, decision == .keepLocal || decision == .keepRemote {
      try applyOverrideValue(overrideValue, for: entry)
      return
    }
    switch decision {
    case .keepLocal:
      // The file already holds the local side. A field check writes nothing.
      try confirmKeepLocal(entry)
    case .keepRemote:
      try applyRemoteConflictCopy(for: entry)
    case .merge:
      let manualPath = try writeManualMergeFile(for: entry)
      entries[index].manualMergePath = manualPath
      entries[index].lifecycle = .promoted
      try save(entries)
    case .applyManualMerge:
      try applyManualMergeFile(for: entry)
    }
  }

  /// Forget entries whose choice is already committed. One inbox rewrite.
  public func dropResolved(ids: [String]) throws {
    guard !ids.isEmpty else { return }
    var entries = try list()
    let dropping = Set(ids)
    for entry in entries where dropping.contains(entry.id) {
      removeConflictCopy(for: entry)
      removeManualMergeFile(for: entry)
    }
    entries.removeAll { dropping.contains($0.id) }
    try save(entries)
  }

  /// Write a user-edited value when keeping a side: per field for field conflicts (an empty
  /// value removes the field), or the whole file for object conflicts.
  private func applyOverrideValue(_ value: String, for entry: ConflictInboxEntry) throws {
    let record = conflictRecord(for: entry)
    if let field = record?.field, !field.isEmpty {
      let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
      try writeField(field, value: trimmed.isEmpty ? nil : value, expected: record?.localValue, for: entry)
    } else {
      try requireUnchanged(entry, holding: record)
      try writeObject(Data(value.utf8), to: entry.objectPath)
    }
  }

  /// The conflict copy as a `ConflictRecord`; nil for a copy that is no record (or none). A copy
  /// of an object's file (SD2) is the object's file against that copy, read from both files now.
  private func conflictRecord(for entry: ConflictInboxEntry) -> ConflictRecord? {
    if entry.entryKind == .objectCopy { return ConflictRecord.objectCopy(of: entry, repoPath: repoPath) }
    guard let copyPath = entry.conflictCopyPath,
          let data = SurfacedSyncFailure.optional("sync.conflict_inbox.conflict_record_16601", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(copyPath)) }) else { return nil }
    return SurfacedSyncFailure.optional("sync.conflict_inbox.conflict_record_16697", { try decoder.decode(ConflictRecord.self, from: data) })
  }

  public func promote(id: String) throws {
    var entries = try list()
    if let index = entries.firstIndex(where: { $0.id == id }) {
      try applyRemoteConflictCopy(for: entries[index])
      entries[index].lifecycle = .promoted
    }
    try save(entries)
  }

  public func discard(id: String) throws {
    var entries = try list()
    if let entry = entries.first(where: { $0.id == id }) {
      removeConflictCopy(for: entry)
      removeManualMergeFile(for: entry)
    }
    entries.removeAll { $0.id == id }
    try save(entries)
  }

  /// Write the remote side the copy recorded. An entry with no copy (or whose copy file is gone)
  /// has no remote side to write: it refuses, so the resolve never drops the entry while the
  /// file still holds this device's side (S27).
  private func applyRemoteConflictCopy(for entry: ConflictInboxEntry) throws {
    guard let copyPath = entry.conflictCopyPath, let conflict = conflictRecord(for: entry) else { throw Self.needsResync(entry) }
    if let field = conflict.field {
      try writeField(field, value: conflict.remoteValue, expected: conflict.localValue, for: entry)
      return
    }
    try requireUnchanged(entry, holding: conflict)
    guard let remote = conflict.remoteSide else { throw Self.needsResync(entry) }
    if remote.deleted {
      try deleteObject(at: entry.objectPath)
      return
    }
    guard let bytes = remoteBytes(of: conflict, side: remote, copyPath: copyPath, entry: entry) else { throw Self.needsResync(entry) }
    try writeObject(bytes, to: entry.objectPath)
  }

  /// SY1: a text side is its recorded text; a binary side is the raw bytes the copy wrote
  /// beside the record. Nil when they are missing or are not the side's blob.
  private func remoteBytes(of conflict: ConflictRecord, side remote: ConflictSide, copyPath: String, entry: ConflictInboxEntry) -> Data? {
    let bytes: Data?
    if let text = conflict.remoteValue, !remote.binary {
      bytes = Data(text.utf8)
    } else if let inMemory = remote.bytes {
      bytes = inMemory
    } else {
      bytes = SurfacedSyncFailure.optional("sync.conflict_inbox.remote_bytes_18827", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(ConflictCopyFiles.remoteBytesPath(copyPath: copyPath, objectPath: entry.objectPath))) })
    }
    return bytes.flatMap { remote.holds($0) ? $0 : nil }
  }

  /// A sync entry that neither side can be kept for until a re-sync records it again (an old
  /// or side-less whole-file copy, or a binary remote's bytes gone): the checks keep-local and
  /// keep-remote make, short of comparing the file. The list flags it up front.
  public func needsResync(_ entry: ConflictInboxEntry) -> Bool {
    guard entry.entryKind == nil else { return false }
    let record = conflictRecord(for: entry)
    if let field = record?.field, !field.isEmpty { return false }
    guard let record, record.localSide != nil, let remote = record.remoteSide, let copyPath = entry.conflictCopyPath else { return true }
    return !remote.deleted && remoteBytes(of: record, side: remote, copyPath: copyPath, entry: entry) == nil
  }

  /// A whole-file conflict copy without its sides (or a binary side's bytes): nothing can be
  /// applied from it. The next sync records the conflict again.
  private static func needsResync(_ entry: ConflictInboxEntry) -> ConflictInboxError {
    .staleConflict(path: entry.objectPath, reason: "re-sync to rebuild this conflict")
  }

  /// A field conflict's kept value, written by the merge engine: the value keeps its TOML type
  /// and a Markdown body or frontmatter field is set like any other (SYNC-2, STORE-4). Refused
  /// when the file no longer holds `expected` (the local side the conflict recorded).
  private func writeField(_ field: String, value: String?, expected: String?, for entry: ConflictInboxEntry) throws {
    guard let fieldWriter else { throw ConflictInboxError.fieldConflictCannotOverwriteWholeFile(field) }
    let current = try currentText(of: entry.objectPath)
    switch fieldWriter.writeConflictField(path: entry.objectPath, text: current, field: field, checkExpected: true, expected: expected, value: value) {
    case .written(let text):
      try writeObject(Data(text.utf8), to: entry.objectPath)
    case .stale(let reason):
      throw ConflictInboxError.staleConflict(path: entry.objectPath, reason: reason)
    case .unwritable(let reason):
      throw ConflictInboxError.fieldWriteFailed(field: field, reason: reason)
    }
  }

  /// keepLocal writes nothing. A field conflict is refused when the field no longer holds the
  /// recorded local value (the check is pure: `.written` is not saved). A whole-object conflict
  /// is refused when the file no longer matches the recorded local bytes. `requireUnchanged`
  /// compares the whole file, so it is not used for a field.
  private func confirmKeepLocal(_ entry: ConflictInboxEntry) throws {
    let record = conflictRecord(for: entry)
    if let field = record?.field, !field.isEmpty {
      guard let fieldWriter else { throw ConflictInboxError.fieldConflictCannotOverwriteWholeFile(field) }
      let current = try currentText(of: entry.objectPath)
      switch fieldWriter.writeConflictField(path: entry.objectPath, text: current, field: field, checkExpected: true, expected: record?.localValue, value: record?.localValue) {
      case .written:
        return
      case .stale(let reason):
        throw ConflictInboxError.staleConflict(path: entry.objectPath, reason: reason)
      case .unwritable(let reason):
        throw ConflictInboxError.fieldWriteFailed(field: field, reason: reason)
      }
    }
    try requireUnchanged(entry, holding: record)
  }

  /// A whole-object conflict is applied only while the file still is the local side it
  /// recorded: the same blob OID (a binary file too, SY1), or missing for a deletion. A copy
  /// without a record or sides has nothing to check against and is refused.
  private func requireUnchanged(_ entry: ConflictInboxEntry, holding record: ConflictRecord?) throws {
    guard let local = record?.localSide else { throw Self.needsResync(entry) }
    if !local.holds(try currentData(of: entry.objectPath)) {
      throw ConflictInboxError.staleConflict(path: entry.objectPath, reason: "the file changed after the conflict was recorded")
    }
  }

  /// The object's bytes; nil when missing. A file that exists but can't be read throws.
  private func currentData(of objectPath: String) throws -> Data? {
    let url = repoPath.appendingPathComponent(objectPath)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    do {
      return try Data(contentsOf: url)
    } catch {
      throw ConflictInboxError.unreadableObject(objectPath)
    }
  }

  private func currentText(of objectPath: String) throws -> String? {
    guard let data = try currentData(of: objectPath) else { return nil }
    guard let text = String(data: data, encoding: .utf8) else { throw ConflictInboxError.unreadableObject(objectPath) }
    return text
  }

  private func writeObject(_ data: Data, to objectPath: String) throws {
    let destination = repoPath.appendingPathComponent(objectPath)
    try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
    try VaultFileAccess.replace(data, at: destination)
  }

  private func deleteObject(at objectPath: String) throws {
    let destination = repoPath.appendingPathComponent(objectPath)
    guard FileManager.default.fileExists(atPath: destination.path) else { return }
    try FileManager.default.removeItem(at: destination)
  }

  private func applyManualMergeFile(for entry: ConflictInboxEntry) throws {
    guard let manualMergePath = entry.manualMergePath else {
      throw ConflictInboxError.manualMergeRequired
    }
    let manualURL = repoPath.appendingPathComponent(manualMergePath)
    guard FileManager.default.fileExists(atPath: manualURL.path) else {
      throw ConflictInboxError.manualMergeRequired
    }
    let record = conflictRecord(for: entry)
    if let field = record?.field {
      // A manual merge of a field conflict is the field's value, written by the engine.
      let value = try String(contentsOf: manualURL, encoding: .utf8)
      try writeField(field, value: value, expected: record?.localValue, for: entry)
      return
    }
    try requireUnchanged(entry, holding: record)
    try writeObject(try Data(contentsOf: manualURL), to: entry.objectPath)
  }

  private func writeManualMergeFile(for entry: ConflictInboxEntry) throws -> String {
    guard let copyPath = entry.conflictCopyPath else {
      throw ConflictInboxError.manualMergeRequired
    }
    let copyURL = repoPath.appendingPathComponent(copyPath)
    guard FileManager.default.fileExists(atPath: copyURL.path) else {
      throw ConflictInboxError.manualMergeRequired
    }
    guard let conflict = conflictRecord(for: entry) else { throw Self.needsResync(entry) }
    // SY1: a binary side is never text-merged.
    if conflict.localSide?.binary == true || conflict.remoteSide?.binary == true {
      throw ConflictInboxError.binaryConflictNeedsSide(entry.objectPath)
    }
    let local = conflict.localValue ?? ""
    let remote = conflict.remoteValue ?? ""
    let fieldSuffix = conflict.field.map { " field \($0)" } ?? ""
    let remoteName = entry.entryKind == .objectCopy ? "the copy" : entry.device
    let merged = """
    <<<<<<< local\(fieldSuffix)
    \(local)
    =======
    \(remote)
    >>>>>>> remote from \(remoteName)
    """
    let manualPath = "\(copyPath).manual-merge.txt"
    let destination = repoPath.appendingPathComponent(manualPath)
    try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
    try VaultFileAccess.replace(Data(merged.utf8), at: destination)
    return manualPath
  }

  private func removeConflictCopy(for entry: ConflictInboxEntry) {
    for path in entry.conflictCopyFilePaths {
      try? FileManager.default.removeItem(at: repoPath.appendingPathComponent(path)) // best-effort: a conflict copy that is already gone needs no removal
    }
  }

  private func removeManualMergeFile(for entry: ConflictInboxEntry) {
    guard let manualMergePath = entry.manualMergePath else { return }
    try? FileManager.default.removeItem(at: repoPath.appendingPathComponent(manualMergePath)) // best-effort: a conflict copy that is already gone needs no removal
  }

  private func save(_ entries: [ConflictInboxEntry]) throws {
    try FileManager.default.createDirectory(
      at: inboxURL.deletingLastPathComponent(),
      withIntermediateDirectories: true
    )
    let data = try ConflictInboxFile.encoded(entries)
    try VaultFileAccess.replace(data, at: inboxURL)
  }
}
