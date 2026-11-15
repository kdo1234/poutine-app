import Crypto
import Foundation
import PoutineFileProtection
import PoutineLogging
import PoutineRegistry

/// A recorded manual conflict resolution (B1). Stored as synced data so every peer
/// applies the SAME decision to the SAME conflict — instead of each device resolving
/// independently and re-diverging (oscillation).
public struct ConflictResolutionRecord: Codable, Equatable, Sendable {
  public var objectPath: String
  public var field: String?
  /// The chosen field value (nil means the field was resolved to "remove"); for a whole file,
  /// its text (nil for a binary file or a deletion: `resolvedSide` says which).
  public var resolvedValue: String?
  /// SY1: the whole file that was kept (`deleted: true` for a removal); nil for a field.
  public var resolvedSide: ConflictSide?
  public var decision: String // keepLocal | keepRemote | manual
  public var deviceId: String
  public var at: String // ISO-8601

  public init(objectPath: String, field: String?, resolvedValue: String?, resolvedSide: ConflictSide? = nil, decision: String, deviceId: String, at: String) {
    self.objectPath = objectPath
    self.field = field
    self.resolvedValue = resolvedValue
    self.resolvedSide = resolvedSide
    self.decision = decision
    self.deviceId = deviceId
    self.at = at
  }

  /// Stable order for picking a deterministic winner between two records for the
  /// same key: later timestamp wins; ties broken by higher deviceId, then by the
  /// record's values (resolved value, decision, object path, field; a missing value
  /// sorts first), so two different records never tie. Every comparison is by code
  /// points: Swift's `String <` treats canonically equivalent spellings (NFC and NFD)
  /// as equal. Identical on every device, so concurrent resolutions converge (SYNC-1).
  func supersedes(_ other: ConflictResolutionRecord) -> Bool {
    // Compare instants (STORE-10 millisecond stamps), not text. Equal instants, or a
    // stamp that is not one, fall through to the code-point tie-breaks below.
    let mine = UtcTimestamp.date(from: at)
    let theirs = UtcTimestamp.date(from: other.at)
    if let mine, let theirs, mine != theirs { return mine > theirs }
    let order = [
      mine != nil && theirs != nil ? 0 : codePointOrder(at, other.at),
      codePointOrder(deviceId, other.deviceId),
      codePointOrder(resolvedValue, other.resolvedValue),
      codePointOrder(resolvedSide?.resolutionKeyPart, other.resolvedSide?.resolutionKeyPart),
      codePointOrder(decision, other.decision),
      codePointOrder(objectPath, other.objectPath),
      codePointOrder(field, other.field),
    ]
    return order.first { $0 != 0 }.map { $0 > 0 } ?? false
  }
}

/// -1, 0 or 1 as `a` sorts before, with or after `b` by Unicode scalar values; nil sorts first.
func codePointOrder(_ a: String?, _ b: String?) -> Int {
  switch (a, b) {
  case (nil, nil): return 0
  case (nil, _): return -1
  case (_, nil): return 1
  case let (a?, b?):
    if a.unicodeScalars.elementsEqual(b.unicodeScalars) { return 0 }
    return a.unicodeScalars.lexicographicallyPrecedes(b.unicodeScalars) { $0.value < $1.value } ? -1 : 1
  }
}

public enum ConflictResolutionStoreError: Error, Equatable, LocalizedError, Sendable {
  case unreadable(String)

  public var errorDescription: String? {
    switch self {
    case .unreadable(let reason):
      return "sync-resolutions.json can't be read (\(reason)); it was left unchanged."
    }
  }
}

/// The synced map of resolution records, keyed by the content identity of the
/// conflict they resolve. Persisted to the vault-root `sync-resolutions.json`
/// (see `relativePath`) — NOT under `.poutine/`, which is excluded from sync.
public struct ConflictResolutionStore: Codable, Equatable, Sendable {
  public var records: [String: ConflictResolutionRecord]

  public init(records: [String: ConflictResolutionRecord] = [:]) {
    self.records = records
  }

