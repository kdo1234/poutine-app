import Foundation
import Synchronization
import PoutineCapture
#if canImport(PencilKit)
import PencilKit
import PoutineSyncCore
#endif

// An open paper editor must never overwrite ink that changed on disk after it opened (STORE-4):
// a sync that brought another device's strokes, or another iPad window. The editor remembers
// what it loaded or last saved of its page's files (`DigitalPaperInkFileBase`); a save compares
// the files on disk with that inside its write-queue job (compare-before-write, READ-3) and,
// when one changed, writes nothing and hands back what is on disk now, which the editor merges
// into its canvas (strokes by identity, regions and rows by id: three-way against what it
// loaded) before it saves again. An editor also merges when it learns of an external write to
// its files (`DigitalPaperInkFileWatch`), and one page is edited in one window at a time
// (`DigitalPaperEditorSessions`).

/// What an editor last loaded or saved of its page's files: each vault-relative path's SHA-256
/// (nil: the file was absent).
public struct DigitalPaperInkFileBase: Equatable, Sendable {
  public var hashes: [String: String?]

  public init(hashes: [String: String?]) {
    self.hashes = hashes
  }

  public static func hash(_ data: Data?) -> String? {
    data.map { SHA256.hash(data: $0).map { String(format: "%02x", $0) }.joined() }
  }
}

/// The page's files on disk now (absent ones missing) and their base.
public struct DigitalPaperInkDiskState: Sendable {
  public var files: [String: Data]
  public var base: DigitalPaperInkFileBase

  public init(files: [String: Data], base: DigitalPaperInkFileBase) {
    self.files = files
    self.base = base
  }
}

public enum DigitalPaperEditorSaveOutcome: Sendable {
  /// Written; `base` is what the editor now holds on disk.
  case saved(DigitalPaperSavedInkDocument, base: DigitalPaperInkFileBase)
  /// A file changed on disk since the editor's base: nothing was written.
  case changedOnDisk(DigitalPaperInkDiskState)
}

extension DigitalPaperFileStore {
  /// The page files an editor saves: the sidecar and its PencilKit drawings.
  public static func editorPaths(paperId: String, header: Bool) -> [String] {
    [DigitalPaperInkDocument.sidecarPath(paperId: paperId), DigitalPaperBinaryFile.drawingPath(paperId: paperId)]
      + (header ? [DigitalPaperBinaryFile.drawingPath(paperId: paperId, header: true)] : [])
  }

  /// The files at `paths` as they are on disk now.
  public func inkDiskState(paths: [String]) -> DigitalPaperInkDiskState {
    var files: [String: Data] = [:]
    var hashes: [String: String?] = [:]
    for path in paths {
      let data = SurfacedMobileFailure.optional("mobile.digital_paper_ink_reconcile.data", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(path)) })
      files[path] = data
      hashes[path] = DigitalPaperInkFileBase.hash(data)
    }
    return DigitalPaperInkDiskState(files: files, base: DigitalPaperInkFileBase(hashes: hashes))
  }

  /// An editor's save: the sidecar and `binaries` written as one queue job, only while every
  /// one of those files is still what `base` says (compared inside the job, so no sync or
  /// other window can write between the check and the write). Otherwise nothing is written
  /// and the files on disk come back for the editor to merge.
  public func saveEditorInk(_ document: DigitalPaperInkDocument, binaries: [DigitalPaperBinaryFile], base: DigitalPaperInkFileBase) async throws -> DigitalPaperEditorSaveOutcome {
    let data = try document.encodedJSON()
    let sidecar = DigitalPaperInkDocument.sidecarPath(paperId: document.paperId)
    let paths = [sidecar] + binaries.map(\.relativePath)
    return try await writeQueue.perform(.batch, source: .external) { session in
      let disk = inkDiskState(paths: paths)
      for path in paths where disk.base.hashes[path] ?? nil != base.hashes[path] ?? nil {
        return .changedOnDisk(disk)
      }
      for binary in binaries {
        try session.write(binary.data, to: binary.relativePath)
      }
      let saved = try saveInkDocument(document, encoded: data, in: session)
      var written: [String: String?] = [sidecar: DigitalPaperInkFileBase.hash(data)]
      for binary in binaries { written[binary.relativePath] = DigitalPaperInkFileBase.hash(binary.data) }
      return .saved(saved, base: DigitalPaperInkFileBase(hashes: written))
    }
  }
}

