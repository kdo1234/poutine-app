import Clibgit2
import Foundation

/// Working-tree changes a sync merge must not throw away.
///
/// Every round commits local changes first (the preflight in
/// `LibGit2RepositoryAdapter.commitLocalChanges`), and the merge then checks out
/// the result with GIT_CHECKOUT_FORCE. But the working tree changes after the
/// preflight — the app saves a file while the round exchanges heads or transfers
/// (it writes without the sync lock) — and a kill -9 can leave a commit's files
/// staged but uncommitted. A full forced checkout reverted those edits and deleted
/// those files (found by the LAN chaos campaign). So the merge:
///
/// - checks out only the paths the merge result changes (`checkoutPaths`, within the
///   paths the two heads disagree on, `pathsChanged`, and `withPathspec`): nothing else
///   in the working tree is written or removed;
/// - stops before anything moves when one of those paths also changed locally
///   (`LibGit2RepositoryError.localChangesDuringSync`): the next round commits the
///   edit first and merges it like any other.
enum UncommittedWorkingTree {
  /// Paths that differ from HEAD in the index or the working tree (untracked included).
  static func changedPaths(repo: OpaquePointer) throws -> Set<String> {
    var options = git_status_options()
    guard git_status_options_init(&options, UInt32(GIT_STATUS_OPTIONS_VERSION)) == 0 else { return [] }
    options.show = GIT_STATUS_SHOW_INDEX_AND_WORKDIR
    options.flags = UInt32(GIT_STATUS_OPT_INCLUDE_UNTRACKED.rawValue | GIT_STATUS_OPT_RECURSE_UNTRACKED_DIRS.rawValue)
    var listPtr: OpaquePointer?
    guard git_status_list_new(&listPtr, repo, &options) == 0, let list = listPtr else {
      throw LibGit2RepositoryError.operationFailed("Unable to read the working tree before merging.")
    }
    defer { git_status_list_free(list) }
    var paths = Set<String>()
    for index in 0 ..< git_status_list_entrycount(list) {
      guard let entry = git_status_byindex(list, index)?.pointee else { continue }
      for delta in [entry.head_to_index, entry.index_to_workdir].compactMap({ $0?.pointee }) {
        for pathPtr in [delta.new_file.path, delta.old_file.path] {
          if let pathPtr { paths.insert(String(cString: pathPtr)) }
        }
      }
    }
    return paths
  }

  /// Runs `body` with `options` limited to exactly these paths (no pattern matching).
  static func withPathspec<T>(_ paths: Set<String>, options: inout git_checkout_options, _ body: (inout git_checkout_options) throws -> T) throws -> T {
    let cStrings: [UnsafeMutablePointer<CChar>?] = paths.sorted().map { strdup($0) }
    defer { cStrings.forEach { free($0) } }
    var pointers = cStrings
    return try pointers.withUnsafeMutableBufferPointer { buffer in
      options.paths = git_strarray(strings: buffer.baseAddress, count: buffer.count)
      options.checkout_strategy |= UInt32(GIT_CHECKOUT_DISABLE_PATHSPEC_MATCH.rawValue)
      defer { options.paths = git_strarray(strings: nil, count: 0) }
      return try body(&options)
    }
  }

  /// Paths whose content differs between two commits' trees (what a merge of them can change).
  static func pathsChanged(repo: OpaquePointer, from: inout git_oid, to: inout git_oid) throws -> Set<String> {
    let fromTree = try tree(repo: repo, &from)
    defer { git_tree_free(fromTree) }
    let toTree = try tree(repo: repo, &to)
    defer { git_tree_free(toTree) }
    var diffPtr: OpaquePointer?
    guard git_diff_tree_to_tree(&diffPtr, repo, fromTree, toTree, nil) == 0, let diff = diffPtr else {
      throw LibGit2RepositoryError.operationFailed("Unable to compare the merge heads.")
    }
    return paths(in: diff)
  }

  /// The paths of `touched` a merge's checkout writes: those whose entry in the merge result
  /// `index` differs from the local head's tree, and those `dirty` when the merge checked the
  /// working tree. A path only this device changed is in `touched` (the two heads disagree on
  /// it) but the merge keeps its bytes: checking it out wrote HEAD's bytes over a save that
  /// landed after that check (LAN helper chaos campaign, kill -9 seed 3: a note saved during
  /// the merge was lost on both devices).
  static func checkoutPaths(_ touched: Set<String>, dirty: Set<String>, asChecked: [String: String], repo: OpaquePointer, head: inout git_oid, result index: OpaquePointer) throws -> MergeCheckout {
    let headTree = try tree(repo: repo, &head)
    defer { git_tree_free(headTree) }
    var diffPtr: OpaquePointer?
    guard git_diff_tree_to_index(&diffPtr, repo, headTree, index, nil) == 0, let diff = diffPtr else {
      throw LibGit2RepositoryError.operationFailed("Unable to compare the merge result with the local head.")
    }
    return MergeCheckout(touched, changes: paths(in: diff), dirty: dirty, asChecked: asChecked)
  }