  /// Content identity of a conflict, STABLE across resolution: object + field + the
  /// UNORDERED pair of divergent values. Deliberately excludes `base` (the merge-base
  /// changes after a resolution, e.g. in a criss-cross re-merge) and is order-
  /// independent (sorted), so device A's "A vs B" and device B's "B vs A" produce
  /// the SAME key — and a peer that later re-encounters the same A/B divergence finds
  /// the record. This is what makes concurrent resolutions converge.
  public static func key(objectPath: String, field: String?, local: String?, remote: String?) -> String {
    // By code points: `String <` would leave canonically equivalent NFC/NFD values in input order.
    let values: [String] = [local ?? "", remote ?? ""]
    let pair = values.sorted { codePointOrder($0, $1) < 0 }
    let parts = [objectPath, field ?? "", pair[0], pair[1]]
    let joined = parts.joined(separator: "\u{0}")
    return SHA256.hash(data: Data(joined.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  public func record(forKey key: String) -> ConflictResolutionRecord? { records[key] }

  public mutating func put(_ record: ConflictResolutionRecord, forKey key: String) {
    if let existing = records[key], !record.supersedes(existing) { return }
    records[key] = record
  }

  /// Deterministic union of two stores: every key present in either, with the
  /// `supersedes`-winning record. Order-independent and identical on all peers,
  /// so `sync-resolutions.json` converges without ever entering the conflict inbox.
  public static func merged(_ a: ConflictResolutionStore, _ b: ConflictResolutionStore) -> ConflictResolutionStore {
    var result = a
    for (key, record) in b.records {
      if let existing = result.records[key] {
        if record.supersedes(existing) { result.records[key] = record }
      } else {
        result.records[key] = record
      }
    }
    return result
  }

  // MARK: - Prune (Y4)

  /// A path a resolution record may stay for: a root-level vault file, the vault settings,
  /// or a file under a current object directory or chat folder (the kind registry). A file left in a
  /// folder that is no longer an object directory (a renamed kind) is not an object.
  static func isResolvablePath(_ path: String) -> Bool {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count > 1 else { return true }
    if path == VaultIdentity.settingsRelativePath { return true }
    let folder = String(parts[0])
    return VaultObjectDirectories.all.contains(folder) || KindRegistry.extraFolders.contains(folder)
  }

  /// The store without records whose object file is gone or is not an object path. A
  /// function of the tree only (no clocks, no device), so peers that reach the same tree
  /// prune the same records and `sync-resolutions.json` converges; git history keeps the
  /// dropped records.
  public func pruned(repoPath: URL) -> ConflictResolutionStore {
    let root = repoPath.resolvingSymlinksInPath()
    return ConflictResolutionStore(records: records.filter { _, record in
      Self.isResolvablePath(record.objectPath)
        && FileManager.default.fileExists(atPath: root.appendingPathComponent(record.objectPath).path)
    })
  }

  /// Prunes the vault's store in place before a local commit; a missing store stays
  /// missing and an unreadable one throws without being written (STORE-4).
  public static func pruneInWorkingTree(repoPath: URL) throws {
    let url = repoPath.resolvingSymlinksInPath().appendingPathComponent(relativePath)
    guard FileManager.default.fileExists(atPath: url.path) else { return }
    let store = try load(repoPath: repoPath)
    let pruned = store.pruned(repoPath: repoPath)
    if pruned != store { try pruned.save(repoPath: repoPath) }
  }

  // MARK: - Persistence

  /// Synced (NOT under `.poutine`, which is excluded from sync) so resolution
  /// records reach every peer. It's a root-level metadata file, not a vault object,
  /// so it doesn't appear in object lists. The merge driver union-merges it.
  public static let relativePath = "sync-resolutions.json"

  /// The store in `data`; nil when it isn't one (never an empty store standing in for it).
  public static func decode(_ data: Data) -> ConflictResolutionStore? {
    SurfacedSyncFailure.optional("sync.conflict_resolution_store.decode_8234", { try JSONDecoder().decode(ConflictResolutionStore.self, from: data) })
  }

  /// The vault's store; empty only when the file is missing. A file that exists but can't be
  /// read as a store throws `ConflictResolutionStoreError.unreadable`: it holds every device's
  /// recorded resolutions, so it is never replaced by an empty store and saved over (STORE-4).
  public static func load(repoPath: URL) throws -> ConflictResolutionStore {
    let url = repoPath.resolvingSymlinksInPath().appendingPathComponent(relativePath)
    guard FileManager.default.fileExists(atPath: url.path) else { return ConflictResolutionStore() }
    let data: Data
    do {
      data = try Data(contentsOf: url)
    } catch {
      throw ConflictResolutionStoreError.unreadable(error.localizedDescription)
    }
    guard let store = decode(data) else { throw ConflictResolutionStoreError.unreadable("not a resolution store") }
    return store
  }

  /// Writes the store and returns the bytes it wrote, so a caller digests what is on disk
  /// without reading the file back.
  @discardableResult
  public func save(repoPath: URL) throws -> Data {
    let url = repoPath.resolvingSymlinksInPath().appendingPathComponent(Self.relativePath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let data = try encoder.encode(self)
    try VaultFileAccess.replace(data, at: url)
    return data
  }
}
