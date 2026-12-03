import Foundation
import Clibgit2
import PoutineFileProtection
import PoutineSyncCore
import Synchronization
#if os(Windows)
import WinSDK
#endif

/// One recursive lock per repository path, shared by every `BundledLibGit2RepositoryDriver`.
/// A relay round and a LAN round each have their own actor, so the actor alone does not
/// serialize them. libgit2 closes `index.lock` and then renames it; a sweep on the other
/// actor can delete that lock and the rename then moves the other writer's partial lock
/// onto `.git/index` (`invalid data in index - invalid entry`). A reader can also stat the
/// index and then read a replacement of a different size. Held for each open repository,
/// and dropped across `await` (the continuation may resume on another thread).
enum RepoGitLock {
  private struct Registry {
    var locks: [String: PathLock] = [:]
    /// The lock each open repository holds, by its libgit2 handle's address.
    var held: [UInt: PathLock] = [:]
  }

  private static let registry = Mutex(Registry())

  static func key(for repoPath: URL) -> String { InProcessRepoWriteLock(repoPath: repoPath).key }

  static func lock(for repoPath: URL) -> PathLock {
    let key = key(for: repoPath)
    return registry.withLock { registry in
      if let existing = registry.locks[key] { return existing }
      let created = PathLock(key: key)
      registry.locks[key] = created
      return created
    }
  }

  // periphery:ignore - read by RelayLanInterleavingTests
  static func isOwnedByCurrentThread(_ repoPath: URL) -> Bool {
    lock(for: repoPath).isOwnedByCurrentThread
  }

  static func note(_ repo: OpaquePointer, _ pathLock: PathLock) {
    let handle = Self.handle(repo)
    registry.withLock { $0.held[handle] = pathLock }
  }

  static func suspend(_ repo: OpaquePointer) {
    guard let pathLock = lookup(repo) else { return }
    pathLock.unlock()
  }

  static func resume(_ repo: OpaquePointer, onBlock: (@Sendable (String) -> Void)? = nil) {
    guard let pathLock = lookup(repo) else { return }
    pathLock.lock(onBlock: onBlock)
  }

  /// Drops the mapping and returns the lock still held, so the caller can free the
  /// repository before unlocking.
  static func take(_ repo: OpaquePointer) -> PathLock? {
    let handle = Self.handle(repo)
    return registry.withLock { $0.held.removeValue(forKey: handle) }
  }

  private static func lookup(_ repo: OpaquePointer) -> PathLock? {
    let handle = Self.handle(repo)
    return registry.withLock { $0.held[handle] }
  }

  private static func handle(_ repo: OpaquePointer) -> UInt { UInt(bitPattern: UnsafeMutableRawPointer(repo)) }

  final class PathLock: Sendable {
    /// The holding thread, by its `pthread_t` address (`pthread_equal` compares those on Darwin).
    private struct Owner {
      var thread: UInt?
      var depth = 0
    }

    private static var currentThread: UInt {
      #if os(Windows)
      UInt(GetCurrentThreadId())
      #elseif os(Linux)
      // Glibc's pthread_t is an integer id, not a pointer.
      pthread_self()
      #else
      UInt(bitPattern: pthread_self())
      #endif
    }

    let key: String
    private let ns = NSRecursiveLock()
    private let owner = Mutex(Owner())

    init(key: String) { self.key = key }

    // periphery:ignore - read through RepoGitLock.isOwnedByCurrentThread
    var isOwnedByCurrentThread: Bool {
      owner.withLock { owner in
        let me = Self.currentThread
        return owner.depth > 0 && owner.thread == me
      }
    }

    /// `onBlock` (tests only) runs on this thread when it is about to block because another holds `key`.
    func lock(onBlock: (@Sendable (String) -> Void)? = nil) {
      let me = Self.currentThread
      let reentered = owner.withLock { owner -> Bool in
        guard owner.depth > 0, owner.thread == me else { return false }
        owner.depth += 1
        return true
      }
      if reentered {
        ns.lock()
        return
      }
      if !ns.`try`() {
        onBlock?(key)
        ns.lock()
      }
      owner.withLock { owner in
        owner.depth += 1
        owner.thread = me
      }
    }

    func unlock() {
      ns.unlock()
      owner.withLock { owner in
        owner.depth -= 1
        if owner.depth == 0 { owner.thread = nil }
      }
    }
  }
}

/// The exclusion rules handed to `git_index_add_all`'s C callback as its payload.
private final class StageExclusions {
  let paths: [String]
  init(_ paths: [String]) { self.paths = paths }
  func excludes(_ path: String) -> Bool { GitRefPolicy.pathMatchesVaultGitExclusion(path, paths) }
}

private struct PoutineGitPackBundleHeader: Codable, Equatable {
  static let format = "poutine.git.pack.v1"

  var format: String
  var branch: String
  var baseCommit: String?
  var headCommit: String
  var packHash: String
  var packByteLength: Int
  var packSHA256: String
  /// The erases this device took that the head holds (ERASE-LAN): the receiver verifies each
  /// against its copy of the sender's history before it rewrites that copy.
  var erasures: [RemoteHistoryErasure]? = nil
  var digest: String?

  func computedDigest() -> String {
    let payload = [
      format,
      branch,
      baseCommit ?? "",
      headCommit,
      packHash,
      String(packByteLength),
      packSHA256,
    ].joined(separator: "\n") + (erasures ?? []).map(\.message).joined()
    return SHA256.hash(data: Data(payload.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  func withDigest() -> PoutineGitPackBundleHeader {
    var copy = self
    copy.digest = computedDigest()
    return copy
  }
}

private struct PoutineGitPackBundle: Equatable {
  static let magic = Data("POUTINEPACK1\n".utf8)

  var header: PoutineGitPackBundleHeader
  var pack: Data

  var branch: String { header.branch }
  var baseCommit: String? { header.baseCommit }
  var headCommit: String { header.headCommit }
  var packHash: String { header.packHash }
}

public actor BundledLibGit2RepositoryDriver: LibGit2RepositoryDriver {
  /// Upper bound on objects in a single imported pack (decompression-bomb guard).
  let maxPackObjects: UInt32
  /// Upper bound on the expanded size of the blobs one import brings in (SY5).
  let maxImportedBlobBytes: Int
  /// Tests only: runs at each step of a branch move. Throwing at `.beforeCheckout` leaves
  /// the vault as a kill -9 between the ref move and its checkout leaves it (PendingCheckout);
  /// `.beforeRefMove` lets a test move the branch the way a writer outside the lock would.
  private let branchMoveHook: (@Sendable (BranchMoveStep) throws -> Void)?
  /// Tests only: runs after the repository is open, while `RepoGitLock` is held.
  private let duringOpen: (@Sendable (URL) -> Void)?
  /// Tests only: runs on the thread about to block because another holds the path's `RepoGitLock`.
  private let onBlock: (@Sendable (String) -> Void)?

  /// `.beforeMergeOutput`: before a merge that stopped on conflicts writes its clean changes;
  /// `.afterMergeOutput`: just after, before its resolver runs.
  /// `.forkTake`: just after that step of a "Use the peer's" answer (PendingForkTake).
  enum BranchMoveStep: Sendable, Equatable { case beforeRefMove, beforeCheckout, beforeMergeOutput, afterMergeOutput, forkTake(ForkTakeStep) }
  /// The steps of `finishForkTake`, in order; `.recorded` is the record written before them.
  enum ForkTakeStep: Sendable, CaseIterable { case recorded, kept, restored, removed, filesForgotten, pendingDropped, incomingDropped, questionSettled, conflictsSettled }

  /// Who holds a git lock, for the sweep: the walk of every process, or a test's own.
  private let lockScan: GitIndexLockRecovery.ProcessScan

  public init(maxPackObjects: UInt32 = 250_000, maxImportedBlobBytes: Int = BundledLibGit2RepositoryDriver.defaultMaxImportedBlobBytes) {
    self.init(maxPackObjects: maxPackObjects, maxImportedBlobBytes: maxImportedBlobBytes, branchMoveHook: nil, duringOpen: nil)
  }

  init(maxPackObjects: UInt32 = 250_000, maxImportedBlobBytes: Int = BundledLibGit2RepositoryDriver.defaultMaxImportedBlobBytes, branchMoveHook: (@Sendable (BranchMoveStep) throws -> Void)?, duringOpen: (@Sendable (URL) -> Void)? = nil, onBlock: (@Sendable (String) -> Void)? = nil, lockScan: @escaping GitIndexLockRecovery.ProcessScan = GitIndexLockRecovery.macProcessScan) {
    self.lockScan = lockScan
    LibGit2Runtime.initialize()
    self.maxPackObjects = maxPackObjects
    self.maxImportedBlobBytes = maxImportedBlobBytes
    self.branchMoveHook = branchMoveHook
    self.duringOpen = duringOpen
    self.onBlock = onBlock
  }

  public func ensureRepository(at repoPath: URL, mainBranch: String, deviceBranch: String) async throws {
    let repo = try openOrInitializeRepository(at: repoPath)
    defer { closeRepository(repo) }
    try ensureHead(repo: repo, branch: deviceBranch)
  }

  public func hasWorkingTreeChanges(repoPath: URL) async throws -> Bool {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    var options = git_status_options()
    try LibGit2Call.check(git_status_options_init(&options, UInt32(GIT_STATUS_OPTIONS_VERSION)), "Unable to initialize git status options.")
    options.show = GIT_STATUS_SHOW_INDEX_AND_WORKDIR
    options.flags = UInt32(GIT_STATUS_OPT_INCLUDE_UNTRACKED.rawValue | GIT_STATUS_OPT_RECURSE_UNTRACKED_DIRS.rawValue)

    var statusList: OpaquePointer?
    try LibGit2Call.check(git_status_list_new(&statusList, repo, &options), "Unable to read git status.")
    defer { git_status_list_free(statusList) }
    return git_status_list_entrycount(statusList) > 0
  }

  public func worktreeDeletedPaths(repoPath: URL) async throws -> [String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var options = git_status_options()
    try LibGit2Call.check(git_status_options_init(&options, UInt32(GIT_STATUS_OPTIONS_VERSION)), "Unable to initialize git status options.")
    options.show = GIT_STATUS_SHOW_INDEX_AND_WORKDIR
    var statusList: OpaquePointer?
    try LibGit2Call.check(git_status_list_new(&statusList, repo, &options), "Unable to read git status.")
    defer { git_status_list_free(statusList) }
    let deletedFlags = GIT_STATUS_WT_DELETED.rawValue | GIT_STATUS_INDEX_DELETED.rawValue
    var deleted: [String] = []
    for position in 0..<git_status_list_entrycount(statusList) {
      guard let entry = git_status_byindex(statusList, position)?.pointee, entry.status.rawValue & deletedFlags != 0 else { continue }
      let delta = (entry.status.rawValue & GIT_STATUS_INDEX_DELETED.rawValue != 0 ? entry.head_to_index : entry.index_to_workdir)?.pointee
      guard let pathPointer = delta?.old_file.path else { continue }
      let path = String(cString: pathPointer)
      if !FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(path).path) { deleted.append(path) }
    }
    return deleted.sorted()
  }

  public func stageAllVaultFiles(repoPath: URL, excluding excludedPaths: [String]) async throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    var index: OpaquePointer?
    try LibGit2Call.check(git_repository_index(&index, repo), "Unable to open git index.")
    defer { git_index_free(index) }

    let allPath = strdup("*")
    defer { free(allPath) }
    var allPathPointer = allPath
    try withUnsafeMutablePointer(to: &allPathPointer) { pointer in
      var pathspec = git_strarray(strings: pointer, count: 1)
      // `git_index_add_all` stages new and modified files but does NOT
      // remove index entries whose worktree counterpart was deleted. Without
      // a follow-up `git_index_update_all`, deletions performed via
      // `deleteFile` never make it into the commit — the file disappears
      // from disk but git keeps shipping the old version to other devices.
      // `git_index_add_all` stats each path it adds. An excluded path is skipped before that
      // stat, not only dropped from the index below: a writer's temp file (`.ptmp-…`, renamed
      // over its target a moment later) otherwise failed the whole stage with "could not find
      // … to stat" when a vault write landed during it.
      let excluded = StageExclusions(excludedPaths)
      try withExtendedLifetime(excluded) {
        try LibGit2Call.check(git_index_add_all(index, &pathspec, UInt32(GIT_INDEX_ADD_DEFAULT.rawValue), { path, _, payload in
          guard let path, let payload else { return 0 }
          return Unmanaged<StageExclusions>.fromOpaque(payload).takeUnretainedValue().excludes(String(cString: path)) ? 1 : 0
        }, Unmanaged.passUnretained(excluded).toOpaque()), "Unable to stage vault files.")
      }
      try LibGit2Call.check(git_index_update_all(index, &pathspec, nil, nil), "Unable to stage vault deletions.")
    }
    if FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(".gitignore").path) {
      try LibGit2Call.check(git_index_add_bypath(index, ".gitignore"), "Unable to stage vault gitignore.")
    }
    // Drop every staged path the shared exclusion rules match (case-insensitive exact
    // file, vault-root directory, or `**/name`), so the committer and the import check agree.
    var excludedFromIndex: [String] = []
    for position in 0..<git_index_entrycount(index) {
      guard let entry = git_index_get_byindex(index, position), let cPath = entry.pointee.path else { continue }
      let path = String(cString: cPath)
      if isExcludedTreePath(path, excludedPaths) { excludedFromIndex.append(path) }
    }
    for path in excludedFromIndex { _ = git_index_remove_bypath(index, path) }
    try LibGit2Call.check(git_index_write(index), "Unable to write git index.")
  }

  /// True if HEAD's committed tree on `branch` still contains a path under any of
  /// `excludedPaths`. Such paths (e.g. a `logs/` file committed before the path
  /// was excluded) ride along in every exported bundle and the receiving peer
  /// rejects the import as non-syncable. Detecting them lets `commitLocalChanges`
  /// drop them via a forward commit even when the working tree is otherwise clean.
  public func hasTrackedExcludedPaths(repoPath: URL, branch: String, excluding excludedPaths: [String]) async throws -> Bool {
    guard !excludedPaths.isEmpty else { return false }
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    guard var treeOid = try currentTreeId(repo: repo, branch: branch) else { return false }
    var treePtr: OpaquePointer?
    guard git_tree_lookup(&treePtr, repo, &treeOid) == 0, let tree = treePtr else { return false }
    defer { git_tree_free(tree) }
    return treeContainsExcludedPath(tree, prefix: "", repo: repo, excludedPaths: excludedPaths)
  }

  /// The shared exclusion rules (case-insensitive): a vault-root directory, an exact file,
  /// or a `**/name` at any depth. Same answer as `GitRefPolicy.isDerivedIndexPath`.
  private func isExcludedTreePath(_ path: String, _ excludedPaths: [String]) -> Bool {
    GitRefPolicy.pathMatchesVaultGitExclusion(path, excludedPaths)
  }

  private func treeContainsExcludedPath(_ tree: OpaquePointer, prefix: String, repo: OpaquePointer, excludedPaths: [String]) -> Bool {
    let count = git_tree_entrycount(tree)
    for i in 0..<count {
      guard let entry = git_tree_entry_byindex(tree, i) else { continue }
      let name = git_tree_entry_name(entry).map { String(cString: $0) } ?? ""
      let fullPath = prefix.isEmpty ? name : "\(prefix)/\(name)"
      // A matching directory short-circuits before recursing into it.
      if isExcludedTreePath(fullPath, excludedPaths) { return true }
      if git_tree_entry_filemode(entry) == GIT_FILEMODE_TREE {
        guard let oidPtr = git_tree_entry_id(entry) else { continue }
        var subOid = oidPtr.pointee
        var subtreePtr: OpaquePointer?
        guard git_tree_lookup(&subtreePtr, repo, &subOid) == 0, let subtree = subtreePtr else { continue }
        defer { git_tree_free(subtree) }
        if treeContainsExcludedPath(subtree, prefix: fullPath, repo: repo, excludedPaths: excludedPaths) { return true }
      }
    }
    return false
  }

  public func commit(repoPath: URL, message: String, identity: GitCommitIdentity, branch: String) async throws -> String? {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    var index: OpaquePointer?
    try LibGit2Call.check(git_repository_index(&index, repo), "Unable to open git index.")
    defer { git_index_free(index) }

    var treeId = git_oid()
    try LibGit2Call.check(git_index_write_tree(&treeId, index), "Unable to write git tree.")

    if let currentTreeId = try currentTreeId(repo: repo, branch: branch), LibGit2Call.oidEquals(treeId, currentTreeId) {
      return nil
    }

    var tree: OpaquePointer?
    try LibGit2Call.check(git_tree_lookup(&tree, repo, &treeId), "Unable to read git tree.")
    defer { git_tree_free(tree) }

    var signature: UnsafeMutablePointer<git_signature>?
    try LibGit2Call.check(git_signature_now(&signature, identity.name, identity.email), "Unable to create git signature.")
    defer { git_signature_free(signature) }

    let refName = refName(for: branch)
    var commitId = git_oid()
    if var parentId = try currentCommitId(repo: repo, branch: branch) {
      var parent: OpaquePointer?
      try LibGit2Call.check(git_commit_lookup(&parent, repo, &parentId), "Unable to read parent commit.")
      defer { git_commit_free(parent) }
      var parentPointer = parent
      try LibGit2Call.check(
        git_commit_create(&commitId, repo, refName, signature, signature, nil, message, tree, 1, &parentPointer),
        "Unable to create git commit."
      )
    } else {
      try LibGit2Call.check(
        git_commit_create(&commitId, repo, refName, signature, signature, nil, message, tree, 0, nil),
        "Unable to create initial git commit."
      )
    }
    try ensureHead(repo: repo, branch: branch)
    return LibGit2Call.oidHex(commitId)
  }

  public func refs(repoPath: URL, names: [String]) async throws -> [String: String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var result: [String: String] = [:]
    for name in names {
      if let oid = try currentCommitId(repo: repo, branch: name) {
        result[name] = LibGit2Call.oidHex(oid)
      }
    }
    return result
  }

  public func resetIndexPaths(repoPath: URL, branch: String, paths: [String]) async throws {
    guard !paths.isEmpty else { return }
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    try resetIndexPaths(repo: repo, branch: branch, paths: paths)
  }