/// Three-way merge of a page's items by id (regions, rows): what the other side added is kept,
/// what it deleted (and this side left unchanged) goes, an item this side changed keeps its
/// change, one only the other side changed takes theirs. Ours keep their order; theirs' new
/// items follow.
public func digitalPageThreeWayMerge<Item: Identifiable & Equatable>(base: [Item], ours: [Item], theirs: [Item]) -> [Item] where Item.ID: Hashable {
  let baseById = Dictionary(base.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  let theirsById = Dictionary(theirs.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  let oursIds = Set(ours.map(\.id))
  var merged: [Item] = []
  for item in ours {
    if let original = baseById[item.id] {
      guard let other = theirsById[item.id] else {
        // They deleted it: it goes unless we changed it.
        if item != original { merged.append(item) }
        continue
      }
      merged.append(item == original ? other : item)
    } else {
      merged.append(item)
    }
  }
  for item in theirs where !oursIds.contains(item.id) && baseById[item.id] == nil {
    merged.append(item)
  }
  return merged
}

/// One page edited in one window at a time (iPad multi-window): the first window to open a page
/// for editing holds it; another window opens it read-only (and follows the holder's saves)
/// until the holder closes it.
public final class DigitalPaperEditorSessions: Sendable {
  public static let shared = DigitalPaperEditorSessions()

  private let holders = Mutex<[String: UUID]>([:])

  public init() {}

  public static func key(root: URL, paperId: String) -> String {
    "\(VaultWriteQueue.canonicalKey(root))\u{0}\(paperId)"
  }

  /// A claim on editing `key`, or nil while another window holds it.
  public func claim(_ key: String) -> UUID? {
    holders.withLock { holders in
      guard holders[key] == nil else { return nil }
      let token = UUID()
      holders[key] = token
      return token
    }
  }

  public func release(_ key: String, token: UUID) {
    holders.withLock { if $0[key] == token { $0[key] = nil } }
  }

  public func isHeld(_ key: String) -> Bool { holders.withLock { $0[key] != nil } }
}

/// Whether a write the editor did not make touched its page: a vault write-queue change event
/// of its vault, or a sync's changed paths.
public enum DigitalPaperInkFileWatch {
  public static func touches(root: URL, paths: Set<String>, changedRoot: String, changedPaths: [String]) -> Bool {
    VaultWriteQueue.canonicalKey(URL(fileURLWithPath: changedRoot, isDirectory: true)) == VaultWriteQueue.canonicalKey(root)
      && changedPaths.contains { paths.contains($0.hasPrefix("/") ? String($0.dropFirst()) : $0) }
  }
}

#if canImport(PencilKit)
/// Three-way merge of a page's PencilKit drawing: strokes are matched by their transform- and
/// color-invariant identity (`digitalPageStrokeIdentityKey`; a duplicate key counts each
/// occurrence). A stroke the other side added is kept, one it erased (that this side kept
/// unchanged) goes, one only the other side moved or recolored takes theirs; this side's own
/// strokes and edits stay. This side's strokes keep their order; theirs' new strokes follow.
public func digitalPageMergedDrawing(base: PKDrawing, ours: PKDrawing, theirs: PKDrawing) -> PKDrawing {
  PKDrawing(strokes: digitalPageMergedStrokes(base: base.strokes, ours: ours.strokes, theirs: theirs.strokes))
}

/// `digitalPageMergedDrawing` over stroke lists (a `PKDrawing` can't be built on a macOS test host).
public func digitalPageMergedStrokes(base: [PKStroke], ours: [PKStroke], theirs: [PKStroke]) -> [PKStroke] {
  func keyed(_ strokes: [PKStroke]) -> [(key: String, stroke: PKStroke)] {
    var seen: [String: Int] = [:]
    return strokes.map { stroke in
      let identity = digitalPageStrokeIdentityKey(stroke)
      let nth = seen[identity, default: 0]
      seen[identity] = nth + 1
      return ("\(identity)#\(nth)", stroke)
    }
  }
  let baseStrokes = Dictionary(keyed(base).map { ($0.key, $0.stroke) }, uniquingKeysWith: { first, _ in first })
  let theirsKeyed = keyed(theirs)
  let theirsStrokes = Dictionary(theirsKeyed.map { ($0.key, $0.stroke) }, uniquingKeysWith: { first, _ in first })
  let oursKeyed = keyed(ours)
  let oursKeys = Set(oursKeyed.map(\.key))
  var merged: [PKStroke] = []
  for (key, stroke) in oursKeyed {
    guard let original = baseStrokes[key] else {
      merged.append(stroke)
      continue
    }
    let unchanged = digitalPageStrokeFingerprint(stroke) == digitalPageStrokeFingerprint(original)
    guard let other = theirsStrokes[key] else {
      if !unchanged { merged.append(stroke) }
      continue
    }
    merged.append(unchanged ? other : stroke)
  }
  for (key, stroke) in theirsKeyed where !oursKeys.contains(key) && baseStrokes[key] == nil {
    merged.append(stroke)
  }
  return merged
}

/// A PencilKit drawing from a page file (empty when absent or unreadable).
public func digitalPageDrawing(_ data: Data?) -> PKDrawing {
  data.flatMap { bytes in SurfacedMobileFailure.optional("mobile.digital_paper_ink_reconcile.pk_drawing", { try PKDrawing(data: bytes) }) } ?? PKDrawing()
}
#endif