  /// The paths a merge's checkout writes, each only over the bytes the merge's check of the
  /// working tree saw (`keepingSaves`): the local head's, or for a path `rewritten`, dirty at
  /// that check (a pending merge's output, a held deletion's missing file), the digest it had.
  struct MergeCheckout {
    let paths: Set<String>
    /// Path to its digest at the merge's check (`PendingMergeFiles.digest(of:)`).
    let rewritten: [String: String]

    /// The paths of `touched` in `changes` (a fast-forward: all of them) or `dirty`. Every path
    /// of `touched` that was dirty is in `asChecked`: the merge stops on any other.
    init(_ touched: Set<String>, changes: Set<String>, dirty: Set<String>, asChecked: [String: String]) {
      rewritten = asChecked.filter { touched.contains($0.key) && dirty.contains($0.key) }
      paths = touched.intersection(changes).subtracting(dirty).union(rewritten.keys)
    }
  }

  /// What a checkout that keeps saves writes over: `commit`'s bytes, and for each path of
  /// `dirty` the bytes it held at the merge's check (its digest; "" for no file).
  struct Baseline {
    var commit: git_oid
    var dirty: [String: String] = [:]
  }

  /// Runs the checkout `body` for `paths`, SAFE against `baseline` with ALLOW_CONFLICTS: a file
  /// whose bytes are neither the baseline's nor the target's is skipped, not overwritten. That
  /// is a save that landed after the merge's check of the working tree, in the few ms before
  /// this checkout. It stays the local edit it is, as PendingCheckout's recovery keeps one after
  /// a kill (MergeWorkingTreeChaosTests); FORCE wrote the merge's bytes over it. A path of
  /// `baseline.dirty` whose digest changed since the check is a save too, kept without asking
  /// libgit2; the rest are written over the bytes the check saw. Returns the kept paths.
  static func keepingSaves(_ paths: Set<String>, over baseline: Baseline, repo: OpaquePointer, options: inout git_checkout_options, _ body: (inout git_checkout_options) throws -> Void) throws -> Set<String> {
    guard let workdir = git_repository_workdir(repo) else { throw LibGit2RepositoryError.operationFailed("The vault has no working tree.") }
    let root = URL(fileURLWithPath: String(cString: workdir), isDirectory: true)
    var saved = Set<String>()
    var asChecked: [String: Data?] = [:]
    for (path, digest) in baseline.dirty where paths.contains(path) {
      let file = root.appendingPathComponent(path)
      let bytes = FileManager.default.fileExists(atPath: file.path) ? try Data(contentsOf: file) : nil
      if PendingMergeFiles.digest(of: bytes) == digest { asChecked[path] = bytes } else { saved.insert(path) }
    }
    let written = paths.subtracting(saved)
    guard !written.isEmpty else { return saved }
    var commit = baseline.commit
    let commitTree = try tree(repo: repo, &commit)
    defer { git_tree_free(commitTree) }
    let baselineTree = try updated(commitTree, with: asChecked, repo: repo)
    defer { git_tree_free(baselineTree) }
    try forgetStatCache(written, repo: repo)
    let skipped = SkippedPaths()
    options.baseline = baselineTree
    options.checkout_strategy &= ~UInt32(GIT_CHECKOUT_FORCE.rawValue)
    options.checkout_strategy |= UInt32(GIT_CHECKOUT_SAFE.rawValue | GIT_CHECKOUT_ALLOW_CONFLICTS.rawValue)
    options.notify_flags = UInt32(GIT_CHECKOUT_NOTIFY_CONFLICT.rawValue)
    options.notify_cb = { _, path, _, _, _, payload in
      if let path, let payload { Unmanaged<SkippedPaths>.fromOpaque(payload).takeUnretainedValue().paths.insert(String(cString: path)) }
      return 0
    }
    defer { options.baseline = nil }
    try withExtendedLifetime(skipped) {
      options.notify_payload = Unmanaged.passUnretained(skipped).toOpaque()
      defer { options.notify_payload = nil }
      try withPathspec(written, options: &options, body)
    }
    return saved.union(skipped.paths)
  }