  /// Puts `paths` back to `branch` in the index only. The worktree is left as it is.
  /// Exact names only. libgit2's `git_reset_default` (still in 1.9.7) copies the path list
  /// into a diff with `GIT_DIFF_REVERSE` and does not set `GIT_DIFF_DISABLE_PATHSPEC_MATCH`,
  /// so a pending path `*` or `note` also rewrites `note/child.md` and any other match.
  private func resetIndexPaths(repo: OpaquePointer, branch: String, paths: [String]) throws {
    guard !paths.isEmpty else { return }
    guard var headId = try currentCommitId(repo: repo, branch: branch) else { return }
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &headId), "Unable to read the commit to reset index paths to.")
    let commit = try unwrap(commitPtr, "No commit to reset index paths to.")
    defer { git_commit_free(commit) }
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, commit), "Unable to read the tree to reset index paths to.")
    let tree = try unwrap(treePtr, "No tree to reset index paths to.")
    defer { git_tree_free(tree) }
    var indexPtr: OpaquePointer?
    try LibGit2Call.check(git_repository_index(&indexPtr, repo), "Unable to open git index.")
    let index = try unwrap(indexPtr, "No git index to reset.")
    defer { git_index_free(index) }
    for path in paths {
      try resetIndexPathExactly(index: index, tree: tree, path: path)
    }
    try LibGit2Call.check(git_index_write(index), "Unable to write git index.")
  }

  /// One index path, matched literally against `tree`. A tree entry at this name is not a blob,
  /// and it does not stand in for paths underneath it.
  private func resetIndexPathExactly(index: OpaquePointer, tree: OpaquePointer, path: String) throws {
    try requireSafeIndexPath(path)
    var entryPtr: OpaquePointer?
    let lookup = git_tree_entry_bypath(&entryPtr, tree, path)
    if lookup == GIT_ENOTFOUND.rawValue {
      try removeIndexPathIfPresent(index, path)
      return
    }
    try LibGit2Call.check(lookup, "Unable to read \(path) in the reset tree.")
    let treeEntry = try unwrap(entryPtr, "No tree entry for \(path).")
    defer { git_tree_entry_free(treeEntry) }
    let mode = git_tree_entry_filemode(treeEntry)
    guard let oidPtr = git_tree_entry_id(treeEntry), isIndexFileMode(mode) else {
      try removeIndexPathIfPresent(index, path)
      return
    }
    let addCode = path.withCString { cPath -> Int32 in
      var indexEntry = git_index_entry()
      indexEntry.mode = UInt32(mode.rawValue)
      indexEntry.id = oidPtr.pointee
      indexEntry.path = cPath
      return git_index_add(index, &indexEntry)
    }
    try LibGit2Call.check(addCode, "Unable to reset index entry \(path).")
  }

  private func isIndexFileMode(_ mode: git_filemode_t) -> Bool {
    mode == GIT_FILEMODE_BLOB
      || mode == GIT_FILEMODE_BLOB_EXECUTABLE
      || mode == GIT_FILEMODE_LINK
      || mode == GIT_FILEMODE_COMMIT
  }

  private func removeIndexPathIfPresent(_ index: OpaquePointer, _ path: String) throws {
    let code = git_index_remove_bypath(index, path)
    if code == GIT_ENOTFOUND.rawValue { return }
    try LibGit2Call.check(code, "Unable to remove \(path) from the index.")
  }

  /// Stages the worktree bytes of `paths` (a deletion when the file is gone). Excluded paths are skipped.
  private func stageWorktreePaths(repo: OpaquePointer, paths: Set<String>, excluding excludedPaths: [String]) throws {
    let included = paths.filter { !isExcludedTreePath($0, excludedPaths) }
    guard !included.isEmpty else { return }
    var index: OpaquePointer?
    try LibGit2Call.check(git_repository_index(&index, repo), "Unable to open git index.")
    defer { git_index_free(index) }
    guard let index, let workdir = git_repository_workdir(repo) else { return }
    let root = URL(fileURLWithPath: String(cString: workdir), isDirectory: true)
    for path in included.sorted() {
      if FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path) {
        // `git_index_add_bypath` adds a path even when an ignore rule (the repo's `.git/info/exclude`
        // keeps a shared vault's `chat/` out) matches it, so ask first.
        var ignored: Int32 = 0
        if git_ignore_path_is_ignored(&ignored, repo, path) == 0, ignored != 0 { continue }
        try LibGit2Call.check(git_index_add_bypath(index, path), "Unable to stage \(path).")
      } else {
        _ = git_index_remove_bypath(index, path)
      }
    }
    try LibGit2Call.check(git_index_write(index), "Unable to write git index.")
  }

  public func listRefs(repoPath: URL, prefix: String) async throws -> [String: String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var iteratorPtr: UnsafeMutablePointer<git_reference_iterator>?
    try LibGit2Call.check(git_reference_iterator_new(&iteratorPtr, repo), "Unable to list git references.")
    guard let iterator = iteratorPtr else {
      throw LibGit2RepositoryError.operationFailed("No git reference iterator was created.")
    }
    defer { git_reference_iterator_free(iterator) }

    var result: [String: String] = [:]
    while true {
      var referencePtr: OpaquePointer?
      let code = git_reference_next(&referencePtr, iterator)
      if code == GIT_ITEROVER.rawValue { break }
      try LibGit2Call.check(code, "Unable to read git reference.")
      guard let reference = referencePtr else { continue }
      defer { git_reference_free(reference) }
      guard let namePointer = git_reference_name(reference) else { continue }
      let name = String(cString: namePointer)
      guard name.hasPrefix(prefix),
            let target = git_reference_target(reference) else { continue }
      result[name] = LibGit2Call.oidHex(target.pointee)
    }
    return result
  }

  /// Throws the refusal a restore would give for this repository's HEAD tree (`RestorableTreeRule`),
  /// naming the path. An unborn HEAD has no tree and passes.
  public func assertTreeRestorable(repoPath: URL) async throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var head = git_oid()
    guard git_reference_name_to_id(&head, repo, "HEAD") == 0 else { return }
    try rejectSymlinkOrGitlinkHead(repo)
  }

  /// The HEAD commit ("" when unborn) and `GitRepoArchiveSidecar.refsDigest` of every ref (SY13).
  public func refsState(repoPath: URL) async throws -> (headCommit: String, refsDigest: String) {
    let refs = try await listRefs(repoPath: repoPath, prefix: "refs/")
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var head = git_oid()
    let headCommit = git_reference_name_to_id(&head, repo, "HEAD") == 0 ? LibGit2Call.oidHex(head) : ""
    return (headCommit, GitRepoArchiveSidecar.refsDigest(headCommit: headCommit, refs: refs))
  }

  public func objectExists(repoPath: URL, commit: String) async throws -> Bool {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var oid = try LibGit2Call.parseOid(commit)
    var commitPtr: OpaquePointer?
    let code = git_commit_lookup(&commitPtr, repo, &oid)
    if code == GIT_ENOTFOUND.rawValue || code == GIT_EINVALIDSPEC.rawValue {
      return false
    }
    try LibGit2Call.check(code, "Unable to look up git commit.")
    git_commit_free(commitPtr)
    return true
  }

  public func isAncestor(repoPath: URL, ancestor: String, descendant: String) async throws -> Bool {
    if ancestor == descendant { return true }
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var ancestorOid = try LibGit2Call.parseOid(ancestor)
    var descendantOid = try LibGit2Call.parseOid(descendant)
    let code = git_graph_descendant_of(repo, &descendantOid, &ancestorOid)
    if code < 0 { try LibGit2Call.check(code, "Unable to check git ancestry.") }
    return code == 1
  }

  public func revList(repoPath: URL, from baseCommit: String?, to headCommit: String) async throws -> [String] {
    try await commits(repoPath: repoPath, reachableFrom: headCommit, hiding: baseCommit.map { [$0] } ?? [])
  }

  /// One revwalk: the commits `head` reaches that none of `hiding` reaches, newest first. The
  /// set a bundle of `head` that leaves out what `hiding` holds carries (a hidden commit this
  /// repository lacks is skipped).
  public func commits(repoPath: URL, reachableFrom headCommit: String, hiding: [String]) async throws -> [String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    var walk: OpaquePointer?
    try LibGit2Call.check(git_revwalk_new(&walk, repo), "Unable to create git revwalk.")
    defer { git_revwalk_free(walk) }
    git_revwalk_sorting(walk, UInt32(GIT_SORT_TOPOLOGICAL.rawValue | GIT_SORT_TIME.rawValue))

    var head = try LibGit2Call.parseOid(headCommit)
    try LibGit2Call.check(git_revwalk_push(walk, &head), "Unable to push revwalk head.")
    for hidden in hiding {
      var oid = try LibGit2Call.parseOid(hidden)
      // A commit this repository lacks is nothing to hide.
      var hiddenPtr: OpaquePointer?
      guard git_commit_lookup(&hiddenPtr, repo, &oid) == 0 else { continue }
      git_commit_free(hiddenPtr)
      try LibGit2Call.check(git_revwalk_hide(walk, &oid), "Unable to hide revwalk base.")
    }

    var commits: [String] = []
    var next = git_oid()
    while git_revwalk_next(&next, walk) == 0 {
      commits.append(LibGit2Call.oidHex(next))
    }
    return commits
  }

  public func createBundle(repoPath: URL, baseCommit: String?, headCommit: String, branch: String, hiding: [String], destination: URL) async throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var oid = try LibGit2Call.parseOid(headCommit)
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to look up bundle head commit.")
    let commit = try unwrap(commitPtr, "No commit for bundle head \(headCommit).")
    defer { git_commit_free(commit) }
    guard LibGit2Call.oidHex(oid) == headCommit else {
      throw LibGit2RepositoryError.operationFailed("Bundle head commit \(headCommit) is not available in this repository.")
    }

    let pack = try createPack(repo: repo, headCommit: headCommit, baseCommit: baseCommit, hiding: hiding)
    let erasures = try HistoryPathRewrite.erasures(repoPath: repoPath).filter { erasure in
      guard let erased = SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.call_594", { try LibGit2Call.parseOid(erasure.newHead) })else { return false }
      return LibGit2Call.oidEquals(erased, oid) || (SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.ancestor_595", { try isAncestor(repo: repo, ancestor: erased, descendant: oid) })) == true
    }
    let header = PoutineGitPackBundleHeader(
      format: PoutineGitPackBundleHeader.format,
      branch: branch,
      baseCommit: baseCommit,
      headCommit: headCommit,
      packHash: pack.hash,
      packByteLength: pack.data.count,
      packSHA256: BundleChunk.sha256Hex(pack.data),
      erasures: erasures.isEmpty ? nil : erasures
    ).withDigest()
    // A destination in a vault's `.poutine/` never recreates an absent vault folder (SYNC-3).
    try VaultRuntimeFolder.createDirectory(destination.deletingLastPathComponent())
    try VaultFileAccess.replace(encodePackBundle(header: header, packData: pack.data), at: destination)
  }

  @discardableResult
  public func compactReachableObjectsForBackup(repoPath: URL) async throws -> Bool {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    let commitRefs = try directCommitRefOids(repo: repo)
    guard !commitRefs.isEmpty else { return false }

    let pack = try createReachableRefsPack(repo: repo, refs: commitRefs)
    try verifyPack(pack.data, expectedHash: pack.hash, repo: repo)

    let packDirectory = repoPath.appendingPathComponent(".git/objects/pack", isDirectory: true)
    let tempDirectory = repoPath.appendingPathComponent(".git/objects/pack-tmp-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDirectory) } // best-effort: a temp file the next sweep removes
    try FileManager.default.createDirectory(at: tempDirectory, withIntermediateDirectories: true)
    let indexedHash = try indexPack(pack.data, repo: repo, outputDirectory: tempDirectory)
    guard indexedHash == pack.hash else {
      throw LibGit2RepositoryError.operationFailed("Backup compaction Git pack hash mismatch.")
    }

    try FileManager.default.createDirectory(at: packDirectory, withIntermediateDirectories: true)
    let entries = try FileManager.default.contentsOfDirectory(at: tempDirectory, includingPropertiesForKeys: nil)
    for source in entries {
      let destination = packDirectory.appendingPathComponent(source.lastPathComponent)
      if FileManager.default.fileExists(atPath: destination.path) { continue }
      try FileManager.default.moveItem(at: source, to: destination)
    }

    _ = try currentTreeId(repo: repo, branch: "main")
    return true
  }

  public func verifyBundle(_ bundleURL: URL, repoPath: URL) async throws {
    let bundle = try decodedVerifiedPackBundle(bundleURL)
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    try verifyPack(bundle.pack, expectedHash: bundle.packHash, repo: repo)
  }

  /// The pack of `bundleURL` (its signature verified) for `branch`, in the object store, and its
  /// head commit, whose tree passed `validateImportedTree`. No ref moves. A rejected pack is named in
  /// `rejected`: the caller removes it once the repository is closed, because Windows keeps a pack
  /// the repository has read from being deleted.
  private func importVerifiedPack(_ bundleURL: URL, repo: OpaquePointer, repoPath: URL, branch: String, rejected: inout [URL]) throws -> (bundle: PoutineGitPackBundle, head: git_oid) {
    let bundle = try decodedVerifiedPackBundle(bundleURL)
    guard bundle.branch == branch else {
      throw LibGit2RepositoryError.operationFailed("Sync bundle branch \(bundle.branch) does not match requested branch \(branch).")
    }
    let addedPackFiles = try importPack(bundle.pack, expectedHash: bundle.packHash, repo: repo, repoPath: repoPath)
    var oid = try LibGit2Call.parseOid(bundle.headCommit)
    do {
      var commitPtr: OpaquePointer?
      try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Imported bundle does not contain head commit \(bundle.headCommit).")
      git_commit_free(commitPtr)
      // Validate the imported tree BEFORE advancing any ref / force-checkout. A
      // paired-but-malicious peer's (validly signed) bundle could otherwise plant
      // symlinks (write-escape out of the vault) or privileged/derived paths
      // (.poutine, app settings) that GIT_CHECKOUT_FORCE would materialize.
      try validateImportedTree(commit: &oid, repo: repo, importedPackFiles: addedPackFiles)
    } catch {
      rejected = addedPackFiles
      throw error
    }
    return (bundle, oid)
  }

  public func importBundle(_ bundleURL: URL, repoPath: URL, remoteDeviceId: String, branch: String) async throws -> GitImportResult {
    try await importBundle(bundleURL, repoPath: repoPath, remoteDeviceId: remoteDeviceId, branch: branch, importHead: nil)
  }

  /// The erases `bundleURL` names (ERASE-LAN), read from its verified header.
  func bundleErasures(_ bundleURL: URL) throws -> [RemoteHistoryErasure] {
    try decodedVerifiedPackBundle(bundleURL).header.erasures ?? []
  }

  /// `bundleURL`'s pack in the object store (its head's tree validated) and its head, with no
  /// ref moved: what an erase the bundle names is verified against before the import.
  func importBundleObjects(_ bundleURL: URL, repoPath: URL, branch: String) throws -> String {
    var rejected: [URL] = []
    defer { Self.remove(rejected) }
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    return LibGit2Call.oidHex(try importVerifiedPack(bundleURL, repo: repo, repoPath: repoPath, branch: branch, rejected: &rejected).head)
  }

  /// `importHead`, when set, is the head the import ref takes instead of the bundle's: the
  /// bundle's head with an erase this device took rewritten into it (LanHistoryErasures).
  /// `peer`, when set (a paired device, not the remote relay), is asked about a head that forks
  /// from the one a conflict holds (FORK-CHOICE) instead of only refusing it.
  func importBundle(_ bundleURL: URL, repoPath: URL, remoteDeviceId: String, branch: String, importHead: String?, peer: PairedDevice? = nil) async throws -> GitImportResult {
    var rejected: [URL] = []
    defer { Self.remove(rejected) }
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    let imported = try importVerifiedPack(bundleURL, repo: repo, repoPath: repoPath, branch: branch, rejected: &rejected)
    let bundle = imported.bundle
    var oid = try importHead.map(LibGit2Call.parseOid) ?? imported.head
    let importedBranch = importedBranchName(remoteDeviceId: remoteDeviceId, branch: branch)
    let remoteTrackingBranch = GitRefPolicy.remoteTrackingBranch(deviceId: remoteDeviceId, branch: branch)
    let unchanged = { (held: String) in GitImportResult(branch: held, headCommit: bundle.headCommit, bundleBranch: bundle.branch, baseCommit: bundle.baseCommit) }
    // FORK-CHOICE: the user's answer about a forked head, when this device has one for the peer.
    let fork = try peer == nil ? nil : UnrelatedHistories.forked(id: remoteDeviceId, repoPath: repoPath)
    if let fork, try heldBy(repo: repo, fork.localHead, oid) {
      // The peer's head holds the parked head again (it took this device's resolution).
      try UnrelatedHistories.forget(id: remoteDeviceId, repoPath: repoPath)
      try setReference(repo: repo, UnrelatedHistories.incomingRef(device: remoteDeviceId), to: nil)
    }
    // A merge that stopped on conflicts holds the peer's head pending; resolving finalizes it.
    // A stale push (planned before that head was taken) of it or an ancestor of it brings
    // nothing new: the merge reads the pending head again. Moving the pending ref back made the
    // stale merge clean, finalize the older head and settle the conflicts (PENDING-BACK).
    if let pendingHead = try currentCommitId(repo: repo, branch: importedBranch) {
      if try LibGit2Call.oidEquals(pendingHead, oid) || isAncestor(repo: repo, ancestor: oid, descendant: pendingHead) {
        return unchanged(importedBranch)
      }
      // A head that forks from the pending one (they share a commit and neither holds the
      // other: the peer's history was rolled back past it, or the remote was restored or
      // rewritten) replaced it and dropped the pending commits the user had not resolved
      // (PENDING-FORK). Refused; the pending head stays. An erase rewrites the pending head
      // first (RemoteRelaySyncService.adoptErasures), so the erased head holds it. A head that
      // shares no commit with it still replaces it: the ref an unrelated history's refusal
      // left, which the user's answer settles; the tracked ref below refuses a sideways move.
      if try !isAncestor(repo: repo, ancestor: pendingHead, descendant: oid), let base = try mergeBase(repo: repo, pendingHead, oid) {
        // A paired peer's fork asks the user which history to keep (FORK-CHOICE). Once they kept
        // the parked head, a head that drops it brings nothing: the merge reads the parked head
        // again, as for a stale push.
        if let peer {
          if let fork, fork.declined, fork.localHead == LibGit2Call.oidHex(pendingHead) { return unchanged(importedBranch) }
          try await refuseForkedHistory(repo: repo, repoPath: repoPath, peer: peer, parked: pendingHead, incoming: oid, base: base)
        }
        throw LibGit2RepositoryError.operationFailed(
          "Refusing to replace \(importedBranch): the incoming head \(String(LibGit2Call.oidHex(oid).prefix(12))) forks from \(String(LibGit2Call.oidHex(pendingHead).prefix(12))), the head an unresolved conflict holds, and would drop its commits. Resolve the conflict; the other device's history was rolled back or rewritten past it."
        )
      }
    }
    let sideways = LibGit2RepositoryError.operationFailed("Refusing to move \(importedBranch) backward or sideways during sync import.")
    if let existingHead = try currentCommitId(repo: repo, branch: remoteTrackingBranch) {
      // A head this device already took (a push planned before this device's own sync with the
      // peer finished) is held by the tracked ref: the merge and finalize read that ref. The
      // pending name was returned here unwritten, and the merge failed "No imported head was
      // recorded" (PENDING-REF).
      if LibGit2Call.oidEquals(existingHead, oid) {
        return unchanged(remoteTrackingBranch)
      }
      guard try isAncestor(repo: repo, ancestor: existingHead, descendant: oid) else {
        // The kept parked head was resolved into main (its merge finalized, so this ref holds
        // it): a head of the peer's that still drops it brings nothing until the peer takes main.
        if let fork, fork.declined, try heldBy(repo: repo, fork.localHead, existingHead) { return unchanged(remoteTrackingBranch) }
        throw sideways
      }
    }
    var reference: OpaquePointer?
    try LibGit2Call.check(git_reference_create(&reference, repo, refName(for: importedBranch), &oid, 1, "Import device sync branch"), "Unable to update imported sync branch.")
    git_reference_free(reference)
    return GitImportResult(branch: importedBranch, headCommit: bundle.headCommit, bundleBranch: bundle.branch, baseCommit: bundle.baseCommit)
  }

  /// SY6 (`GitVaultRepository.importUnrelatedHistory`): `peer`'s whole history, or the range of
  /// it from `plan`'s base (the range before, already held), goes under
  /// `UnrelatedHistories.incomingRef` only; the peer's tracked ref, its pending branch and
  /// `branch` stay as they are. The last range (`plan`'s head) throws: the question when it shares
  /// no commit with `branch` (the peer synced this vault before: this device tracks a head of
  /// its), else the sideways move of the peer's ref, refused as `importBundle` refuses it.
  public func importUnrelatedHistory(_ bundleURL: URL, repoPath: URL, peer: PairedDevice, branch: String, plan: SyncBundlePlan) async throws -> GitImportResult {
    var rejected: [URL] = []
    defer { Self.remove(rejected) }
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    let imported = try importVerifiedPack(bundleURL, repo: repo, repoPath: repoPath, branch: branch, rejected: &rejected)
    let bundle = imported.bundle
    var oid = imported.head
    guard plan.isAnswered(byBranch: bundle.branch, baseCommit: bundle.baseCommit, headCommit: bundle.headCommit) else {
      throw LibGit2RepositoryError.operationFailed("The other device's history does not answer this sync's request.")
    }
    let held = UnrelatedHistories.incomingRef(device: peer.id)
    let sideways = LibGit2RepositoryError.operationFailed("Refusing to move \(held) backward or sideways during sync import.")
    if let base = plan.baseCommit {
      guard let current = try currentCommitId(repo: repo, branch: held), LibGit2Call.oidHex(current) == base,
            try isAncestor(repo: repo, ancestor: current, descendant: oid) else { throw sideways }
    }
    try setReference(repo: repo, held, to: oid)
    guard bundle.headCommit == plan.headCommit else {
      return GitImportResult(branch: held, headCommit: bundle.headCommit, bundleBranch: bundle.branch, baseCommit: bundle.baseCommit)
    }
    guard var mainHead = try currentCommitId(repo: repo, branch: branch) else { throw LibGit2RepositoryError.missingImportedHead(branch) }
    try refuseUnrelatedHistory(repo: repo, repoPath: repoPath, mainBranch: branch, device: peer.id, peer: peer, syncedBefore: true, mainHead: &mainHead, branchHead: &oid)
    let tracked = GitRefPolicy.remoteTrackingBranch(deviceId: peer.id, branch: branch)
    throw LibGit2RepositoryError.operationFailed("Refusing to move \(tracked) backward or sideways during sync import.")
  }

  /// Shares `RepoGitLock` with every other driver on this path, so the sweep cannot
  /// delete a lock a live open (the other actor's index write) still has to rename.
  public func removeAbandonedWriterLocks(repoPath: URL) async -> [String] {
    let pathLock = RepoGitLock.lock(for: repoPath)
    pathLock.lock(onBlock: onBlock)
    defer { pathLock.unlock() }
    return GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: repoPath, processScan: lockScan)
  }

  public func updateLocalBranch(repoPath: URL, branch: String, to commit: String) async throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var oid = try LibGit2Call.parseOid(commit)
    var reference: OpaquePointer?
    try LibGit2Call.check(git_reference_create(&reference, repo, refName(for: branch), &oid, 1, "Update imported device branch"), "Unable to update git branch.")
    git_reference_free(reference)
  }

  public func deleteLocalBranch(repoPath: URL, branch: String) async throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var reference: OpaquePointer?
    let code = git_reference_lookup(&reference, repo, refName(for: branch))
    if code == GIT_ENOTFOUND.rawValue { return }
    try LibGit2Call.check(code, "Unable to look up git branch for deletion.")
    let ref = try unwrap(reference, "No git branch found for deletion.")
    defer { git_reference_free(ref) }
    try LibGit2Call.check(git_reference_delete(ref), "Unable to delete git branch.")
  }

  /// Threshold for the mass-deletion hold (Y2): hold the deletions of a merge that would
  /// delete at least this many files AND at least this fraction of the local vault.
  private static let massDeletionMinFiles = 10
  private static let massDeletionPercent = 80

  /// A root-level file or anything under a dot folder (`.gitignore`, the vault settings,
  /// `sync-resolutions.json`, the format marker): not a vault file the guard counts (Z8).
  private static func isSystemPath(_ path: String) -> Bool {
    !path.contains("/") || path.split(separator: "/").contains { $0.hasPrefix(".") }
  }

  /// The files the incoming branch deleted (relative to the common base) that the local
  /// vault still has, when they are at least 10 files and 80% of the local vault: the
  /// catastrophic-wipe signature. Empty otherwise. A move is not a deletion (Z8, P3):
  /// exact-content renames are paired up first, so only true deletions count; an
  /// edited-and-moved file still counts. System files count on neither side.
  private func massDeletionHold(repo: OpaquePointer, mainHead: inout git_oid, branchHead: inout git_oid) throws -> (paths: Set<String>, vaultFileCount: Int) {
    var baseOid = git_oid()
    // No common ancestor ⇒ unrelated histories ⇒ a union merge keeps both sides, so there are
    // no base-relative deletions to propagate. Nothing to hold.
    guard git_merge_base(&baseOid, repo, &mainHead, &branchHead) == 0 else { return ([], 0) }
    let ancestorTree = try treeForOid(&baseOid, repo: repo); defer { git_tree_free(ancestorTree) }
    let branchTree = try treeForOid(&branchHead, repo: repo); defer { git_tree_free(branchTree) }
    let mainTree = try treeForOid(&mainHead, repo: repo); defer { git_tree_free(mainTree) }

    var diffPtr: OpaquePointer?
    try LibGit2Call.check(git_diff_tree_to_tree(&diffPtr, repo, ancestorTree, branchTree, nil), "Unable to diff the incoming sync branch.")
    let diff = try unwrap(diffPtr, "No incoming sync diff.")
    defer { git_diff_free(diff) }
    var findOptions = git_diff_find_options()
    try LibGit2Call.check(git_diff_find_options_init(&findOptions, UInt32(GIT_DIFF_FIND_OPTIONS_VERSION)), "Unable to initialize rename detection.")
    #if os(Windows)
    findOptions.flags = UInt32(bitPattern: GIT_DIFF_FIND_RENAMES.rawValue) | UInt32(bitPattern: GIT_DIFF_FIND_EXACT_MATCH_ONLY.rawValue)
    #else
    findOptions.flags = GIT_DIFF_FIND_RENAMES.rawValue | GIT_DIFF_FIND_EXACT_MATCH_ONLY.rawValue
    #endif
    try LibGit2Call.check(git_diff_find_similar(diff, &findOptions), "Unable to pair moved files in the incoming sync branch.")
    var deleted: Set<String> = []
    for i in 0..<git_diff_num_deltas(diff) {
      guard let delta = git_diff_get_delta(diff, i), delta.pointee.status == GIT_DELTA_DELETED,
            let pathC = delta.pointee.old_file.path else { continue }
      let path = String(cString: pathC)
      guard !Self.isSystemPath(path) else { continue }
      var entry: OpaquePointer?
      if git_tree_entry_bypath(&entry, mainTree, pathC) == 0 { git_tree_entry_free(entry); deleted.insert(path) }
    }
    guard deleted.count >= Self.massDeletionMinFiles else { return ([], 0) }

    // Local vault's recursive file count (diff vs the empty tree), system files left out.
    var mainDiffPtr: OpaquePointer?
    try LibGit2Call.check(git_diff_tree_to_tree(&mainDiffPtr, repo, nil, mainTree, nil), "Unable to count the local vault files.")
    let mainDiff = try unwrap(mainDiffPtr, "No local vault file listing.")
    defer { git_diff_free(mainDiff) }
    var vaultFileCount = 0
    for i in 0..<git_diff_num_deltas(mainDiff) {
      guard let pathC = git_diff_get_delta(mainDiff, i)?.pointee.new_file.path, !Self.isSystemPath(String(cString: pathC)) else { continue }
      vaultFileCount += 1
    }
    guard deleted.count * 100 >= vaultFileCount * Self.massDeletionPercent else { return ([], 0) }
    return (deleted, vaultFileCount)
  }

  /// Puts each held path back into the merge index with the local tree's entry, so the
  /// merge keeps the file. A path the merge left conflicted (changed here, deleted there)
  /// stays for the resolver.
  private func keepHeldFiles(_ held: Set<String>, in index: OpaquePointer, mainCommit: OpaquePointer) throws {
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, mainCommit), "Unable to read the local tree for held deletions.")
    let mainTree = try unwrap(treePtr, "No local tree for held deletions.")
    defer { git_tree_free(mainTree) }
    for path in held.sorted() {
      let conflicted = (1...3).contains { git_index_get_bypath(index, path, Int32($0)) != nil }
      guard !conflicted, git_index_get_bypath(index, path, 0) == nil else { continue }
      try resetIndexPathExactly(index: index, tree: mainTree, path: path)
    }
  }

  private func treeForOid(_ oid: inout git_oid, repo: OpaquePointer) throws -> OpaquePointer {
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to look up commit for deletion guard.")
    let commit = try unwrap(commitPtr, "No commit for deletion guard.")
    defer { git_commit_free(commit) }
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, commit), "Unable to read tree for deletion guard.")
    return try unwrap(treePtr, "No tree for deletion guard.")
  }

  public func merge(repoPath: URL, branch: String, into mainBranch: String, conflictResolver: PoutineGitConflictResolving, excluding excludedPaths: [String], heldDeletions: Set<String>, peer: PairedDevice) async throws -> GitMergeResult {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    guard var branchHead = try currentCommitId(repo: repo, branch: branch) else {
      return .clean
    }
    // Y1 sync gate: refuse a peer's commits whose vault-format marker (or this vault's own)
    // asks for more than this build has, before anything in the vault changes. Every sync
    // path (LAN, Bluetooth, the remote relay) merges here.
    try VaultFormatGate.checkMerge(
      localMarker: SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.read_917", absentIfMissing: true, { try Data(contentsOf: PoutineVaultFormatMarker.markerURL(repoPath: repoPath)) }),
      incomingMarker: try await withoutRepoLock(repo) {
        try await self.fileData(repoPath: repoPath, atCommit: LibGit2Call.oidHex(branchHead), path: PoutineVaultFormatMarker.relativePath)
      }
    )
    guard var mainHead = try currentCommitId(repo: repo, branch: mainBranch) else {
      try moveBranch(repo: repo, repoPath: repoPath, branch: mainBranch, from: nil, to: &branchHead, message: "Initialize main from imported sync branch", checkout: nil)
      return .clean
    }
    // SY6: a fresh restore's history never merges with a copy of the history it replaced, nor
    // a history made again with a peer that synced before (they share no commit): sync with that
    // peer pauses until the user picks a side.
    try refuseUnrelatedHistory(
      repo: repo, repoPath: repoPath, mainBranch: mainBranch, device: HeldDeletions.device(ofBranch: branch), peer: peer, syncedBefore: peer.lastSyncAt != nil,
      mainHead: &mainHead, branchHead: &branchHead
    )
    if LibGit2Call.oidEquals(mainHead, branchHead) {
      return .clean
    }

    // Safety (Y2): hold back a near-total wipe. An incomplete-tree peer (one that received
    // only some files, then committed a "save" recording deletions of the rest) would
    // otherwise propagate those deletions and destroy the vault. Every other change still
    // applies: the merge keeps the held files and records the hold for the Sync panel
    // ("Apply deletions" / "Keep mine"). Holding needs a real merge commit, never a
    // fast-forward to the peer's tree.
    let hold = try massDeletionHold(repo: repo, mainHead: &mainHead, branchHead: &branchHead)

    let analysis = try mergeAnalysis(repo: repo, branchHead: &branchHead)
    if mergeAnalysis(analysis, has: GIT_MERGE_ANALYSIS_UP_TO_DATE) {
      return .clean
    }
    let analysisAllowsFastForward = mergeAnalysis(analysis, has: GIT_MERGE_ANALYSIS_FASTFORWARD)
    let ancestryAllowsFastForward = try isAncestor(repo: repo, ancestor: mainHead, descendant: branchHead)
    let canFastForward = hold.paths.isEmpty && (analysisAllowsFastForward || ancestryAllowsFastForward)
    if !canFastForward, try isAncestor(repo: repo, ancestor: branchHead, descendant: mainHead) {
      return .clean
    }
    // Changes made after the round's local commit (a save during the sync, files a
    // killed commit left staged) survive the forced checkouts below — or, when the
    // merge would change the same paths, stop the merge before anything moves.
    // Only the paths the two heads disagree on can change; the checkouts below
    // touch nothing else.
    let touched = try UncommittedWorkingTree.pathsChanged(repo: repo, from: &mainHead, to: &branchHead)
    // Files an earlier merge that stopped on a conflict left (unedited since) are that
    // merge's output, not local edits. A real merge re-derives them. A fast-forward
    // does not: it would replace those bytes with the incoming tree and report clean,
    // and the coordinator would then delete the inbox entries the user has not decided.
    // A path whose bytes are already in HEAD is not undecided output. Forgetting it
    // here lets a later fast-forward update the file; leaving the sidecar entry would
    // report a conflict forever after the two heads had already agreed on it.
    let dirty = try UncommittedWorkingTree.changedPaths(repo: repo)
    let pendingDigests = try PendingMergeFiles.untouchedDigests(repoPath: repoPath)
    let pendingUntouched = Set(pendingDigests.keys)
    let pendingCommitted = pendingUntouched.subtracting(dirty)
    if !pendingCommitted.isEmpty {
      try PendingMergeFiles.forget(pendingCommitted, repoPath: repoPath)
    }
    let pendingHeld = pendingUntouched.intersection(dirty)
    // A deletion the local commit held back (the cloud's, SD2) is no local edit: the
    // checkout below brings the file back with the merged bytes. Only while it is still
    // missing: a file written back since is a local edit again.
    let cloudHeld = heldDeletions.filter { !FileManager.default.fileExists(atPath: repoPath.appendingPathComponent($0).path) }
    let clashing = dirty.intersection(touched).subtracting(pendingHeld).subtracting(cloudHeld).sorted()
    if !clashing.isEmpty { throw LibGit2RepositoryError.localChangesDuringSync(clashing) }
    // The bytes the checkouts below may write over on the paths dirty at this check: a save to
    // one since is kept (`UncommittedWorkingTree.keepingSaves`), not written over.
    let asChecked = pendingDigests.filter { pendingHeld.contains($0.key) }
      .merging(cloudHeld.map { ($0, PendingMergeFiles.digest(of: nil)) }) { recorded, _ in recorded }
    let pendingNeedsMerge = !touched.isDisjoint(with: pendingHeld)
    // A fast-forward has no merge parent to record the peer, and its checkout would
    // replace the undecided bytes and forget them. Stop before `git_merge_commits`.
    // The records use the inbox ids this device already has, so the coordinator's
    // settle keeps those entries.
    if canFastForward, pendingNeedsMerge {
      let held = touched.intersection(pendingHeld)
      return .conflicts(try await withoutRepoLock(repo) {
        try await FastForwardBlockedConflicts.records(
          repoPath: repoPath, branch: branch, held: held.reduce(into: [:]) { $0[$1] = objectType(for: $1) },
          headCommit: LibGit2Call.oidHex(mainHead), incomingCommit: LibGit2Call.oidHex(branchHead), driver: self
        )
      })
    }
    if canFastForward, !pendingNeedsMerge {
      let forward = UncommittedWorkingTree.MergeCheckout(touched, changes: touched, dirty: dirty, asChecked: asChecked)
      try moveBranch(repo: repo, repoPath: repoPath, branch: mainBranch, from: mainHead, to: &branchHead, message: "Fast-forward main", checkout: forward.paths, keepingSavesOver: forward.rewritten)
      try PendingMergeFiles.forget(touched, repoPath: repoPath)
      return .clean
    }

    var mainCommitPtr: OpaquePointer?
    var branchCommitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&mainCommitPtr, repo, &mainHead), "Unable to read local merge head.")
    try LibGit2Call.check(git_commit_lookup(&branchCommitPtr, repo, &branchHead), "Unable to read imported merge head.")
    let mainCommit = try unwrap(mainCommitPtr, "No local merge head.")
    let branchCommit = try unwrap(branchCommitPtr, "No imported merge head.")
    defer { git_commit_free(mainCommit) }
    defer { git_commit_free(branchCommit) }

    var mergeOptions = git_merge_options()
    try LibGit2Call.check(git_merge_options_init(&mergeOptions, UInt32(GIT_MERGE_OPTIONS_VERSION)), "Unable to initialize merge options.")
    // `git_merge_commits` (not `git_merge_trees` against a single
    // `git_merge_base`): gossip sync routinely creates CRISS-CROSS histories
    // (two devices merge each other), which have several merge bases. Like
    // `git merge`, it merges those bases into a virtual ancestor first; picking
    // just one base made a field only one side changed look changed on both
    // sides → a spurious conflict (F2 fuzzer, CrissCrossMergeTests). Unrelated
    // histories still merge with no ancestor.
    var indexPtr: OpaquePointer?
    try LibGit2Call.check(git_merge_commits(&indexPtr, repo, mainCommit, branchCommit, &mergeOptions), "Unable to merge imported sync branch.")
    let index = try unwrap(indexPtr, "No merge index was created.")
    defer { git_index_free(index) }
    if !hold.paths.isEmpty {
      try keepHeldFiles(hold.paths, in: index, mainCommit: mainCommit)
      try HeldDeletions.hold(paths: hold.paths, device: HeldDeletions.device(ofBranch: branch), vaultFileCount: hold.vaultFileCount, repoPath: repoPath)
    }

    if git_index_has_conflicts(index) != 0 {
      // Materialize the merge index's NON-conflicted deltas (clean adds, updates,
      // and deletions from BOTH sides — including the delete+add halves of a
      // rename) into the working tree BEFORE the resolver runs. Without this,
      // `commitMergeResolution` (which stages only the worktree) silently drops
      // every clean delta from a merge that contained ANY conflict — and because
      // the resolution commit has the imported branch as a parent, a dropped
      // incoming add is recorded as a DELETION that then destroys the file on the
      // origin device during the return sync. Materializing first also lets the
      // resolver see an incoming clean `sync-resolutions.json`, so a device whose
      // merge is blocked by a conflict can still receive the record that resolves
      // it. Conflicted paths are pinned to their local ("ours") content so the
      // resolver's output — or, for unresolved conflicts, the local content —
      // always wins for those paths.
      // What it wrote is held as that merge's output, digested from the blobs it wrote: a save
      // since is a local edit, not output to re-derive.
      let written = try materializeNonConflictedMergeEntries(index: index, repo: repo, head: &mainHead, onlyPaths: touched, dirty: dirty, asChecked: asChecked)
      // Criss-cross histories: give structured objects a structured virtual base.
      let conflicts = StructuredVirtualBase.rebase(try conflictRecords(from: index, repo: repo), repo: repo, ours: mainHead, theirs: branchHead)
      // What the merge left at each conflict: this device's bytes, its stage-2 blob. Not read
      // from disk, where a save in the ms since would be taken for the merge's output.
      let left = try blobDigests(Set(conflicts.map(\.path)), stage: 2, of: index, repo: repo)
      try writeNativeConflictRecords(conflicts, repoPath: repoPath, branch: branch)
      let resolution = try await withoutRepoLock(repo) {
        try await conflictResolver.resolveConflicts(repoPath: repoPath, branch: branch, nativeConflicts: conflicts)
      }
      if resolution.unresolved.isEmpty {
        _ = try await withoutRepoLock(repo) {
          try await self.commitMergeResolution(
            repoPath: repoPath,
            branch: branch,
            into: mainBranch,
            identity: GitCommitIdentity(name: "Poutine Sync", email: "sync@poutine.local"),
            message: "Merge \(branch) into \(mainBranch)",
            excluding: excludedPaths
          )
        }
        return .clean
      }
      // Only what the merge wrote: its clean changes, and at each conflict what the resolver
      // says it wrote (its partial merge), else what the merge left. Each is digested as it was
      // written, so a save during the merge, to a path of `touched` it kept as this device's
      // bytes or to a conflict the resolver wrote, is a local edit for the next commit.
      let conflicted = left.merging(resolution.written) { _, wrote in wrote }
      try PendingMergeFiles.record(digests: written.merging(conflicted) { _, conflicted in conflicted }, repoPath: repoPath)
      return .conflicts(resolution.unresolved)
    }

    var treeId = git_oid()
    try LibGit2Call.check(git_index_write_tree_to(&treeId, index, repo), "Unable to write merge tree.")
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_tree_lookup(&treePtr, repo, &treeId), "Unable to read merge tree.")
    let tree = try unwrap(treePtr, "No merge result tree.")
    defer { git_tree_free(tree) }

    var signature: UnsafeMutablePointer<git_signature>?
    try LibGit2Call.check(git_signature_now(&signature, "Poutine Sync", "sync@poutine.local"), "Unable to create merge signature.")
    defer { git_signature_free(signature) }
    let parents = UnsafeMutablePointer<OpaquePointer?>.allocate(capacity: 2)
    parents[0] = mainCommit
    parents[1] = branchCommit
    defer { parents.deallocate() }
    var mergeCommitId = git_oid()
    try LibGit2Call.check(
      git_commit_create(&mergeCommitId, repo, nil, signature, signature, nil, "Merge \(branch) into \(mainBranch)", tree, 2, parents),
      "Unable to create sync merge commit."
    )
    // Not every path of `touched`: a save since the check above to one only this device changed
    // is a local edit, and one to a path the merge changes is kept (`keepingSaves`).
    let merged = try UncommittedWorkingTree.checkoutPaths(touched, dirty: dirty, asChecked: asChecked, repo: repo, head: &mainHead, result: index)
    try moveBranch(repo: repo, repoPath: repoPath, branch: mainBranch, from: mainHead, to: &mergeCommitId, message: "commit (merge): Merge \(branch) into \(mainBranch)", checkout: merged.paths, keepingSavesOver: merged.rewritten)
    try PendingMergeFiles.forget(touched, repoPath: repoPath)
    return .clean
  }

  public func commitMergeResolution(repoPath: URL, branch: String, into mainBranch: String, identity: GitCommitIdentity, message: String, excluding excludedPaths: [String]) async throws -> String? {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    guard var branchHead = try currentCommitId(repo: repo, branch: branch) else {
      throw LibGit2RepositoryError.missingImportedHead(branch)
    }
    guard var mainHead = try currentCommitId(repo: repo, branch: mainBranch) else {
      try moveBranch(repo: repo, repoPath: repoPath, branch: mainBranch, from: nil, to: &branchHead, message: "Initialize main from resolved sync branch", checkout: nil)
      return LibGit2Call.oidHex(branchHead)
    }
    if try isAncestor(repo: repo, ancestor: branchHead, descendant: mainHead) {
      return nil
    }
    // This merge's paths are what the imported branch changed against the merge base.
    // Other pending merges' files stay out of the index, the checkout, and the sidecar
    // forget. sync-resolutions.json rides along unless another peer still holds it:
    // the resolution service does not make a separate local commit for it.
    let commitPaths = try await withoutRepoLock(repo) {
      try await self.resolutionCommitPaths(repoPath: repoPath, mainHead: LibGit2Call.oidHex(mainHead), branchHead: LibGit2Call.oidHex(branchHead), excluding: excludedPaths)
    }
    try stageWorktreePaths(repo: repo, paths: commitPaths, excluding: excludedPaths)
    let otherHeld = try PendingMergeFiles.recorded(repoPath: repoPath).subtracting(commitPaths).sorted()
    try resetIndexPaths(repo: repo, branch: mainBranch, paths: otherHeld)

    var index: OpaquePointer?
    try LibGit2Call.check(git_repository_index(&index, repo), "Unable to open git index.")
    defer { git_index_free(index) }

    var treeId = git_oid()
    try LibGit2Call.check(git_index_write_tree(&treeId, index), "Unable to write resolved merge tree.")
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_tree_lookup(&treePtr, repo, &treeId), "Unable to read resolved merge tree.")
    let tree = try unwrap(treePtr, "No resolved merge tree.")
    defer { git_tree_free(tree) }

    var mainCommitPtr: OpaquePointer?
    var branchCommitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&mainCommitPtr, repo, &mainHead), "Unable to read local resolved merge parent.")
    try LibGit2Call.check(git_commit_lookup(&branchCommitPtr, repo, &branchHead), "Unable to read imported resolved merge parent.")
    let mainCommit = try unwrap(mainCommitPtr, "No local resolved merge parent.")
    let branchCommit = try unwrap(branchCommitPtr, "No imported resolved merge parent.")
    defer { git_commit_free(mainCommit) }
    defer { git_commit_free(branchCommit) }

    var signature: UnsafeMutablePointer<git_signature>?
    try LibGit2Call.check(git_signature_now(&signature, identity.name, identity.email), "Unable to create resolved merge signature.")
    defer { git_signature_free(signature) }

    let parents = UnsafeMutablePointer<OpaquePointer?>.allocate(capacity: 2)
    parents[0] = mainCommit
    parents[1] = branchCommit
    defer { parents.deallocate() }

    var mergeCommitId = git_oid()
    try LibGit2Call.check(
      git_commit_create(&mergeCommitId, repo, nil, signature, signature, nil, message, tree, 2, parents),
      "Unable to create resolved sync merge commit."
    )
    // The working tree holds the bytes just staged: a save since is kept, not written over.
    try moveBranch(repo: repo, repoPath: repoPath, branch: mainBranch, from: mainHead, to: &mergeCommitId, message: "commit (merge): \(message)", checkout: commitPaths, keepingSavesOver: [:])
    try PendingMergeFiles.forget(commitPaths, repoPath: repoPath)
    return LibGit2Call.oidHex(mergeCommitId)
  }

  /// Paths this resolution may commit: the imported branch's changes since the merge base,
  /// plus `sync-resolutions.json` when another pending merge does not hold it.
  private func resolutionCommitPaths(repoPath: URL, mainHead: String, branchHead: String, excluding excludedPaths: [String]) async throws -> Set<String> {
    let base = try await mergeBase(repoPath: repoPath, mainHead, branchHead)
    let changed = try await changedPaths(repoPath: repoPath, from: base, to: branchHead)
    var paths = Set(changed.map(\.path))
    let recorded = try PendingMergeFiles.recorded(repoPath: repoPath)
    let resolutions = ConflictResolutionStore.relativePath
    if !recorded.subtracting(paths).contains(resolutions),
       FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(resolutions).path) {
      paths.insert(resolutions)
    }
    return Set(paths.filter { !isExcludedTreePath($0, excludedPaths) })
  }

  private func mergeAnalysis(repo: OpaquePointer, branchHead: inout git_oid) throws -> git_merge_analysis_t {
    var annotatedPtr: OpaquePointer?
    try LibGit2Call.check(git_annotated_commit_lookup(&annotatedPtr, repo, &branchHead), "Unable to read imported merge head.")
    let annotated = try unwrap(annotatedPtr, "No annotated merge head.")
    defer { git_annotated_commit_free(annotated) }

    let heads = UnsafeMutablePointer<OpaquePointer?>.allocate(capacity: 1)
    heads[0] = annotated
    defer { heads.deallocate() }

    var analysis = git_merge_analysis_t(rawValue: 0)
    var preference = git_merge_preference_t(rawValue: 0)
    try LibGit2Call.check(git_merge_analysis(&analysis, &preference, repo, heads, 1), "Unable to analyze imported sync merge.")
    return analysis
  }

  private func mergeAnalysis(_ analysis: git_merge_analysis_t, has flag: git_merge_analysis_t) -> Bool {
    (analysis.rawValue & flag.rawValue) != 0
  }

  private func openOrInitializeRepository(at repoPath: URL) throws -> OpaquePointer {
    if FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(".git", isDirectory: true).path) {
      return try openRepository(at: repoPath)
    }
    try FileManager.default.createDirectory(at: repoPath, withIntermediateDirectories: true)
    var repo: OpaquePointer?
    try LibGit2Call.check(git_repository_init(&repo, repoPath.path, 0), "Unable to initialize git repository.")
    return try unwrap(repo, "libgit2 returned no repository.")
  }

  private func openRepository(at repoPath: URL) throws -> OpaquePointer {
    try adopt(repoPath) {
      var repo: OpaquePointer?
      try LibGit2Call.check(LibGit2Runtime.openRepository(&repo, at: repoPath), "Unable to open git repository.")
      return try unwrap(repo, "libgit2 returned no repository.")
    }
  }

  /// Locks `repoPath` for the whole time `repo` stays open. `duringOpen` runs on this
  /// thread, still holding the lock. Callers that `await` must `suspend` first.
  private func adopt(_ repoPath: URL, _ open: () throws -> OpaquePointer) throws -> OpaquePointer {
    let pathLock = RepoGitLock.lock(for: repoPath)
    pathLock.lock(onBlock: onBlock)
    do {
      let repo = try open()
      RepoGitLock.note(repo, pathLock)
      duringOpen?(repoPath)
      return repo
    } catch {
      pathLock.unlock()
      throw error
    }
  }

  private func closeRepository(_ repo: OpaquePointer?) {
    guard let repo else { return }
    let pathLock = RepoGitLock.take(repo)
    git_repository_free(repo)
    pathLock?.unlock()
  }

  /// Drops the repository lock across `body` and takes it again after, including on throw.
  /// libgit2 calls inside `body` take the lock themselves.
  private func withoutRepoLock<T>(_ repo: OpaquePointer, _ body: () async throws -> T) async rethrows -> T {
    RepoGitLock.suspend(repo)
    defer { RepoGitLock.resume(repo, onBlock: onBlock) }
    return try await body()
  }

  private func decodedVerifiedPackBundle(_ bundleURL: URL) throws -> PoutineGitPackBundle {
    let data = try Data(contentsOf: bundleURL, options: [.mappedIfSafe])
    // Only the binary format decodes: a JSON pack bundle of the old format is refused (no
    // backwards compatibility).
    guard let binaryBundle = try decodeBinaryPackBundle(data) else {
      throw LibGit2RepositoryError.operationFailed("Unsupported sync bundle format.")
    }
    return binaryBundle
  }

  private func encodePackBundle(header: PoutineGitPackBundleHeader, packData: Data) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let headerData = try encoder.encode(header)
    guard headerData.count <= UInt32.max else {
      throw LibGit2RepositoryError.operationFailed("Sync bundle metadata is too large.")
    }
    var output = Data()
    output.append(PoutineGitPackBundle.magic)
    var length = UInt32(headerData.count).bigEndian
    withUnsafeBytes(of: &length) { output.append(contentsOf: $0) }
    output.append(headerData)
    output.append(packData)
    return output
  }

  private func decodeBinaryPackBundle(_ data: Data) throws -> PoutineGitPackBundle? {
    guard data.starts(with: PoutineGitPackBundle.magic) else { return nil }
    let lengthOffset = PoutineGitPackBundle.magic.count
    guard data.count >= lengthOffset + 4 else {
      throw LibGit2RepositoryError.operationFailed("Sync bundle is truncated.")
    }
    let headerLength = data[lengthOffset..<(lengthOffset + 4)].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    let headerStart = lengthOffset + 4
    let headerEnd = headerStart + Int(headerLength)
    guard headerLength > 0, headerEnd <= data.count else {
      throw LibGit2RepositoryError.operationFailed("Sync bundle metadata length is invalid.")
    }
    let header = try JSONDecoder().decode(PoutineGitPackBundleHeader.self, from: Data(data[headerStart..<headerEnd]))
    let pack = Data(data[headerEnd...])
    try validatePackBundleHeader(header, pack: pack)
    return PoutineGitPackBundle(header: header, pack: pack)
  }

  private func validatePackBundleHeader(_ header: PoutineGitPackBundleHeader, pack: Data) throws {
    guard header.format == PoutineGitPackBundleHeader.format else {
      throw LibGit2RepositoryError.operationFailed("Unsupported sync bundle format.")
    }
    guard header.digest == header.computedDigest(),
          header.packByteLength == pack.count,
          header.packSHA256 == BundleChunk.sha256Hex(pack),
          header.packHash.count == Int(GIT_OID_SHA1_HEXSIZE),
          !header.branch.isEmpty,
          !header.headCommit.isEmpty else {
      throw LibGit2RepositoryError.operationFailed("Sync bundle contains invalid Git pack metadata.")
    }
  }

  private func createPack(repo: OpaquePointer, headCommit: String, baseCommit: String?, hiding: [String]) throws -> (data: Data, hash: String) {
    var packBuilderPtr: OpaquePointer?
    try LibGit2Call.check(git_packbuilder_new(&packBuilderPtr, repo), "Unable to create Git pack builder.")
    let packBuilder = try unwrap(packBuilderPtr, "No Git pack builder was created.")
    defer { git_packbuilder_free(packBuilder) }

    var walk: OpaquePointer?
    try LibGit2Call.check(git_revwalk_new(&walk, repo), "Unable to create Git pack revwalk.")
    let revwalk = try unwrap(walk, "No Git pack revwalk was created.")
    defer { git_revwalk_free(revwalk) }
    git_revwalk_sorting(revwalk, UInt32(GIT_SORT_TOPOLOGICAL.rawValue | GIT_SORT_TIME.rawValue))
    var head = try LibGit2Call.parseOid(headCommit)
    try LibGit2Call.check(git_revwalk_push(revwalk, &head), "Unable to add bundle head to pack walk.")
    if let baseCommit {
      var base = try LibGit2Call.parseOid(baseCommit)
      try LibGit2Call.check(git_revwalk_hide(revwalk, &base), "Unable to hide bundle base from pack walk.")
    }
    // Commits the peer holds (SY5): what they reach is not packed again. One this repository
    // lacks is nothing to hide.
    for commit in hiding where commit != baseCommit {
      var hidden = try LibGit2Call.parseOid(commit)
      var commitPtr: OpaquePointer?
      guard git_commit_lookup(&commitPtr, repo, &hidden) == 0 else { continue }
      git_commit_free(commitPtr)
      try LibGit2Call.check(git_revwalk_hide(revwalk, &hidden), "Unable to hide a peer commit from pack walk.")
    }

    try LibGit2Call.check(git_packbuilder_insert_walk(packBuilder, revwalk), "Unable to add commits to Git pack.")
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-pack-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) } // best-effort: a temp file the next sweep removes
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    try LibGit2Call.check(git_packbuilder_write(packBuilder, tempDir.path, 0, nil, nil), "Unable to write Git pack.")
    guard let namePointer = git_packbuilder_name(packBuilder) else {
      throw LibGit2RepositoryError.operationFailed("Unable to read Git pack hash.")
    }
    let hash = String(cString: namePointer)
    let packURL = tempDir.appendingPathComponent("pack-\(hash).pack")
    return (try Data(contentsOf: packURL, options: [.mappedIfSafe]), hash)
  }

  /// Every commit reachable from `headCommit`, with no base and nothing hidden.
  /// The history erase keeps this pack before it moves `main`.
  public func reachableCommitPack(repoPath: URL, headCommit: String) async throws -> (data: Data, hash: String) {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    return try createPack(repo: repo, headCommit: headCommit, baseCommit: nil, hiding: [])
  }

  private func createReachableRefsPack(repo: OpaquePointer, refs: [git_oid]) throws -> (data: Data, hash: String) {
    var packBuilderPtr: OpaquePointer?
    try LibGit2Call.check(git_packbuilder_new(&packBuilderPtr, repo), "Unable to create backup Git pack builder.")
    let packBuilder = try unwrap(packBuilderPtr, "No backup Git pack builder was created.")
    defer { git_packbuilder_free(packBuilder) }

    var walk: OpaquePointer?
    try LibGit2Call.check(git_revwalk_new(&walk, repo), "Unable to create backup Git pack revwalk.")
    let revwalk = try unwrap(walk, "No backup Git pack revwalk was created.")
    defer { git_revwalk_free(revwalk) }
    git_revwalk_sorting(revwalk, UInt32(GIT_SORT_TOPOLOGICAL.rawValue | GIT_SORT_TIME.rawValue))

    for ref in refs {
      var oid = ref
      try LibGit2Call.check(git_revwalk_push(revwalk, &oid), "Unable to add git reference to backup pack.")
    }
    try LibGit2Call.check(git_packbuilder_insert_walk(packBuilder, revwalk), "Unable to add reachable refs to backup Git pack.")

    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-backup-pack-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) } // best-effort: a temp file the next sweep removes
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    try LibGit2Call.check(git_packbuilder_write(packBuilder, tempDir.path, 0, nil, nil), "Unable to write backup Git pack.")
    guard let namePointer = git_packbuilder_name(packBuilder) else {
      throw LibGit2RepositoryError.operationFailed("Unable to read backup Git pack hash.")
    }
    let hash = String(cString: namePointer)
    let packURL = tempDir.appendingPathComponent("pack-\(hash).pack")
    return (try Data(contentsOf: packURL, options: [.mappedIfSafe]), hash)
  }

  private func directCommitRefOids(repo: OpaquePointer) throws -> [git_oid] {
    var iteratorPtr: UnsafeMutablePointer<git_reference_iterator>?
    try LibGit2Call.check(git_reference_iterator_new(&iteratorPtr, repo), "Unable to list git references for backup compaction.")
    guard let iterator = iteratorPtr else {
      throw LibGit2RepositoryError.operationFailed("No git reference iterator was created for backup compaction.")
    }
    defer { git_reference_iterator_free(iterator) }

    var refs: [git_oid] = []
    while true {
      var referencePtr: OpaquePointer?
      let code = git_reference_next(&referencePtr, iterator)
      if code == GIT_ITEROVER.rawValue { break }
      try LibGit2Call.check(code, "Unable to read git reference for backup compaction.")
      guard let reference = referencePtr else { continue }
      defer { git_reference_free(reference) }
      guard git_reference_type(reference) == GIT_REFERENCE_DIRECT,
            let target = git_reference_target(reference) else { continue }
      var oid = target.pointee
      var commitPtr: OpaquePointer?
      guard git_commit_lookup(&commitPtr, repo, &oid) == 0 else { continue }
      git_commit_free(commitPtr)
      refs.append(oid)
    }
    return refs
  }

  private func verifyPack(_ packData: Data, expectedHash: String, repo: OpaquePointer) throws {
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-pack-verify-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) } // best-effort: a temp file the next sweep removes
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    let indexedHash = try indexPack(packData, repo: repo, outputDirectory: tempDir)
    guard indexedHash == expectedHash else {
      throw LibGit2RepositoryError.operationFailed("Sync bundle Git pack hash mismatch.")
    }
  }

  /// Indexes the pack into the repository's pack directory; returns the files it added (the
  /// caller deletes them when it rejects the import). A rejection here deletes them itself.
  private func importPack(_ packData: Data, expectedHash: String, repo: OpaquePointer, repoPath: URL) throws -> [URL] {
    let packDirectory = repoPath.appendingPathComponent(".git/objects/pack", isDirectory: true)
    try FileManager.default.createDirectory(at: packDirectory, withIntermediateDirectories: true)
    let before = Set((SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.list_1435", absentIfMissing: true, { try FileManager.default.contentsOfDirectory(atPath: packDirectory.path) })) ?? [])
    let added = {
      ((SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.list_1437", absentIfMissing: true, { try FileManager.default.contentsOfDirectory(atPath: packDirectory.path) })) ?? [])
        .filter { !before.contains($0) && $0.hasPrefix("pack") }
        .map { packDirectory.appendingPathComponent($0) }
    }
    do {
      let indexedHash = try indexPack(packData, repo: repo, outputDirectory: packDirectory)
      guard indexedHash == expectedHash else {
        throw LibGit2RepositoryError.operationFailed("Sync bundle Git pack hash mismatch.")
      }
    } catch {
      Self.remove(added())
      throw error
    }
    return added()
  }

  private static func remove(_ files: [URL]) {
    for file in files { _ = SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.remove_1454", absentIfMissing: true, { try VaultFileAccess.remove(file) })}
  }

  /// The object count a pack's header declares (`PACK`, version 2 or 3, then a big-endian
  /// count); nil when the data isn't a pack. Read BEFORE indexing, so an object-count bomb never
  /// reaches the indexer or the disk — the job `GIT_OPT_SET_PACK_MAX_OBJECTS` does, which Swift
  /// can't set (`git_libgit2_opts` is variadic C).
  static func declaredPackObjectCount(_ data: Data) -> UInt32? {
    guard data.count >= 12 else { return nil }
    let bytes = [UInt8](data.prefix(12))
    let word = { (offset: Int) in bytes[offset ..< offset + 4].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) } }
    guard bytes[0 ..< 4].elementsEqual(Array("PACK".utf8)), word(4) == 2 || word(4) == 3 else { return nil }
    return word(8)
  }

  private func indexPack(_ packData: Data, repo: OpaquePointer, outputDirectory: URL) throws -> String {
    guard let declared = Self.declaredPackObjectCount(packData) else {
      throw LibGit2RepositoryError.operationFailed("Sync bundle does not contain a Git pack.")
    }
    guard declared <= maxPackObjects else {
      throw LibGit2RepositoryError.operationFailed("Imported Git pack has too many objects (\(declared)).")
    }
    var odbPtr: OpaquePointer?
    try LibGit2Call.check(git_repository_odb(&odbPtr, repo), "Unable to open Git object database.")
    let odb = try unwrap(odbPtr, "No Git object database was opened.")
    defer { git_odb_free(odb) }

    var indexerPtr: OpaquePointer?
    try LibGit2Call.check(git_indexer_new(&indexerPtr, outputDirectory.path, 0, odb, nil), "Unable to create Git pack indexer.")
    let indexer = try unwrap(indexerPtr, "No Git pack indexer was created.")
    defer { git_indexer_free(indexer) }

    var stats = git_indexer_progress()
    try packData.withUnsafeBytes { bytes in
      guard let baseAddress = bytes.baseAddress else {
        throw LibGit2RepositoryError.operationFailed("Sync bundle contains an empty Git pack.")
      }
      try LibGit2Call.check(git_indexer_append(indexer, baseAddress, packData.count, &stats), "Unable to index Git pack.")
    }
    try LibGit2Call.check(git_indexer_commit(indexer, &stats), "Unable to finalize Git pack index.")
    // maxBundleBytes bounds the COMPRESSED wire size, but a small pack can carry
    // an enormous number of objects (decompression/object-count bomb). The header count
    // is checked before indexing; a thin pack's fixed-up bases are counted here too (the
    // caller deletes the pack it rejects).
    guard stats.total_objects <= maxPackObjects else {
      throw LibGit2RepositoryError.operationFailed("Imported Git pack has too many objects (\(stats.total_objects)).")
    }
    guard let namePointer = git_indexer_name(indexer) else {
      throw LibGit2RepositoryError.operationFailed("Unable to read indexed Git pack hash.")
    }
    return String(cString: namePointer)
  }

  private func importedBranchName(remoteDeviceId: String, branch: String) -> String {
    GitRefPolicy.pendingRemoteTrackingBranch(deviceId: remoteDeviceId, branch: branch)
  }

  /// Move `branch` back to `commit` and check out only the paths that differed.
  /// A local ref update after a resolution commit that a later step rejected.
  public func resetMain(repoPath: URL, branch: String, to commit: String) async throws {
    try await moveBranchHead(repoPath: repoPath, branch: branch, to: commit, message: "Roll back sync resolution")
  }

  /// Move `branch` to `commit` and check out only the paths that differed, each only over
  /// the old commit's bytes: a save since is kept. `resetMain` keeps its rollback message by
  /// calling this.
  public func moveBranchHead(repoPath: URL, branch: String, to commit: String, message: String) async throws {
    let current = try await refs(repoPath: repoPath, names: [branch])[branch]
    if current == commit { return }
    let changed = try await changedPaths(repoPath: repoPath, from: commit, to: current ?? commit)
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var oid = try LibGit2Call.parseOid(commit)
    try moveBranch(repo: repo, repoPath: repoPath, branch: branch, from: try current.map(LibGit2Call.parseOid), to: &oid, message: message, checkout: Set(changed.map(\.path)), keepingSavesOver: [:])
  }

  /// Every move of a branch the working tree shows: records the move (PendingCheckout),
  /// moves the ref, checks out `paths` (nil: the whole tree), then forgets the record. A
  /// process killed in between leaves the record for `finishInterruptedCheckout`.
  /// The ref moves only from `expected`, the commit the caller planned from (nil: the branch
  /// must not exist yet): a branch something else moved since is refused with
  /// `branchMovedDuringSync` and nothing changes, as `git_commit_create`'s update_ref refused
  /// a merge whose first parent was no longer the branch's head.
  /// `keepingSavesOver`: nil writes `paths` over whatever is there. Otherwise each path is
  /// written only over `expected`'s bytes, or for a path in it, over the bytes its digest says
  /// the merge's check saw, so a save since is kept (`UncommittedWorkingTree.keepingSaves`).
  private func moveBranch(repo: OpaquePointer, repoPath: URL, branch: String, from expected: git_oid?, to commit: inout git_oid, message: String, checkout paths: Set<String>?, keepingSavesOver dirty: [String: String]? = nil) throws {
    try PendingCheckout.record(PendingCheckout(branch: branch, from: expected.map(LibGit2Call.oidHex) ?? "", to: LibGit2Call.oidHex(commit), paths: paths?.sorted()), repoPath: repoPath)
    try branchMoveHook?(.beforeRefMove)
    var reference: OpaquePointer?
    let code: Int32
    if var expected {
      code = git_reference_create_matching(&reference, repo, refName(for: branch), &commit, 1, &expected, message)
    } else {
      code = git_reference_create(&reference, repo, refName(for: branch), &commit, 0, message)
    }
    git_reference_free(reference)
    if code == GIT_EMODIFIED.rawValue || code == GIT_EEXISTS.rawValue {
      try PendingCheckout.forget(repoPath: repoPath)
      throw LibGit2RepositoryError.branchMovedDuringSync(branch)
    }
    try LibGit2Call.check(code, "Unable to update git branch.")
    try ensureHead(repo: repo, branch: branch)
    try branchMoveHook?(.beforeCheckout)
    let baseline = expected.flatMap { from in dirty.map { UncommittedWorkingTree.Baseline(commit: from, dirty: $0) } }
    try checkoutHead(repo: repo, onlyPaths: paths, keepingSavesOver: baseline)
    try PendingCheckout.forget(repoPath: repoPath)
  }

  /// Finishes a branch move a killed process left without its checkout (PendingCheckout),
  /// before anything stages or commits the working tree. Only paths still holding the
  /// bytes of the old commit (or already the new one's) are checked out: a file someone
  /// wrote since is a local edit and stays. A move that never happened (the ref is not at
  /// the recorded commit) changed nothing. Runs under the repo writer lock.
  /// A "Use the peer's" answer a kill stopped is finished first (PendingForkTake).
  public func finishInterruptedCheckout(repoPath: URL) async throws {
    try await finishInterruptedForkTake(repoPath: repoPath)
    guard let pending = try PendingCheckout.load(repoPath: repoPath) else { return }
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    guard try currentCommitId(repo: repo, branch: pending.branch).map(LibGit2Call.oidHex) == pending.to else {
      try PendingCheckout.forget(repoPath: repoPath)
      return
    }
    var paths: Set<String>?
    if let recorded = pending.paths {
      var untouched = Set<String>()
      for path in recorded {
        let file = repoPath.appendingPathComponent(path)
        let onDisk = FileManager.default.fileExists(atPath: file.path) ? try Data(contentsOf: file) : nil
        let before = pending.from.isEmpty ? nil : try await withoutRepoLock(repo) {
          try await self.fileData(repoPath: repoPath, atCommit: pending.from, path: path)
        }
        if onDisk == before { untouched.insert(path); continue }
        if onDisk == (try await withoutRepoLock(repo) {
          try await self.fileData(repoPath: repoPath, atCommit: pending.to, path: path)
        }) { untouched.insert(path) }
      }
      paths = untouched
    }
    try ensureHead(repo: repo, branch: pending.branch)
    try checkoutHead(repo: repo, onlyPaths: paths)
    try PendingCheckout.forget(repoPath: repoPath)
  }

  /// Applies the non-conflicted entries of a `git_merge_trees` result index to the
  /// working tree: clean adds and updates are written, paths absent from the merge
  /// index (clean deletions, and the delete half of a rename) are removed relative
  /// to the HEAD baseline. Conflicted paths (stage>0 entries) are pinned to their
  /// "ours" (stage 2 = local HEAD) version — byte-identical to what is already on
  /// disk — so the checkout neither deletes nor rewrites anything the conflict
  /// resolver is about to decide. (`GIT_CHECKOUT_SKIP_UNMERGED` is NOT enough
  /// here: it skips writing conflict entries, but the baseline→index diff still
  /// treats a path with no stage-0 entry as a deletion and removes the file.)
  /// Limited to the paths of `onlyPaths` the merge changes (`UncommittedWorkingTree.checkoutPaths`),
  /// written as `checkoutHead` writes them, so a file saved after the round's local commit is
  /// never touched. Returns the paths it wrote, each with the digest of the bytes it wrote there.
  private func materializeNonConflictedMergeEntries(index: OpaquePointer, repo: OpaquePointer, head: inout git_oid, onlyPaths: Set<String>, dirty: Set<String>, asChecked: [String: String]) throws -> [String: String] {
    var resolvedIndexPtr: OpaquePointer?
    try LibGit2Call.check(git_index_new(&resolvedIndexPtr), "Unable to create merge materialization index.")
    let resolvedIndex = try unwrap(resolvedIndexPtr, "No merge materialization index was created.")
    defer { git_index_free(resolvedIndex) }

    let stageMask = UInt16(GIT_INDEX_ENTRY_STAGEMASK)
    let entryCount = git_index_entrycount(index)
    for i in 0..<entryCount {
      guard let entryPtr = git_index_get_byindex(index, i) else { continue }
      let stage = git_index_entry_stage(entryPtr)
      // Stage 0 = cleanly merged. Stage 2 = "ours" side of a conflict, i.e. the
      // exact content already in HEAD/worktree — restaged to 0 it makes checkout
      // a no-op for that path. Stage 1 (ancestor) and 3 (theirs) are dropped; a
      // conflict with no "ours" entry (locally deleted) stays absent, matching
      // the worktree.
      guard stage == 0 || stage == 2 else { continue }
      var entry = entryPtr.pointee
      try requireSafeIndexPath(String(cString: entry.path))
      entry.flags &= ~stageMask
      try LibGit2Call.check(git_index_add(resolvedIndex, &entry), "Unable to stage merged entry for materialization.")
    }

    var checkoutOptions = git_checkout_options()
    try LibGit2Call.check(git_checkout_options_init(&checkoutOptions, UInt32(GIT_CHECKOUT_OPTIONS_VERSION)), "Unable to initialize merge checkout options.")
    // Working tree only: the repository index stays at HEAD. Staging the peer's files
    // there let any plain `git commit` (the desktop snapshot commit, a CLI user) record
    // them as a local change before the merge is resolved (multi-device soak).
    checkoutOptions.checkout_strategy = UInt32(GIT_CHECKOUT_FORCE.rawValue | GIT_CHECKOUT_DONT_UPDATE_INDEX.rawValue)
    let merge = try UncommittedWorkingTree.checkoutPaths(onlyPaths, dirty: dirty, asChecked: asChecked, repo: repo, head: &head, result: resolvedIndex)
    try branchMoveHook?(.beforeMergeOutput)
    let materialize = { (options: inout git_checkout_options) in
      try AtomicCheckout.run(repo: repo, options: &options) { try LibGit2Call.check(git_checkout_index(repo, resolvedIndex, &$0), "Unable to materialize merged files into the working tree.") }
    }
    // The baseline is HEAD, still the local head: this merge moves no branch.
    let skipped = try UncommittedWorkingTree.keepingSaves(
      merge.paths, over: UncommittedWorkingTree.Baseline(commit: head, dirty: merge.rewritten), repo: repo, options: &checkoutOptions, materialize
    )
    try applyVaultProtectionToWorkdir(repo: repo)
    try branchMoveHook?(.afterMergeOutput)
    return try blobDigests(merge.paths.subtracting(skipped), stage: 0, of: resolvedIndex, repo: repo)
  }

  /// Each path's digest (`PendingMergeFiles.digest(of:)`) of its blob at `stage` of `index`, ""
  /// when it has no entry there (no file): the bytes a checkout of that entry writes, taken
  /// without reading the working tree, where a save may have landed since.
  private func blobDigests(_ paths: Set<String>, stage: Int32, of index: OpaquePointer, repo: OpaquePointer) throws -> [String: String] {
    try paths.reduce(into: [:]) { digests, path in
      digests[path] = PendingMergeFiles.digest(of: try git_index_get_bypath(index, path, stage).map { try blobData(oid: $0.pointee.id, repo: repo) })
    }
  }

  /// libgit2 checkouts materialize files without per-file Data Protection
  /// attributes, so on iOS the vault protection class is re-applied to the
  /// whole working tree (and `.git`) after every checkout. No-op on macOS.
  private func applyVaultProtectionToWorkdir(repo: OpaquePointer) throws {
    guard VaultFileProtection.isEnforced else { return }
    guard let workdir = git_repository_workdir(repo) else { return }
    try VaultFileProtection.applyRecursively(toVaultAt: URL(fileURLWithPath: String(cString: workdir), isDirectory: true))
  }

  /// `onlyPaths`: the paths the merge can change (the rest of the working tree —
  /// including anything saved after the round's local commit — is not touched);
  /// nil checks out everything. `keepingSavesOver`: what the working tree held (the branch has
  /// moved off that commit); a file whose bytes changed since is kept (`keepingSaves`).
  private func checkoutHead(repo: OpaquePointer, onlyPaths: Set<String>? = nil, keepingSavesOver baseline: UncommittedWorkingTree.Baseline? = nil) throws {
    var checkoutOptions = git_checkout_options()
    try LibGit2Call.check(git_checkout_options_init(&checkoutOptions, UInt32(GIT_CHECKOUT_OPTIONS_VERSION)), "Unable to initialize checkout options.")
    // FORCE, or SAFE against the old commit: this applies an authoritative sync
    // merge/fast-forward to the working tree. SAFE against HEAD (already the new
    // commit) refuses to overwrite a file already present with different content,
    // so object *updates* never reached the working tree — the sync committed the
    // new content to git but the file on disk (and thus the reindex) stayed
    // stale. Local edits are committed by the pre-merge preflight; `merge` limits
    // this checkout to the paths it changes and stops when one of those changed
    // locally since (UncommittedWorkingTree).
    checkoutOptions.checkout_strategy = UInt32(GIT_CHECKOUT_FORCE.rawValue)
    let checkout = { (options: inout git_checkout_options) in
      try AtomicCheckout.run(repo: repo, options: &options) { try LibGit2Call.check(git_checkout_head(repo, &$0), "Unable to update working tree after merge.") }
    }
    if let onlyPaths {
      guard !onlyPaths.isEmpty else { return }
      if let baseline {
        _ = try UncommittedWorkingTree.keepingSaves(onlyPaths, over: baseline, repo: repo, options: &checkoutOptions, checkout)
      } else {
        try UncommittedWorkingTree.withPathspec(onlyPaths, options: &checkoutOptions, checkout)
      }
    } else {
      try checkout(&checkoutOptions)
    }
    try applyVaultProtectionToWorkdir(repo: repo)
  }

  /// The best common ancestor of `lhs` and `rhs` (`git_merge_base`); nil when they share none.
  private func mergeBase(repo: OpaquePointer, _ lhs: git_oid, _ rhs: git_oid) throws -> git_oid? {
    var lhs = lhs
    var rhs = rhs
    var base = git_oid()
    let code = git_merge_base(&base, repo, &lhs, &rhs)
    if code == GIT_ENOTFOUND.rawValue { return nil }
    try LibGit2Call.check(code, "Unable to compute merge base.")
    return base
  }

  private func isAncestor(repo: OpaquePointer, ancestor: git_oid, descendant: git_oid) throws -> Bool {
    var ancestor = ancestor
    var descendant = descendant
    if LibGit2Call.oidEquals(ancestor, descendant) { return true }
    let code = git_graph_descendant_of(repo, &descendant, &ancestor)
    if code < 0 { try LibGit2Call.check(code, "Unable to check git ancestry.") }
    return code == 1
  }

  private func conflictRecords(from index: OpaquePointer, repo: OpaquePointer) throws -> [ConflictRecord] {
    var iteratorPtr: OpaquePointer?
    try LibGit2Call.check(git_index_conflict_iterator_new(&iteratorPtr, index), "Unable to inspect merge conflicts.")
    let iterator = try unwrap(iteratorPtr, "No conflict iterator was created.")
    defer { git_index_conflict_iterator_free(iterator) }

    var conflicts: [ConflictRecord] = []
    while true {
      var ancestorEntry: UnsafePointer<git_index_entry>?
      var ourEntry: UnsafePointer<git_index_entry>?
      var theirEntry: UnsafePointer<git_index_entry>?
      let code = git_index_conflict_next(&ancestorEntry, &ourEntry, &theirEntry, iterator)
      if code == GIT_ITEROVER.rawValue { break }
      try LibGit2Call.check(code, "Unable to read merge conflict.")
      let path = conflictPath(ancestorEntry, ourEntry, theirEntry)
      // SY1: each side is its blob's raw bytes (an attachment is a binary side, never a nil
      // text that reads as deleted); a missing entry is a side that deleted the file.
      conflicts.append(ConflictRecord.wholeFile(
        id: path,
        path: path,
        objectType: objectType(for: path),
        base: try ancestorEntry.map { try blobData(oid: $0.pointee.id, repo: repo) },
        local: try ourEntry.map { try blobData(oid: $0.pointee.id, repo: repo) },
        remote: try theirEntry.map { try blobData(oid: $0.pointee.id, repo: repo) }
      ))
    }
    return conflicts
  }

  private func writeNativeConflictRecords(_ conflicts: [ConflictRecord], repoPath: URL, branch: String) throws {
    guard !conflicts.isEmpty else { return }
    let directory = repoPath
      .appendingPathComponent(".poutine", isDirectory: true)
      .appendingPathComponent("sync", isDirectory: true)
      .appendingPathComponent("native-conflicts", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    let branchPrefix = branch
      .replacingOccurrences(of: "refs/remotes/", with: "")
      .replacingOccurrences(of: "/", with: "_")
    for conflict in conflicts {
      let safePath = conflict.path
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: ":", with: "_")
      let url = directory.appendingPathComponent("\(branchPrefix)_\(safePath).json")
      try VaultFileAccess.replace(encoder.encode(conflict), at: url)
    }
  }

  /// A blob's raw bytes. Never decoded here: a conflict side keeps them as they are (SY1).
  private func blobData(oid: git_oid, repo: OpaquePointer) throws -> Data {
    var oid = oid
    var blobPtr: OpaquePointer?
    try LibGit2Call.check(git_blob_lookup(&blobPtr, repo, &oid), "Unable to read a blob.")
    let blob = try unwrap(blobPtr, "No blob.")
    defer { git_blob_free(blob) }
    let size = Int(git_blob_rawsize(blob))
    guard size > 0, let raw = git_blob_rawcontent(blob) else { return Data() }
    return Data(bytes: raw, count: size)
  }

  private func conflictPath(_ ancestor: UnsafePointer<git_index_entry>?, _ ours: UnsafePointer<git_index_entry>?, _ theirs: UnsafePointer<git_index_entry>?) -> String {
    for entry in [ours, theirs, ancestor] {
      if let path = entry?.pointee.path {
        return String(cString: path)
      }
    }
    return "unknown"
  }

  /// The object kind of a conflicted path from the generated kind registry; a path outside
  /// any kind folder keeps its first segment (legacy / non-object files), else "object".
  private func objectType(for path: String) -> String {
    if let kind = VaultObjectDirectories.kind(forPath: path) { return kind }
    if let first = path.split(separator: "/").first {
      return String(first)
    }
    return "object"
  }

  private func ensureHead(repo: OpaquePointer, branch: String) throws {
    try LibGit2Call.check(git_repository_set_head(repo, refName(for: branch)), "Unable to set git HEAD.")
  }

  private func currentCommitId(repo: OpaquePointer, branch: String) throws -> git_oid? {
    var oid = git_oid()
    let code = git_reference_name_to_id(&oid, repo, refName(for: branch))
    if code == GIT_ENOTFOUND.rawValue || code == GIT_EUNBORNBRANCH.rawValue {
      return nil
    }
    try LibGit2Call.check(code, "Unable to read git reference.")
    return oid
  }

  private func currentTreeId(repo: OpaquePointer, branch: String) throws -> git_oid? {
    guard var commitId = try currentCommitId(repo: repo, branch: branch) else { return nil }
    var commit: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commit, repo, &commitId), "Unable to read current commit.")
    defer { git_commit_free(commit) }
    guard let tree = git_commit_tree_id(commit) else { return nil }
    return tree.pointee
  }

  // MARK: - History + file-read (used by PoutineGitPlugin)

  public struct CommitRecord: Sendable {
    public var revision: String
    public var shortRevision: String
    public var committedAt: String
    public var author: String
    public var subject: String
    public var changedFiles: [ChangedFile]

    /// This commit deleted `path` (name-status `D`): it has no version of the file to show or restore.
    public func deletes(path: String) -> Bool {
      changedFiles.contains { $0.status == "D" && $0.path == path }
    }
  }

  public struct ChangedFile: Sendable {
    public var status: String
    public var path: String
  }

  /// Throws `unrelatedHistory` and records the question (UnrelatedHistories), naming `peer` by
  /// its paired name, when `mainHead` and `branchHead` share no commit and UnrelatedHistoryRule
  /// refuses them (a fresh restore, or a peer that synced before: `syncedBefore`). A device
  /// joining for the first time merges its own unrelated history as before. A history the user
  /// declined is refused without a question, and nothing keeps it.
  private func refuseUnrelatedHistory(
    repo: OpaquePointer, repoPath: URL, mainBranch: String, device: String, peer: PairedDevice, syncedBefore: Bool, mainHead: inout git_oid, branchHead: inout git_oid
  ) throws {
    guard try mergeBase(repo: repo, mainHead, branchHead) == nil else {
      // A forked question (FORK-CHOICE) is about shared history: its import settles it.
      if try UnrelatedHistories.forked(id: device, repoPath: repoPath) != nil { return }
      // The histories share a commit again (the peer's user took this device's history).
      try UnrelatedHistories.forget(id: device, repoPath: repoPath)
      return try setReference(repo: repo, UnrelatedHistories.incomingRef(device: device), to: nil)
    }
    let incoming = try rootsWithReplacedRoots(repo: repo, from: branchHead)
    let local = try rootsWithReplacedRoots(repo: repo, from: mainHead)
    guard let cause = UnrelatedHistoryRule.cause(local: local, incoming: incoming, peerSyncedBefore: syncedBefore) else { return }
    let asked = try UnrelatedHistories.ask(UnrelatedHistoryQuestion(
      id: device, device: device, deviceName: peer.displayName, localHead: LibGit2Call.oidHex(mainHead), incomingHead: LibGit2Call.oidHex(branchHead),
      incomingRoots: incoming.keys.sorted(), cause: cause, askedAt: UtcTimestamp.string(from: Date())
    ), repoPath: repoPath)
    guard asked else {
      try dropHeldUnrelatedHistory(repo: repo, device: device, branch: mainBranch, head: branchHead)
      throw UnrelatedHistoriesError.declined(device: peer.displayName, cause: cause)
    }
    try setReference(repo: repo, UnrelatedHistories.incomingRef(device: device), to: branchHead)
    throw LibGit2RepositoryError.unrelatedHistory(device: peer.displayName, cause: cause)
  }

  /// Whether `head` holds `commit` (is it or descends from it). A commit this repository lacks
  /// is not held.
  private func heldBy(repo: OpaquePointer, _ commit: String, _ head: git_oid) throws -> Bool {
    guard var held = SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.call_1877", { try LibGit2Call.parseOid(commit) })else { return false }
    var commitPtr: OpaquePointer?
    guard git_commit_lookup(&commitPtr, repo, &held) == 0 else { return false }
    git_commit_free(commitPtr)
    return try LibGit2Call.oidEquals(held, head) || isAncestor(repo: repo, ancestor: held, descendant: head)
  }

  /// FORK-CHOICE: `peer`'s `incoming` head forks from `parked`, the head a conflict with it holds
  /// pending (they share `base`, neither holds the other). Records the question (cause
  /// `.forked`, each side summed up since `base`), keeps `incoming` under the peer's
  /// unrelated-history ref until the user answers, and throws the typed refusal; `parked` and
  /// the conflict stay as they are.
  private func refuseForkedHistory(repo: OpaquePointer, repoPath: URL, peer: PairedDevice, parked: git_oid, incoming: git_oid, base: git_oid) async throws -> Never {
    let localSide = try await sideSummary(repo: repo, repoPath: repoPath, from: base, to: parked)
    let incomingSide = try await sideSummary(repo: repo, repoPath: repoPath, from: base, to: incoming)
    try UnrelatedHistories.ask(UnrelatedHistoryQuestion(
      id: peer.id, device: peer.id, deviceName: peer.displayName, localHead: LibGit2Call.oidHex(parked), incomingHead: LibGit2Call.oidHex(incoming),
      incomingRoots: [], cause: .forked, askedAt: UtcTimestamp.string(from: Date()), localSide: localSide, incomingSide: incomingSide
    ), repoPath: repoPath)
    try setReference(repo: repo, UnrelatedHistories.incomingRef(device: peer.id), to: incoming)
    throw LibGit2RepositoryError.unrelatedHistory(device: peer.displayName, cause: .forked)
  }

  /// The commits `head` adds over `base` and the files they change.
  private func sideSummary(repo: OpaquePointer, repoPath: URL, from base: git_oid, to head: git_oid) async throws -> HistorySideSummary {
    var walkPtr: OpaquePointer?
    try LibGit2Call.check(git_revwalk_new(&walkPtr, repo), "Unable to walk the history.")
    let walk = try unwrap(walkPtr, "No history walk.")
    defer { git_revwalk_free(walk) }
    var start = head
    var hidden = base
    try LibGit2Call.check(git_revwalk_push(walk, &start), "Unable to walk the history.")
    try LibGit2Call.check(git_revwalk_hide(walk, &hidden), "Unable to walk the history.")
    var commits = 0
    var oid = git_oid()
    while git_revwalk_next(&oid, walk) == 0 { commits += 1 }
    let (from, to) = (LibGit2Call.oidHex(base), LibGit2Call.oidHex(head))
    let files = try await withoutRepoLock(repo) { try await self.changedPaths(repoPath: repoPath, from: from, to: to) }.map(\.path).sorted()
    return HistorySideSummary(commits: commits, fileCount: files.count, files: Array(files.prefix(UnrelatedHistories.summaryFileLimit)))
  }

  /// FORK-CHOICE: settles the question about `device`'s head `incomingHead`, which forks from
  /// `parkedHead`, the head a conflict with it holds pending. Either way the side dropped keeps
  /// its commits under `keptRef` (STORE-1) and the question's ref goes. Keeping the parked head
  /// changes nothing else: the conflict stays, and the peer gets the parked commits with its
  /// resolution. Taking the peer's drops the parked head from the conflict: the merge output it
  /// left in the working tree (the files untouched since) goes back to `branch`'s bytes, the
  /// files the user edited since stay as local edits, its pending ref goes, and the question and
  /// that peer's conflicts settle, so the next sync merges the peer's new head. That answer is
  /// recorded first and finished by the next launch if a kill stops it (PendingForkTake). Refused,
  /// with nothing changed, when the conflict no longer holds `parkedHead` (resolved or moved on
  /// since the question). Runs under the repo write lock (SYNC-3) like every resolution.
  public func settleForkedHistory(repoPath: URL, branch: String, device: String, parkedHead: String, incomingHead: String, takeIncoming: Bool, keptRef: String) async throws {
    // An earlier "Use the peer's" a kill stopped is the answer already given: it is finished.
    if try await finishInterruptedForkTake(repoPath: repoPath, device: device) {
      if takeIncoming { return }
      throw LibGit2RepositoryError.operationFailed("This device already took \(device)'s history (an answer a restart stopped has now finished); nothing else changed.")
    }
    let pending = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: device, branch: branch)
    guard takeIncoming else {
      let repo = try openRepository(at: repoPath)
      defer { closeRepository(repo) }
      try setReference(repo: repo, keptRef, to: try LibGit2Call.parseOid(incomingHead))
      return try setReference(repo: repo, UnrelatedHistories.incomingRef(device: device), to: nil)
    }
    let heads = try await refs(repoPath: repoPath, names: [pending, branch])
    guard heads[pending] == parkedHead, let mainHead = heads[branch] else {
      throw LibGit2RepositoryError.operationFailed("The conflict with \(device) no longer holds the changes this question was about (it was resolved or moved on); nothing changed.")
    }
    let output = try PendingMergeFiles.untouchedDigests(repoPath: repoPath)
    var removed: [String: String] = [:]
    for (path, digest) in output where try await fileData(repoPath: repoPath, atCommit: mainHead, path: path) == nil { removed[path] = digest }
    let take = PendingForkTake(
      device: device, branch: branch, parkedHead: parkedHead, mainHead: mainHead, keptRef: keptRef,
      restored: output.filter { removed[$0.key] == nil }, removed: removed
    )
    try PendingForkTake.record(take, repoPath: repoPath)
    try branchMoveHook?(.forkTake(.recorded))
    try await finishForkTake(repoPath: repoPath, take)
  }

  /// Finishes the "Use the peer's" answer a killed process left partway (PendingForkTake), for
  /// `device` or, when nil, any; true when there was one.
  @discardableResult
  func finishInterruptedForkTake(repoPath: URL, device: String? = nil) async throws -> Bool {
    guard let take = try PendingForkTake.load(repoPath: repoPath), device == nil || take.device == device else { return false }
    try await finishForkTake(repoPath: repoPath, take)
    return true
  }

  /// The steps of a recorded "Use the peer's" answer, in order. Each is one a rerun finishes or
  /// finds done, so a kill after any of them leaves a state the next launch completes: the parked
  /// head goes under its kept ref before anything else, a file still holding the merge's bytes
  /// goes back to main's (one already back, or saved since, is left alone), and the record goes
  /// last (SYNC-4).
  private func finishForkTake(repoPath: URL, _ take: PendingForkTake) async throws {
    do {
      let repo = try openRepository(at: repoPath)
      defer { closeRepository(repo) }
      try setReference(repo: repo, take.keptRef, to: try LibGit2Call.parseOid(take.parkedHead))
      try branchMoveHook?(.forkTake(.kept))
      let baseline = UncommittedWorkingTree.Baseline(commit: try LibGit2Call.parseOid(take.mainHead), dirty: take.restored)
      try checkoutHead(repo: repo, onlyPaths: Set(take.restored.keys), keepingSavesOver: baseline)
      try branchMoveHook?(.forkTake(.restored))
      for (path, digest) in take.removed.sorted(by: { $0.key < $1.key }) {
        let file = repoPath.appendingPathComponent(path)
        // Only the bytes the merge wrote: a save since is a local edit and stays.
        guard let bytes = SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.read_1984", absentIfMissing: true, { try Data(contentsOf: file) }), PendingMergeFiles.digest(of: bytes) == digest else { continue }
        try FileManager.default.removeItem(at: file)
      }
      try branchMoveHook?(.forkTake(.removed))
      try PendingMergeFiles.forget(repoPath: repoPath)
      try branchMoveHook?(.forkTake(.filesForgotten))
      try setReference(repo: repo, refName(for: GitRefPolicy.pendingRemoteTrackingBranch(deviceId: take.device, branch: take.branch)), to: nil)
      try branchMoveHook?(.forkTake(.pendingDropped))
      try setReference(repo: repo, UnrelatedHistories.incomingRef(device: take.device), to: nil)
      try branchMoveHook?(.forkTake(.incomingDropped))
    }
    if let fork = try UnrelatedHistories.forked(id: take.device, repoPath: repoPath), fork.localHead == take.parkedHead {
      try UnrelatedHistories.forget(id: take.device, repoPath: repoPath)
    }
    try branchMoveHook?(.forkTake(.questionSettled))
    _ = try await ConflictInboxManager(repoPath: repoPath).settle(syncConflictsFrom: take.device, keeping: [])
    try branchMoveHook?(.forkTake(.conflictsSettled))
    try PendingForkTake.forget(repoPath: repoPath)
  }

  /// The root commits `head` reaches, each with the roots its fresh-restore trailer replaced.
  private func rootsWithReplacedRoots(repo: OpaquePointer, from head: git_oid) throws -> [String: Set<String>] {
    var walkPtr: OpaquePointer?
    try LibGit2Call.check(git_revwalk_new(&walkPtr, repo), "Unable to walk the history.")
    let walk = try unwrap(walkPtr, "No history walk.")
    defer { git_revwalk_free(walk) }
    var start = head
    try LibGit2Call.check(git_revwalk_push(walk, &start), "Unable to walk the history.")
    var roots: [String: Set<String>] = [:]
    var oid = git_oid()
    while git_revwalk_next(&oid, walk) == 0 {
      var commitPtr: OpaquePointer?
      try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to read a commit.")
      defer { git_commit_free(commitPtr) }
      guard git_commit_parentcount(commitPtr) == 0 else { continue }
      roots[LibGit2Call.oidHex(oid)] = FreshRestoreHistory.replacedRoots(inMessage: git_commit_message(commitPtr).map { String(cString: $0) } ?? "")
    }
    return roots
  }

  /// Points the ref `name` at `commit` (nil deletes it). Remote Sync's tracking ref
  /// (`refs/remotes/origin/main`), written under the repo write lock (SYNC-3).
  public func setRef(repoPath: URL, name: String, to commit: String?) async throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    try setReference(repo: repo, name, to: try commit.map(LibGit2Call.parseOid))
  }

  /// Points `name` at `oid` (nil deletes it; a missing ref is already deleted).
  private func setReference(repo: OpaquePointer, _ name: String, to oid: git_oid?) throws {
    guard var oid else {
      let code = git_reference_remove(repo, name)
      if code != GIT_ENOTFOUND.rawValue { try LibGit2Call.check(code, "Unable to remove \(name).") }
      return
    }
    var reference: OpaquePointer?
    try LibGit2Call.check(git_reference_create(&reference, repo, name, &oid, 1, "poutine sync"), "Unable to write \(name).")
    git_reference_free(reference)
  }

  /// The roots of the history at `repoPath` (a work tree or a `.git` directory); empty when
  /// HEAD has no commit. A fresh restore names them in its trailer (FreshRestoreHistory).
  public func rootCommits(repoPath: URL) throws -> [String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var head = git_oid()
    let code = git_reference_name_to_id(&head, repo, "HEAD")
    if code == GIT_ENOTFOUND.rawValue || code == GIT_EUNBORNBRANCH.rawValue { return [] }
    try LibGit2Call.check(code, "Unable to read HEAD.")
    return try rootsWithReplacedRoots(repo: repo, from: head).keys.sorted()
  }

  /// The root commits reachable from `head` (the same set `rootCommits(repoPath:)` walks from HEAD).
  public func rootCommits(repoPath: URL, reachableFrom head: String) async throws -> [String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    return try rootsWithReplacedRoots(repo: repo, from: try LibGit2Call.parseOid(head)).keys.sorted()
  }

  /// Settles a refused unrelated history (SY6) from `device`, whose head is `incomingHead`.
  /// `adopt` moves `branch` there through `moveBranch` (the whole tree is checked out against the
  /// old index, so this device's files the peer's history lacks are removed), keeps the replaced
  /// head under `keptRef`, and from then on tracks the peer at that head, so the next pull asks
  /// from it. Either way nothing keeps the peer's history for the question any more: its
  /// unrelated-history ref goes, and so does the peer's pending branch when it holds that head.
  public func settleUnrelatedHistory(repoPath: URL, branch: String, device: String, incomingHead: String, adopt: Bool, keptRef: String) async throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var incoming = try LibGit2Call.parseOid(incomingHead)
    if adopt {
      let current = try currentCommitId(repo: repo, branch: branch)
      if let current { try setReference(repo: repo, keptRef, to: current) }
      try moveBranch(repo: repo, repoPath: repoPath, branch: branch, from: current, to: &incoming, message: "Use \(device)'s history", checkout: nil)
      try setReference(repo: repo, refName(for: GitRefPolicy.remoteTrackingBranch(deviceId: device, branch: branch)), to: incoming)
    }
    try dropHeldUnrelatedHistory(repo: repo, device: device, branch: branch, head: incoming)
  }

  /// Drops what keeps `device`'s history at `head` for a question: its unrelated-history ref, and
  /// its pending branch for `branch` when that holds `head` (the import the merge refused).
  private func dropHeldUnrelatedHistory(repo: OpaquePointer, device: String, branch: String, head: git_oid) throws {
    let pending = refName(for: GitRefPolicy.pendingRemoteTrackingBranch(deviceId: device, branch: branch))
    if let held = try currentCommitId(repo: repo, branch: pending), LibGit2Call.oidEquals(held, head) {
      try setReference(repo: repo, pending, to: nil)
    }
    try setReference(repo: repo, UnrelatedHistories.incomingRef(device: device), to: nil)
  }

  // MARK: - Backup/Restore helpers

  /// SY6: an in-place restore is a FORWARD commit, the twin of the Mac's
  /// `commitRestoreForward` (electron/gitRepoBackupStore.ts). The HEAD tree of the backup at
  /// `backupGitDir` (sanitized first, SEC-6; a symlink or gitlink is refused) is committed on
  /// top of `branch` as "Restore vault to <backup day>" with a `Poutine-Restore: <backup commit>`
  /// trailer (RestoreContract), the branch's head as its parent (none when it has no commit).
  /// Only the tree's objects are copied in: the backup's history stays out, so peers receive the
  /// restore as an ordinary change and the next sync never fast-forwards it away. Neither the
  /// branch nor the working tree moves: the restore moves the branch with `moveRestoreRef` and
  /// settles the tree (`InPlaceGitRestore.settle`), as the Mac's update-ref does.
  public func commitRestoreForward(repoPath: URL, backupGitDir: URL, branch: String, calendar: Calendar = .current) async throws -> RestoreCommit {
    try sanitizeUntrustedGitDir(backupGitDir)
    var backupPtr: OpaquePointer?
    try LibGit2Call.check(LibGit2Runtime.openRepository(&backupPtr, at: backupGitDir), "Unable to open the backup.")
    let backup = try unwrap(backupPtr, "libgit2 returned no repository.")
    defer { git_repository_free(backup) }
    try rejectSymlinkOrGitlinkHead(backup)
    var backupHead = git_oid()
    try LibGit2Call.check(git_reference_name_to_id(&backupHead, backup, "HEAD"), "Unable to read the backup commit.")
    var backupCommitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&backupCommitPtr, backup, &backupHead), "Unable to read the backup commit.")
    let backupCommit = try unwrap(backupCommitPtr, "No backup commit.")
    defer { git_commit_free(backupCommit) }
    guard var treeId = git_commit_tree_id(backupCommit)?.pointee else {
      throw LibGit2RepositoryError.operationFailed("The backup commit has no tree.")
    }
    let backupDay = Date(timeIntervalSince1970: TimeInterval(git_commit_time(backupCommit)))

    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    try copyTreeObjects(treeId, from: backup, to: repo)
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_tree_lookup(&treePtr, repo, &treeId), "Unable to read the restored tree.")
    let tree = try unwrap(treePtr, "No restored tree.")
    defer { git_tree_free(tree) }
    var signature: UnsafeMutablePointer<git_signature>?
    try LibGit2Call.check(git_signature_now(&signature, "Poutine", "poutine@local"), "Unable to create git signature.")
    defer { git_signature_free(signature) }
    let message = "\(RestoreContract.inPlaceCommitSubjectPrefix)\(Self.localDateKey(backupDay, calendar: calendar))\n\n"
      + "\(RestoreContract.inPlaceCommitTrailer): \(LibGit2Call.oidHex(backupHead))\n"
    let head = try currentCommitId(repo: repo, branch: branch)
    var commitId = git_oid()
    if var parentId = head {
      var parentPtr: OpaquePointer?
      try LibGit2Call.check(git_commit_lookup(&parentPtr, repo, &parentId), "Unable to read the vault's head.")
      defer { git_commit_free(parentPtr) }
      var parent = parentPtr
      try LibGit2Call.check(git_commit_create(&commitId, repo, nil, signature, signature, nil, message, tree, 1, &parent), "Unable to create the restore commit.")
    } else {
      try LibGit2Call.check(git_commit_create(&commitId, repo, nil, signature, signature, nil, message, tree, 0, nil), "Unable to create the restore commit.")
    }
    return RestoreCommit(commit: LibGit2Call.oidHex(commitId), parent: head.map(LibGit2Call.oidHex))
  }

  /// Moves `branch` from `from` to `to` (nil: no commit) and nothing else: no checkout and no
  /// pending-checkout record, the restore's marker is the record. A branch something else moved
  /// is refused (`branchMovedDuringSync`).
  public func moveRestoreRef(repoPath: URL, branch: String, from: String?, to: String?) throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    guard try currentCommitId(repo: repo, branch: branch).map(LibGit2Call.oidHex) == from else {
      throw LibGit2RepositoryError.branchMovedDuringSync(branch)
    }
    guard let to else {
      var reference: OpaquePointer?
      try LibGit2Call.check(git_reference_lookup(&reference, repo, refName(for: branch)), "Unable to read git branch.")
      defer { git_reference_free(reference) }
      try LibGit2Call.check(git_reference_delete(reference), "Unable to remove git branch.")
      return
    }
    var target = try LibGit2Call.parseOid(to)
    var reference: OpaquePointer?
    let code: Int32
    if let from {
      var expected = try LibGit2Call.parseOid(from)
      code = git_reference_create_matching(&reference, repo, refName(for: branch), &target, 1, &expected, "restore from backup")
    } else {
      code = git_reference_create(&reference, repo, refName(for: branch), &target, 0, "restore from backup")
    }
    git_reference_free(reference)
    if code == GIT_EMODIFIED.rawValue || code == GIT_EEXISTS.rawValue { throw LibGit2RepositoryError.branchMovedDuringSync(branch) }
    try LibGit2Call.check(code, "Unable to update git branch.")
    try ensureHead(repo: repo, branch: branch)
  }

  /// The commit HEAD names; nil when it names none yet.
  public func headCommit(repoPath: URL) throws -> String? {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    var oid = git_oid()
    return git_reference_name_to_id(&oid, repo, "HEAD") == 0 ? LibGit2Call.oidHex(oid) : nil
  }

  /// `rev`'s files and their blob ids, from the first of `gitDirs` that holds it; empty when
  /// none does or `rev` is nil (the Mac's `treeBlobs`).
  public func treeBlobs(gitDirs: [URL], rev: String?) -> [String: String] {
    guard let rev, var oid = SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.call_2189", { try LibGit2Call.parseOid(rev) })else { return [:] }
    for gitDir in gitDirs where FileManager.default.fileExists(atPath: gitDir.path) {
      var repoPtr: OpaquePointer?
      let opened: Int32
      do {
        opened = try LibGit2Runtime.openRepository(&repoPtr, at: gitDir)
      } catch {
        SurfacedSyncFailure.log("git.bundled_lib_git2_repository_driver.open_2192", error)
        continue
      }
      guard opened == 0, let repo = repoPtr else { continue }
      defer { closeRepository(repo) }
      var commitPtr: OpaquePointer?
      guard git_commit_lookup(&commitPtr, repo, &oid) == 0, let commit = commitPtr else { continue }
      defer { git_commit_free(commit) }
      var treePtr: OpaquePointer?
      guard git_commit_tree(&treePtr, commit) == 0, let tree = treePtr else { continue }
      defer { git_tree_free(tree) }
      var blobs: [String: String] = [:]
      do {
        try walkTree(tree, prefix: "", repo: repo, visit: { path, id in blobs[path] = LibGit2Call.oidHex(id) })
      } catch {
        SurfacedSyncFailure.log("git.bundled_lib_git2_repository_driver.call_2201", error)
        continue
      }
      return blobs
    }
    return [:]
  }

  /// The blob id git would give the regular file at `url`; nil when it can't be read.
  public func blobId(ofFile url: URL) -> String? {
    LibGit2Runtime.initialize()
    var oid = git_oid()
    return git_odb_hashfile(&oid, url.path, GIT_OBJECT_BLOB) == 0 ? LibGit2Call.oidHex(oid) : nil
  }

  /// Refuses a HEAD tree holding a symlink or a gitlink before anything in the working tree moves.
  public func rejectLinksAtHead(repoPath: URL) throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    try rejectSymlinkOrGitlinkHead(repo)
  }

  /// Copies `treeId` and everything under it from `source` into `target`'s object store,
  /// skipping the objects `target` already holds.
  private func copyTreeObjects(_ treeId: git_oid, from source: OpaquePointer, to target: OpaquePointer) throws {
    var sourceOdbPtr: OpaquePointer?
    var targetOdbPtr: OpaquePointer?
    try LibGit2Call.check(git_repository_odb(&sourceOdbPtr, source), "Unable to open the backup's objects.")
    defer { git_odb_free(sourceOdbPtr) }
    try LibGit2Call.check(git_repository_odb(&targetOdbPtr, target), "Unable to open the vault's objects.")
    defer { git_odb_free(targetOdbPtr) }
    let sourceOdb = try unwrap(sourceOdbPtr, "No backup object store.")
    let targetOdb = try unwrap(targetOdbPtr, "No vault object store.")
    var pending: [(id: git_oid, isTree: Bool)] = [(treeId, true)]
    while let next = pending.popLast() {
      var oid = next.id
      if git_odb_exists(targetOdb, &oid) == 0 {
        var objectPtr: OpaquePointer?
        try LibGit2Call.check(git_odb_read(&objectPtr, sourceOdb, &oid), "Unable to read a backup object.")
        let object = try unwrap(objectPtr, "No backup object.")
        defer { git_odb_object_free(object) }
        var written = git_oid()
        try LibGit2Call.check(git_odb_write(&written, targetOdb, git_odb_object_data(object), git_odb_object_size(object), git_odb_object_type(object)), "Unable to copy a backup object.")
      }
      guard next.isTree else { continue }
      var treePtr: OpaquePointer?
      try LibGit2Call.check(git_tree_lookup(&treePtr, source, &oid), "Unable to read a backup tree.")
      let tree = try unwrap(treePtr, "No backup tree.")
      defer { git_tree_free(tree) }
      for index in 0..<git_tree_entrycount(tree) {
        guard let entry = git_tree_entry_byindex(tree, index), let id = git_tree_entry_id(entry) else { continue }
        pending.append((id.pointee, git_tree_entry_type(entry) == GIT_OBJECT_TREE))
      }
    }
  }

  /// The day `date` falls on here, `YYYY-MM-DD` (the Mac's `localDateKey`).
  static func localDateKey(_ date: Date, calendar: Calendar) -> String {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  /// Returns the relative paths of all files tracked at the HEAD commit of the
  /// repository at `repoPath`.  Returns an empty array if HEAD is unborn or the
  /// repository has no commits.
  public func listFilesAtHead(repoPath: URL) throws -> [String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    var headOid = git_oid()
    let headResult = git_reference_name_to_id(&headOid, repo, "HEAD")
    guard headResult == 0 else { return [] }

    var commitPtr: OpaquePointer?
    guard git_commit_lookup(&commitPtr, repo, &headOid) == 0, let commit = commitPtr else { return [] }
    defer { git_commit_free(commit) }

    var treePtr: OpaquePointer?
    guard git_commit_tree(&treePtr, commit) == 0, let tree = treePtr else { return [] }
    defer { git_tree_free(tree) }

    var paths: [String] = []
    try walkTree(tree, prefix: "", repo: repo) { path, _ in paths.append(path) }
    return paths.sorted()
  }

  /// Returns the relative paths of all files currently in the git index (staging
  /// area) for the repository at `repoPath`. Callers that restore a vault compare
  /// this list with the index after checkout; the worktree stays in place until then.
  public func listIndexedFiles(repoPath: URL) throws -> [String] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    var indexPtr: OpaquePointer?
    try LibGit2Call.check(git_repository_index(&indexPtr, repo), "Unable to open git index.")
    guard let index = indexPtr else { return [] }
    defer { git_index_free(index) }

    try LibGit2Call.check(git_index_read(index, 1), "Unable to refresh git index.")

    let count = git_index_entrycount(index)
    var paths: [String] = []
    for i in 0..<count {
      guard let entry = git_index_get_byindex(index, i) else { continue }
      paths.append(String(cString: entry.pointee.path))
    }
    return paths
  }

  /// Populates the working tree from the HEAD commit, overwriting any existing
  /// files.  Used after replacing `.git` with a backup to materialise the vault
  /// files tracked at the tip of that backup.
  public func checkoutWorkingTree(repoPath: URL) throws {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    try rejectSymlinkOrGitlinkHead(repo)
    var checkoutOptions = git_checkout_options()
    try LibGit2Call.check(git_checkout_options_init(&checkoutOptions, UInt32(GIT_CHECKOUT_OPTIONS_VERSION)), "Unable to initialize checkout options.")
    checkoutOptions.checkout_strategy = UInt32(GIT_CHECKOUT_FORCE.rawValue)
    try AtomicCheckout.run(repo: repo, options: &checkoutOptions) { try LibGit2Call.check(git_checkout_head(repo, &$0), "Unable to checkout vault working tree.") }
    try applyVaultProtectionToWorkdir(repo: repo)
  }

  /// Populates `workTree` from a repository stored at `gitDir` without copying
  /// that `.git` directory into the destination first.
  public func checkoutWorkingTree(gitDir: URL, workTree: URL) throws {
    try FileManager.default.createDirectory(at: workTree, withIntermediateDirectories: true)

    var repoPtr: OpaquePointer?
    try LibGit2Call.check(
      LibGit2Runtime.openRepository(&repoPtr, at: gitDir),
      "Unable to open git repository for checkout."
    )
    let repo = try unwrap(repoPtr, "libgit2 returned no repository.")
    defer { closeRepository(repo) }

    try LibGit2Call.check(git_repository_set_workdir(repo, workTree.path, 0), "Unable to set checkout working tree.")
    try rejectSymlinkOrGitlinkHead(repo)

    var checkoutOptions = git_checkout_options()
    try LibGit2Call.check(git_checkout_options_init(&checkoutOptions, UInt32(GIT_CHECKOUT_OPTIONS_VERSION)), "Unable to initialize checkout options.")
    checkoutOptions.checkout_strategy = UInt32(GIT_CHECKOUT_FORCE.rawValue)
    try AtomicCheckout.run(repo: repo, options: &checkoutOptions) { try LibGit2Call.check(git_checkout_head(repo, &$0), "Unable to checkout vault working tree.") }
    try applyVaultProtectionToWorkdir(repo: repo)
  }

  /// A restored backup's HEAD tree must pass the one tree rule (`RestorableTreeRule`, the twin of
  /// Electron `assertRestorableTree`): force-checkout of a symlink or a gitlink would plant a link
  /// in the worktree, and a later delete of a path under that name follows it.
  private func rejectSymlinkOrGitlinkHead(_ repo: OpaquePointer) throws {
    var head = git_oid()
    try LibGit2Call.check(git_reference_name_to_id(&head, repo, "HEAD"), "Unable to read HEAD.")
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &head), "Unable to read HEAD commit.")
    let commit = try unwrap(commitPtr, "No HEAD commit.")
    defer { git_commit_free(commit) }
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, commit), "HEAD commit has no tree.")
    let tree = try unwrap(treePtr, "No HEAD tree.")
    defer { git_tree_free(tree) }
    var rule = RestorableTreeRule()
    do {
      try visitRuleCheckedTree(tree, prefix: "", repo: repo, rule: &rule, subtreeLabel: "subtree") { _, _ in }
    } catch let refusal as RestorableTreeRule.Refusal {
      throw LibGit2RepositoryError.operationFailed(refusal.backupMessage)
    }
  }

  /// Walks every entry under `tree`, checks each against `rule` (mode and path), recurses into subtrees
  /// (a subtree that can't be read throws "Unable to read <subtreeLabel> <path>.") and hands every
  /// non-tree entry to `onEntry` with its full path.
  private func visitRuleCheckedTree(
    _ tree: OpaquePointer,
    prefix: String,
    repo: OpaquePointer,
    rule: inout RestorableTreeRule,
    subtreeLabel: String,
    onEntry: (String, OpaquePointer) throws -> Void
  ) throws {
    let count = git_tree_entrycount(tree)
    for i in 0..<count {
      guard let entry = git_tree_entry_byindex(tree, i) else { continue }
      let name = git_tree_entry_name(entry).map { String(cString: $0) } ?? ""
      let fullPath = prefix.isEmpty ? name : "\(prefix)/\(name)"
      let mode = git_tree_entry_filemode(entry)
      #if os(Windows)
      try rule.visit(mode: UInt32(bitPattern: mode.rawValue), path: fullPath)
      #else
      try rule.visit(mode: mode.rawValue, path: fullPath)
      #endif
      if mode == GIT_FILEMODE_TREE {
        guard let oidPtr = git_tree_entry_id(entry) else { continue }
        var subOid = oidPtr.pointee
        var subtreePtr: OpaquePointer?
        try LibGit2Call.check(git_tree_lookup(&subtreePtr, repo, &subOid), "Unable to read \(subtreeLabel) \(fullPath).")
        let subtree = try unwrap(subtreePtr, "No \(subtreeLabel) \(fullPath).")
        defer { git_tree_free(subtree) }
        try visitRuleCheckedTree(subtree, prefix: fullPath, repo: repo, rule: &rule, subtreeLabel: subtreeLabel, onEntry: onEntry)
      } else {
        try onEntry(fullPath, entry)
      }
    }
  }

  // Recursively enumerates a git tree, appending relative file paths to `paths`.
  /// Calls `visit` with the path and object id of each non-tree entry under `tree`.
  private func walkTree(_ tree: OpaquePointer, prefix: String, repo: OpaquePointer, visit: (String, git_oid) -> Void) throws {
    let count = git_tree_entrycount(tree)
    for i in 0..<count {
      guard let entry = git_tree_entry_byindex(tree, i) else { continue }
      guard let rawName = git_tree_entry_name(entry) else { continue }
      let name = String(cString: rawName)
      let fullPath = prefix.isEmpty ? name : "\(prefix)/\(name)"
      let entryType = git_tree_entry_type(entry)
      if entryType == GIT_OBJECT_TREE {
        guard let oidPtr = git_tree_entry_id(entry) else { continue }
        var oid = oidPtr.pointee
        var subtreePtr: OpaquePointer?
        guard git_tree_lookup(&subtreePtr, repo, &oid) == 0, let subtree = subtreePtr else { continue }
        defer { git_tree_free(subtree) }
        try walkTree(subtree, prefix: fullPath, repo: repo, visit: visit)
      } else if let oidPtr = git_tree_entry_id(entry) {
        visit(fullPath, oidPtr.pointee)
      }
    }
  }

  /// Expanded (decompressed) size ceiling for the blobs ONE import brings in — guards a
  /// content decompression bomb that the compressed `maxBundleBytes` bound doesn't catch. Only
  /// blobs new to this repository count (SY5): a vault's whole tree may be any size, so a vault
  /// over this size keeps importing; whole-tree limits stay the entry count and the depth.
  public static let defaultMaxImportedBlobBytes = 256 * 1024 * 1024
  /// Reject an imported head tree that breaks the one tree rule (`RestorableTreeRule`: links,
  /// submodules, other modes, nesting, entry count), has paths
  /// outside the syncable allowlist, or whose blobs new to this repository (the ones the
  /// imported pack holds) expand beyond the size ceiling — run before any ref update so a
  /// rejected tree never reaches force-checkout.
  private func validateImportedTree(commit oid: inout git_oid, repo: OpaquePointer, importedPackFiles: [URL]) throws {
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Imported bundle head commit missing.")
    defer { git_commit_free(commitPtr) }
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, commitPtr), "Imported bundle head commit has no tree.")
    let tree = try unwrap(treePtr, "No imported tree.")
    defer { git_tree_free(tree) }
    var odbPtr: OpaquePointer?
    try LibGit2Call.check(git_repository_odb(&odbPtr, repo), "Unable to open Git object database.")
    let odb = try unwrap(odbPtr, "No Git object database was opened.")
    defer { git_odb_free(odb) }
    let importedPack = try packObjectDatabase(importedPackFiles)
    defer { if let importedPack { git_odb_free(importedPack) } }
    var totals = ImportedTreeTotals()
    var rule = RestorableTreeRule()
    do {
      try validateImportedTreeEntries(tree, prefix: "", repo: repo, odb: odb, importedPack: importedPack, totals: &totals, rule: &rule)
    } catch let refusal as RestorableTreeRule.Refusal {
      throw LibGit2RepositoryError.operationFailed(refusal.importMessage)
    }
  }

  /// What one import's tree walk has counted: the new blobs (by id, each
  /// counted once however many paths name it) with their expanded size.
  private struct ImportedTreeTotals {
    var newBlobBytes = 0
    var newBlobs = Set<String>()
  }

  /// An object database holding only the imported pack: a blob it holds is new to this
  /// repository (a thin pack's indexer appends the few local delta bases it needs too, so those
  /// count as new: conservative). Nil when the import added no pack file: the repository already
  /// held that very pack, so nothing in it is new.
  private func packObjectDatabase(_ packFiles: [URL]) throws -> OpaquePointer? {
    guard let index = packFiles.first(where: { $0.pathExtension == "idx" }) else { return nil }
    var odbPtr: OpaquePointer?
    try LibGit2Call.check(git_odb_new(&odbPtr), "Unable to open the imported pack.")
    let odb = try unwrap(odbPtr, "No imported pack database was opened.")
    var backend: UnsafeMutablePointer<git_odb_backend>?
    guard git_odb_backend_one_pack(&backend, index.path) == 0, let backend, git_odb_add_backend(odb, backend, 1) == 0 else {
      git_odb_free(odb)
      throw LibGit2RepositoryError.operationFailed("Unable to read the imported pack index.")
    }
    return odb
  }

  private func validateImportedTreeEntries(_ tree: OpaquePointer, prefix: String, repo: OpaquePointer, odb: OpaquePointer, importedPack: OpaquePointer?, totals: inout ImportedTreeTotals, rule: inout RestorableTreeRule) throws {
    try visitRuleCheckedTree(tree, prefix: prefix, repo: repo, rule: &rule, subtreeLabel: "imported subtree") { fullPath, entry in
      // Enforce the syncable-path allowlist on import. The export side filters
      // derived/privileged paths via a denylist, but a malicious peer can
      // hand-craft a tree containing them, so reject here too.
      guard GitRefPolicy.isSyncablePath(fullPath) else {
        throw LibGit2RepositoryError.operationFailed("Imported bundle contains non-syncable path \(fullPath).")
      }
      if let oidPtr = git_tree_entry_id(entry) {
        // Only a blob this import brings in counts (SY5), once. Its size comes from the object
        // header (a packed delta's header names its result size): never inflate a whole blob
        // just to measure it (zlib / delta bomb).
        var blobOid = oidPtr.pointee
        guard let importedPack, git_odb_exists(importedPack, &blobOid) == 1, totals.newBlobs.insert(LibGit2Call.oidHex(blobOid)).inserted else { return }
        var length = 0
        var type = GIT_OBJECT_ANY
        try LibGit2Call.check(git_odb_read_header(&length, &type, odb, &blobOid), "Unable to read imported blob \(fullPath).")
        totals.newBlobBytes += length
        guard totals.newBlobBytes <= maxImportedBlobBytes else {
          throw LibGit2RepositoryError.operationFailed("Imported bundle brings in more than \(maxImportedBlobBytes / (1024 * 1024)) MB of new files at once.")
        }
      }
    }
  }

  // MARK: - History + file-read (used by PoutineGitPlugin)

  public func commitLog(repoPath: URL, maxCount: Int = 100, cursor: String? = nil) throws -> [CommitRecord] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    return try walkCommitRecords(repo: repo, maxCount: maxCount, cursor: cursor, includeAuthor: true) { _ in true }
  }

  public func fileLog(repoPath: URL, filePath: String, maxCount: Int = 100, cursor: String? = nil) throws -> [CommitRecord] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    return try walkCommitRecords(repo: repo, maxCount: maxCount, cursor: cursor, includeAuthor: false) { commit in
      commitTouchesPath(commit, repo: repo, filePath: filePath)
    }
  }

  private func walkCommitRecords(
    repo: OpaquePointer,
    maxCount: Int,
    cursor: String?,
    includeAuthor: Bool,
    shouldInclude: (OpaquePointer) throws -> Bool
  ) throws -> [CommitRecord] {
    var walk: OpaquePointer?
    try LibGit2Call.check(git_revwalk_new(&walk, repo), "Unable to create revwalk.")
    defer { git_revwalk_free(walk) }
    git_revwalk_sorting(walk, UInt32(GIT_SORT_TOPOLOGICAL.rawValue | GIT_SORT_TIME.rawValue))
    guard git_revwalk_push_head(walk) == 0 else { return [] }

    var records: [CommitRecord] = []
    var oid = git_oid()
    var cursorSeen = cursor == nil
    while git_revwalk_next(&oid, walk) == 0, records.count < maxCount {
      var commitPtr: OpaquePointer?
      guard git_commit_lookup(&commitPtr, repo, &oid) == 0, let commit = commitPtr else { continue }
      defer { git_commit_free(commit) }
      let sha = LibGit2Call.oidHex(oid)
      if !cursorSeen {
        if sha == cursor { cursorSeen = true }
        continue
      }
      guard try shouldInclude(commit) else { continue }
      let author = includeAuthor ? commitAuthor(commit) : ""
      let subject = git_commit_summary(commit).map { String(cString: $0) } ?? ""
      records.append(CommitRecord(
        revision: sha,
        shortRevision: String(sha.prefix(7)),
        committedAt: iso8601FromGitTime(git_commit_time(commit)),
        author: author,
        subject: subject,
        changedFiles: changedFilesForCommit(commit, repo: repo)
      ))
    }
    return records
  }

  /// Raw bytes of `filePath` in `commitSha`'s tree; nil when the path is absent.
  public func fileData(repoPath: URL, atCommit commitSha: String, path filePath: String) async throws -> Data? {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    return try fileBytes(repo: repo, atCommit: commitSha, path: filePath)
  }

  /// A file's exact bytes at a commit; nil when the commit's tree has no entry at `path`.
  private func fileBytes(repo: OpaquePointer, atCommit commitSha: String, path filePath: String) throws -> Data? {
    var oid = try LibGit2Call.parseOid(commitSha)
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to look up commit.")
    let commit = try unwrap(commitPtr, "No commit for sha \(commitSha)")
    defer { git_commit_free(commit) }
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, commit), "Unable to get commit tree.")
    let tree = try unwrap(treePtr, "No tree for commit.")
    defer { git_tree_free(tree) }
    var entryPtr: OpaquePointer?
    let code = git_tree_entry_bypath(&entryPtr, tree, filePath)
    if code == GIT_ENOTFOUND.rawValue { return nil }
    try LibGit2Call.check(code, "Unable to look up \(filePath).")
    let entry = try unwrap(entryPtr, "No tree entry for \(filePath).")
    defer { git_tree_entry_free(entry) }
    return try blobData(oid: git_tree_entry_id(entry).pointee, repo: repo)
  }

  /// Merge base of two commits; nil when they share no history.
  public func mergeBase(repoPath: URL, _ a: String, _ b: String) async throws -> String? {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    return try mergeBase(repo: repo, try LibGit2Call.parseOid(a), try LibGit2Call.parseOid(b)).map(LibGit2Call.oidHex)
  }

  public func fileContentAtCommit(repoPath: URL, filePath: String, commitSha: String) throws -> String {
    let data = try fileDataAtCommit(repoPath: repoPath, filePath: filePath, commitSha: commitSha)
    // A file that isn't UTF-8 text is refused, never read as "" (an empty version).
    guard let text = ConflictSide.reading(data).text else {
      throw LibGit2RepositoryError.notTextFile(path: filePath)
    }
    return text
  }

  /// A file's exact bytes at a commit: History shows a binary version's size and restores these bytes.
  public func fileDataAtCommit(repoPath: URL, filePath: String, commitSha: String) throws -> Data {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }
    guard let data = try fileBytes(repo: repo, atCommit: commitSha, path: filePath) else {
      throw LibGit2RepositoryError.operationFailed("File \(filePath) not found in commit \(commitSha).")
    }
    return data
  }

  private func commitTouchesPath(_ commit: OpaquePointer, repo: OpaquePointer, filePath: String) -> Bool {
    var treePtr: OpaquePointer?
    guard git_commit_tree(&treePtr, commit) == 0, let tree = treePtr else { return false }
    defer { git_tree_free(tree) }

    var parentTreePtr: OpaquePointer?
    if git_commit_parentcount(commit) > 0 {
      var parentPtr: OpaquePointer?
      guard git_commit_parent(&parentPtr, commit, 0) == 0, let parent = parentPtr else { return false }
      defer { git_commit_free(parent) }
      guard git_commit_tree(&parentTreePtr, parent) == 0 else { return false }
    }
    defer { parentTreePtr.map { git_tree_free($0) } }

    var diffPtr: OpaquePointer?
    guard git_diff_tree_to_tree(&diffPtr, repo, parentTreePtr, tree, nil) == 0, let diff = diffPtr else { return false }
    defer { git_diff_free(diff) }

    let count = git_diff_num_deltas(diff)
    for i in 0..<count {
      if let delta = git_diff_get_delta(diff, i) {
        let newFile = delta.pointee.new_file.path.flatMap { String(cString: $0) } ?? ""
        let oldFile = delta.pointee.old_file.path.flatMap { String(cString: $0) } ?? ""
        if newFile == filePath || oldFile == filePath { return true }
      }
    }
    return false
  }

  public func changedPaths(repoPath: URL, from baseCommit: String?, to headCommit: String) async throws -> [SyncChangedPath] {
    let repo = try openRepository(at: repoPath)
    defer { closeRepository(repo) }

    let headTree = try lookupCommitTree(repo: repo, commit: headCommit)
    defer { git_tree_free(headTree) }
    var baseTree: OpaquePointer?
    if let baseCommit, !baseCommit.isEmpty {
      // A base we no longer have (shallow/pruned) isn't fatal — diffing head against an empty
      // tree just marks everything changed, and the caller falls back to a full reload anyway.
      baseTree = SurfacedSyncFailure.optional("git.bundled_lib_git2_repository_driver.call_2691", { try lookupCommitTree(repo: repo, commit: baseCommit) })
    }
    defer { baseTree.map { git_tree_free($0) } }

    var diffPtr: OpaquePointer?
    // A diff git can't compute is unknown, never "nothing changed": the caller reindexes the
    // whole vault (or holds back) instead of skipping the sync's changes.
    guard git_diff_tree_to_tree(&diffPtr, repo, baseTree, headTree, nil) == 0, let diff = diffPtr else {
      throw LibGit2RepositoryError.operationFailed("Unable to diff \(baseCommit ?? "the empty tree") against \(headCommit).")
    }
    defer { git_diff_free(diff) }

    var out: [SyncChangedPath] = []
    let count = git_diff_num_deltas(diff)
    for i in 0..<count {
      guard let delta = git_diff_get_delta(diff, i) else { continue }
      let newFile = delta.pointee.new_file.path.flatMap { String(cString: $0) } ?? ""
      let oldFile = delta.pointee.old_file.path.flatMap { String(cString: $0) } ?? ""
      let status = statusLabel(delta.pointee.status)
      // Added/modified → the NEW path must be re-read; deleted → the OLD path must be removed.
      // Renames (when surfaced) carry both: re-read the new, delete the old.
      let primary = newFile.isEmpty ? oldFile : newFile
      if !primary.isEmpty { out.append(SyncChangedPath(path: primary, status: status)) }
      if !oldFile.isEmpty, oldFile != primary { out.append(SyncChangedPath(path: oldFile, status: "D")) }
    }
    return out
  }

  /// Look up a commit by sha and return its (owned) tree pointer. Caller frees the tree.
  private func lookupCommitTree(repo: OpaquePointer, commit sha: String) throws -> OpaquePointer {
    var oid = try LibGit2Call.parseOid(sha)
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to look up commit \(sha).")
    let commit = try unwrap(commitPtr, "No commit for \(sha).")
    defer { git_commit_free(commit) }
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, commit), "Unable to read tree for \(sha).")
    return try unwrap(treePtr, "No tree for \(sha).")
  }

  private func changedFilesForCommit(_ commit: OpaquePointer, repo: OpaquePointer) -> [ChangedFile] {
    var treePtr: OpaquePointer?
    guard git_commit_tree(&treePtr, commit) == 0, let tree = treePtr else { return [] }
    defer { git_tree_free(tree) }

    var parentTreePtr: OpaquePointer?
    if git_commit_parentcount(commit) > 0 {
      var parentPtr: OpaquePointer?
      if git_commit_parent(&parentPtr, commit, 0) == 0, let parent = parentPtr {
        defer { git_commit_free(parent) }
        _ = git_commit_tree(&parentTreePtr, parent)
      }
    }
    defer { parentTreePtr.map { git_tree_free($0) } }

    var diffPtr: OpaquePointer?
    guard git_diff_tree_to_tree(&diffPtr, repo, parentTreePtr, tree, nil) == 0, let diff = diffPtr else { return [] }
    defer { git_diff_free(diff) }

    var files: [ChangedFile] = []
    let count = git_diff_num_deltas(diff)
    for i in 0..<count {
      guard let delta = git_diff_get_delta(diff, i) else { continue }
      let newFile = delta.pointee.new_file.path.flatMap { String(cString: $0) } ?? ""
      let oldFile = delta.pointee.old_file.path.flatMap { String(cString: $0) } ?? ""
      let path = newFile.isEmpty ? oldFile : newFile
      guard !path.isEmpty else { continue }
      files.append(ChangedFile(status: statusLabel(delta.pointee.status), path: path))
    }
    return files
  }

  private func statusLabel(_ status: git_delta_t) -> String {
    switch status {
    case GIT_DELTA_ADDED:
      return "A"
    case GIT_DELTA_DELETED:
      return "D"
    case GIT_DELTA_RENAMED:
      return "R"
    case GIT_DELTA_COPIED:
      return "C"
    case GIT_DELTA_TYPECHANGE:
      return "T"
    case GIT_DELTA_CONFLICTED:
      return "U"
    default:
      return "M"
    }
  }

  private func commitAuthor(_ commit: OpaquePointer) -> String {
    git_commit_author(commit).flatMap { sig -> String? in
      guard let name = sig.pointee.name else { return nil }
      return String(cString: name)
    } ?? ""
  }

  private func iso8601FromGitTime(_ t: Int64) -> String {
    GitTime(secondsSince1970: t).iso8601
  }

  private func refName(for branch: String) -> String {
    if branch.hasPrefix("refs/") {
      return branch
    }
    return "refs/heads/\(branch)"
  }

  private func unwrap(_ repo: OpaquePointer?, _ message: String) throws -> OpaquePointer {
    guard let repo else {
      throw LibGit2RepositoryError.operationFailed(message)
    }
    return repo
  }
}
