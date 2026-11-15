import Crypto
import Foundation

/// SY1: one side of a whole-file conflict, as git stores it. A side is never a decoded string
/// alone: an attachment (any file that isn't UTF-8 text) is a binary side that keeps its git
/// blob OID and size, and a deleted file is `deleted: true`, never a missing value. The text
/// of a text side is the record's `localValue` / `remoteValue` / `baseValue`, so it is stored
/// once. A binary side is never text-merged; keeping it writes its raw bytes.
public struct ConflictSide: Codable, Equatable, Sendable {
  public var blobOid: String
  public var size: Int
  public var binary: Bool
  public var deleted: Bool
  /// A binary side's raw bytes, in memory only (never encoded): the conflict copy writes them
  /// next to the record (`ConflictCopyFiles`), and a recorded resolution of the same sides is
  /// applied from them.
  public var bytes: Data?

  enum CodingKeys: String, CodingKey { case blobOid, size, binary, deleted }

  public static let deletion = ConflictSide(blobOid: "", size: 0, binary: false, deleted: true, bytes: nil)

  public init(blobOid: String, size: Int, binary: Bool, deleted: Bool = false, bytes: Data? = nil) {
    self.blobOid = blobOid
    self.size = size
    self.binary = binary
    self.deleted = deleted
    self.bytes = bytes
  }

  /// The side `data` is and its text (nil for binary bytes). Bytes are binary when they hold
  /// a NUL in the first 8000 (git's own test) or aren't valid UTF-8.
  public static func reading(_ data: Data) -> (side: ConflictSide, text: String?) {
    let text = data.prefix(8000).contains(0) ? nil : String(data: data, encoding: .utf8)
    let side = ConflictSide(blobOid: blobOid(of: data), size: data.count, binary: text == nil, bytes: text == nil ? data : nil)
    return (side, text)
  }

  /// The git blob OID of `data` (SHA-1 of `blob <size>\0<bytes>`), the id libgit2 gives it.
  public static func blobOid(of data: Data) -> String {
    var hasher = Insecure.SHA1()
    hasher.update(data: Data("blob \(data.count)\u{0}".utf8))
    hasher.update(data: data)
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  /// Whether the file now (`current`, nil when missing) is this side.
  public func holds(_ current: Data?) -> Bool {
    guard let current else { return deleted }
    return !deleted && Self.blobOid(of: current) == blobOid
  }

  /// The side in a resolution key: its blob OID, so two binary sides never share a key.
  var resolutionKeyPart: String { deleted ? "deleted" : "blob:\(blobOid)" }

  public static func == (lhs: ConflictSide, rhs: ConflictSide) -> Bool {
    lhs.blobOid == rhs.blobOid && lhs.size == rhs.size && lhs.binary == rhs.binary && lhs.deleted == rhs.deleted
  }
}

public extension ConflictRecord {
  /// A whole-file conflict from each side's bytes: nil local/remote is a side that deleted the
  /// file, nil base is no common ancestor (both sides added it).
  static func wholeFile(id: String, path: String, objectType: String, base: Data?, local: Data?, remote: Data?) -> ConflictRecord {
    let baseRead = base.map(ConflictSide.reading)
    let localRead = local.map(ConflictSide.reading)
    let remoteRead = remote.map(ConflictSide.reading)
    var record = ConflictRecord(
      id: id, path: path, objectType: objectType,
      baseValue: baseRead?.text, localValue: localRead?.text, remoteValue: remoteRead?.text
    )
    record.baseSide = baseRead?.side
    record.localSide = localRead?.side ?? .deletion
    record.remoteSide = remoteRead?.side ?? .deletion
    return record
  }

  /// A copy of an object's file (SD2) as a whole-file conflict: the object's file now (local;
  /// missing is a deletion) against the copy (remote), each as its bytes (a binary copy is a
  /// binary side). Nil when the copy can't be read.
  static func objectCopy(of entry: ConflictInboxEntry, repoPath: URL) -> ConflictRecord? {
    guard entry.entryKind == .objectCopy, let copyPath = entry.conflictCopyPath,
          let copy = SurfacedSyncFailure.optional("sync.conflict_side.object_copy_4013", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(copyPath)) }) else { return nil }
    let object = SurfacedSyncFailure.optional("sync.conflict_side.object_copy_4115", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(entry.objectPath)) })
    return wholeFile(id: entry.id, path: entry.objectPath, objectType: entry.objectType, base: nil, local: object, remote: copy)
  }

  /// Content identity of this conflict in the synced resolution store: a field's two values,
  /// or a whole file's two blob OIDs (a binary side has no text to key by). Nil for a
  /// whole-file record without sides, which can't be resolved (re-sync rebuilds it).
  var resolutionKey: String? {
    if let field {
      return ConflictResolutionStore.key(objectPath: path, field: field, local: localValue, remote: remoteValue)
    }
    guard let localSide, let remoteSide else { return nil }
    return ConflictResolutionStore.key(objectPath: path, field: nil, local: localSide.resolutionKeyPart, remote: remoteSide.resolutionKeyPart)
  }
}

/// The files a conflict copy is: the record's JSON at the copy path and, for a binary remote
/// side, that side's raw bytes beside it (`<copy>.remote.<ext>`), so keeping the remote writes them.
public enum ConflictCopyFiles {
  public static func files(for record: ConflictRecord, copyPath: String) throws -> [(path: String, data: Data)] {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    var files = [(path: copyPath, data: try encoder.encode(record))]
    if let remote = record.remoteSide, remote.binary, let bytes = remote.bytes {
      files.append((path: remoteBytesPath(copyPath: copyPath, objectPath: record.path), data: bytes))
    }
    return files
  }

  /// Where a binary remote side's bytes sit: the copy's path with `.remote.<the object's
  /// extension>` (`bin` when it has none) in place of `.json`, never the record's own path.
  public static func remoteBytesPath(copyPath: String, objectPath: String) -> String {
    let stem = copyPath.hasSuffix(".json") ? String(copyPath.dropLast(".json".count)) : copyPath
    let ext = URL(fileURLWithPath: objectPath).pathExtension
    return "\(stem).remote.\(ext.isEmpty ? "bin" : ext)"
  }
}