  /// `tree` with `files` (nil: no file) in place of its entries; the caller frees it.
  private static func updated(_ tree: OpaquePointer, with files: [String: Data?], repo: OpaquePointer) throws -> OpaquePointer {
    var oid = git_tree_id(tree).pointee
    let updates = try files.compactMap { path, bytes -> (git_tree_update_t, git_oid, git_filemode_t, String)? in
      var entry: OpaquePointer?
      let present = git_tree_entry_bypath(&entry, tree, path) == 0
      defer { git_tree_entry_free(entry) }
      guard let bytes else { return present ? (GIT_TREE_UPDATE_REMOVE, git_oid(), GIT_FILEMODE_BLOB, path) : nil }
      var blob = git_oid()
      let code = bytes.withUnsafeBytes { git_blob_create_from_buffer(&blob, repo, $0.baseAddress, bytes.count) }
      guard code == 0 else { throw LibGit2RepositoryError.operationFailed("Unable to read a file the merge rewrites.") }
      return (GIT_TREE_UPDATE_UPSERT, blob, present ? git_tree_entry_filemode(entry) : GIT_FILEMODE_BLOB, path)
    }
    if !updates.isEmpty {
      let cPaths = updates.map { strdup($0.3) }
      defer { cPaths.forEach { free($0) } }
      var changes = zip(updates, cPaths).map { git_tree_update(action: $0.0, id: $0.1, filemode: $0.2, path: $1) }
      guard git_tree_create_updated(&oid, repo, tree, changes.count, &changes) == 0 else {
        throw LibGit2RepositoryError.operationFailed("Unable to describe the working tree the merge checked.")
      }
    }
    var result: OpaquePointer?
    guard git_tree_lookup(&result, repo, &oid) == 0, let result else { throw LibGit2RepositoryError.operationFailed("Unable to read a merge tree.") }
    return result
  }

  /// libgit2's SAFE check, like status, trusts a path's index entry when the file has the
  /// entry's size and mtime (to the ns): a save that matched both looked like the entry's bytes
  /// and was overwritten, and status then never saw it (MergeWorkingTreeChaosTests, same stat).
  /// Clearing those entries' stat makes the checkout and the next status read the file. The
  /// entries' content is unchanged.
  private static func forgetStatCache(_ paths: Set<String>, repo: OpaquePointer) throws {
    var indexPtr: OpaquePointer?
    guard git_repository_index(&indexPtr, repo) == 0, let index = indexPtr else {
      throw LibGit2RepositoryError.operationFailed("Unable to open the git index before merging.")
    }
    defer { git_index_free(index) }
    var cleared = false
    for path in paths {
      guard let entry = git_index_get_bypath(index, path, 0) else { continue }
      try requireSafeIndexPath(path)
      var unstated = entry.pointee
      unstated.ctime = git_index_time(seconds: 0, nanoseconds: 0)
      unstated.mtime = git_index_time(seconds: 0, nanoseconds: 0)
      unstated.file_size = 0
      guard git_index_add(index, &unstated) == 0 else { throw LibGit2RepositoryError.operationFailed("Unable to update the git index before merging.") }
      cleared = true
    }
    if cleared, git_index_write(index) != 0 { throw LibGit2RepositoryError.operationFailed("Unable to write the git index before merging.") }
  }

  private final class SkippedPaths {
    var paths = Set<String>()
  }

  /// The tree of commit `oid`; the caller frees it.
  static func tree(repo: OpaquePointer, _ oid: inout git_oid) throws -> OpaquePointer {
    var commit: OpaquePointer?
    guard git_commit_lookup(&commit, repo, &oid) == 0, let commit else { throw LibGit2RepositoryError.operationFailed("Unable to read a merge head.") }
    defer { git_commit_free(commit) }
    var tree: OpaquePointer?
    guard git_commit_tree(&tree, commit) == 0, let tree else { throw LibGit2RepositoryError.operationFailed("Unable to read a merge tree.") }
    return tree
  }

  /// Both sides of every delta in `diff`, which it frees.
  private static func paths(in diff: OpaquePointer) -> Set<String> {
    defer { git_diff_free(diff) }
    var paths = Set<String>()
    for index in 0 ..< git_diff_num_deltas(diff) {
      guard let delta = git_diff_get_delta(diff, index)?.pointee else { continue }
      for pathPtr in [delta.new_file.path, delta.old_file.path] {
        if let pathPtr { paths.insert(String(cString: pathPtr)) }
      }
    }
    return paths
  }
}
