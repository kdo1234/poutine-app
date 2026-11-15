import Clibgit2
import Foundation
import PoutineSyncCore

/// Structured "recursive" merge base for criss-cross histories (F2 fuzzer).
///
/// Gossip sync routinely produces histories with SEVERAL merge bases (two
/// devices merged each other). `git_merge_commits` then builds a virtual base
/// by LINE-merging the bases, which conflicts whenever two devices edited
/// adjacent TOML fields — leaving a marker-laden base that makes every
/// one-sided field edit look two-sided. For structured objects (`.toml` /
/// `.md`) this recomputes the base the way the structured resolver would:
/// fold the bases' versions of the path pairwise, each against THEIR own
/// (recursive) base, with the merge engine (`MergeEngine`, the one TS engine).
/// A field the bases themselves disagree on becomes "unknown" in the virtual base
/// (`PoutineConflictResolver.virtualBaseMerge`), so only that field can conflict.
/// Returns nil when there is at most one base or a base can't be merged field by
/// field (the caller keeps libgit2's base).
enum StructuredVirtualBase {
  static let maxDepth = 4

  static func rebase(_ conflicts: [ConflictRecord], repo: OpaquePointer, ours: git_oid, theirs: git_oid) -> [ConflictRecord] {
    let bases = mergeBases(repo: repo, ours, theirs)
    guard bases.count > 1 else { return conflicts }
    return conflicts.map { conflict in
      guard conflict.field == nil, conflict.path.hasSuffix(".toml") || conflict.path.hasSuffix(".md"),
            let base = virtualBaseText(path: conflict.path, objectType: conflict.objectType, commits: bases, repo: repo, depth: 0) else {
        return conflict
      }
      var rebased = conflict
      rebased.baseValue = base
      rebased.baseSide = ConflictSide.reading(Data(base.utf8)).side
      return rebased
    }
  }

  private static func virtualBaseText(path: String, objectType: String, commits: [git_oid], repo: OpaquePointer, depth: Int) -> String? {
    guard let first = commits.first else { return nil }
    var accumulated = text(path: path, at: first, repo: repo) ?? ""
    var accumulatedCommit = first
    for next in commits.dropFirst() {
      let nextText = text(path: path, at: next, repo: repo) ?? ""
      if nextText.unicodeScalars.elementsEqual(accumulated.unicodeScalars) { continue }
      guard depth < maxDepth else { return nil }
      let pairBases = mergeBases(repo: repo, accumulatedCommit, next)
      let pairBase = pairBases.isEmpty ? "" : (pairBases.count == 1
        ? text(path: path, at: pairBases[0], repo: repo) ?? ""
        : virtualBaseText(path: path, objectType: objectType, commits: pairBases, repo: repo, depth: depth + 1))
      guard let pairBase else { return nil }
      // Bases that disagree on a field keep "unknown" there (not a marker-laden base that
      // turns the whole object into one conflict and loses every other field's edits).
      guard let merged = PoutineConflictResolver.virtualBaseMerge(path: path, base: pairBase, ours: accumulated, theirs: nextText) else { return nil }
      accumulated = merged
      accumulatedCommit = next
    }
    return accumulated
  }

  /// All merge bases, sorted by oid so the fold is deterministic on every device.
  private static func mergeBases(repo: OpaquePointer, _ a: git_oid, _ b: git_oid) -> [git_oid] {
    var one = a, two = b
    var array = git_oidarray()
    guard git_merge_bases(&array, repo, &one, &two) == 0 else { return [] }
    defer { git_oidarray_dispose(&array) }
    guard let ids = array.ids else { return [] }
    return (0 ..< array.count).map { ids[$0] }.sorted { hex($0) < hex($1) }
  }

  private static func text(path: String, at commitOid: git_oid, repo: OpaquePointer) -> String? {
    var oid = commitOid
    var commit: OpaquePointer?
    guard git_commit_lookup(&commit, repo, &oid) == 0, let commit else { return nil }
    defer { git_commit_free(commit) }
    var tree: OpaquePointer?
    guard git_commit_tree(&tree, commit) == 0, let tree else { return nil }
    defer { git_tree_free(tree) }
    var entry: OpaquePointer?
    guard git_tree_entry_bypath(&entry, tree, path) == 0, let entry else { return nil }
    defer { git_tree_entry_free(entry) }
    var blobOid = git_tree_entry_id(entry).pointee
    var blob: OpaquePointer?
    guard git_blob_lookup(&blob, repo, &blobOid) == 0, let blob else { return nil }
    defer { git_blob_free(blob) }
    let size = git_blob_rawsize(blob)
    guard size > 0, let raw = git_blob_rawcontent(blob) else { return "" }
    return String(bytes: UnsafeRawBufferPointer(start: raw, count: Int(size)), encoding: .utf8)
  }

  private static func hex(_ oid: git_oid) -> String {
    withUnsafeBytes(of: oid.id) { $0.map { String(format: "%02x", $0) }.joined() }
  }
}
