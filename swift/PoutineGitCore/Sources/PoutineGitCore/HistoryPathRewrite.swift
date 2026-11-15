import Clibgit2
import Foundation
import PoutineFileProtection
import PoutineSyncCore

/// Rewrites one note out of `main` (PV6). Only `note/<one>.md` is accepted, and
/// `note/assets/<stem>` is removed with it. A non-merge whose rewritten tree
/// matches its mapped parent is dropped; a two-parent merge is kept. Other
/// branches are not moved, so a peer ref keeps the note; the remote's parked import is
/// rewritten the same way (`rewriteParked`). No change means no
/// pack, no branch move and no push. The pre-rewrite pack is written first,
/// owner-only, under restore leftovers. A failed move or scrub rolls `main`
/// back and deletes that pack.
public enum HistoryPathRewrite {
  public struct Outcome: Sendable {
    public var changed: Bool
    public var rewrittenCommits: Int
    public var oldHead: String
    public var newHead: String
    public var packPath: String?
    public var notePath: String
  }

  /// `note/<one>.md`, plus the asset directory dropped with it. Any other path, and any `..`
  /// path (including `note/../settings/settings.yaml`), throws.
  public static func requireNotePath(_ raw: String) throws -> (note: String, asset: String) {
    let path = raw.replacingOccurrences(of: "\\", with: "/")
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    let file = parts.count == 2 ? parts[1] : ""
    let stem = file.hasSuffix(".md") ? String(file.dropLast(3)) : ""
    guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("//"),
          !parts.contains(".."), !parts.contains("."), !parts.contains(""),
          parts.count == 2, parts[0] == "note",
          file.hasSuffix(".md"), !stem.isEmpty, !stem.hasPrefix(".") else {
      throw LibGit2RepositoryError.operationFailed("Only a single note file can be erased from remote history.")
    }
    return ("note/\(file)", "note/assets/\(stem)")
  }

  /// `previewOnly` reports how many commits would change and does not pack or
  /// move the branch. Replacement commits are still written; they stay
  /// unreachable until a later erase moves `main`.
  public static func rewrite(
    driver: BundledLibGit2RepositoryDriver,
    repoPath: URL,
    branch: String,
    objectPath: String,
    previewOnly: Bool
  ) async throws -> Outcome {
    let paths = try requireNotePath(objectPath)
    let heads = try await driver.refs(repoPath: repoPath, names: [branch])
    guard let oldHead = heads[branch], !oldHead.isEmpty else {
      throw LibGit2RepositoryError.operationFailed("No \(branch) branch to erase a note from.")
    }
    let outcome = try planned(repoPath: repoPath, head: oldHead, paths: paths)
    if !outcome.changed || previewOnly { return outcome }
    return try await apply(outcome, driver: driver, repoPath: repoPath, paths: paths) { head in
      try await driver.moveBranchHead(repoPath: repoPath, branch: branch, to: head, message: head == oldHead ? "Roll back history erase" : "Erase \(paths.note) from history")
    }
  }

  /// The parked import `ref` (the peer's head a merge that stopped on a conflict holds pending)
  /// rewritten as `rewrite` rewrites `main`: an erased head forks from a parked head that still
  /// holds the note, and the import that would replace it is refused (PENDING-FORK). Only the
  /// ref moves, no checkout; the pre-rewrite pack is kept, and the copies of the note and its
  /// assets the stopped merge left in the working tree go with the held record of them. nil
  /// when there is no such ref.
  public static func rewriteParked(driver: BundledLibGit2RepositoryDriver, repoPath: URL, ref: String, objectPath: String) async throws -> Outcome? {
    let paths = try requireNotePath(objectPath)
    guard let oldHead = try await driver.refs(repoPath: repoPath, names: [ref])[ref], !oldHead.isEmpty else { return nil }
    let outcome = try planned(repoPath: repoPath, head: oldHead, paths: paths)
    guard outcome.changed else { return outcome }
    let rewritten = try await apply(outcome, driver: driver, repoPath: repoPath, paths: paths) { head in
      try await driver.setRef(repoPath: repoPath, name: ref, to: head)
    }
    let held = try PendingMergeFiles.recorded(repoPath: repoPath).filter { $0 == paths.note || $0.hasPrefix("\(paths.asset)/") }
    try PendingMergeFiles.forget(held, repoPath: repoPath)
    return rewritten
  }

  /// A peer's tracked head `ref` rewritten as `rewrite` rewrites `main` (ERASE-LAN): only the
  /// ref moves and the working tree is left as it is; the pre-rewrite pack is kept. nil when
  /// there is no such ref.
  static func rewriteRef(driver: BundledLibGit2RepositoryDriver, repoPath: URL, ref: String, objectPath: String) async throws -> Outcome? {
    let paths = try requireNotePath(objectPath)
    guard let oldHead = try await driver.refs(repoPath: repoPath, names: [ref])[ref], !oldHead.isEmpty else { return nil }
    let outcome = try planned(repoPath: repoPath, head: oldHead, paths: paths)
    guard outcome.changed else { return outcome }
    return try await apply(outcome, driver: driver, repoPath: repoPath, paths: paths, scrubWorkingTree: false) { head in
      try await driver.setRef(repoPath: repoPath, name: ref, to: head)
    }
  }

  /// `head` with `objectPath` erased from its history, the head `rewrite` would leave; `head`
  /// itself when its history never held the note. Writes the replacement commits (unreachable
  /// until a ref takes one) and moves nothing.
  static func erasedHead(repoPath: URL, head: String, objectPath: String) throws -> String {
    try erasedHead(repoPath: repoPath, head: head, objectPaths: [objectPath], seed: nil).head
  }

  /// `head` with every note of `objectPaths` erased from its history in one pass, as `rewrite`
  /// would leave it after erasing them one by one, and how many commits the pass read. `seed` is
  /// a head `head` holds whose erased commit is already known (ERASE-LAN-2): only the commits
  /// after it are read. A commit after it that reaches history behind it by another parent reads
  /// the whole history instead.
  static func erasedHead(repoPath: URL, head: String, objectPaths: [String], seed: (original: String, erased: String)?) throws -> (head: String, walked: Int) {
    let drop = try droppedPaths(objectPaths)
    guard let planned = try seed.flatMap({ try plan(repoPath: repoPath, head: head, drop: drop, seed: $0) }) ?? plan(repoPath: repoPath, head: head, drop: drop, seed: nil) else {
      throw LibGit2RepositoryError.operationFailed("Unable to erase a note from a head's history.")
    }
    return (planned.rewrittenCommits > 0 ? planned.newHead : head, planned.walkedCommits)
  }

  /// Every commit of `head`'s history that erasing the notes of `objectPaths` replaces, sent to
  /// the commit that replaces it (its parent's replacement when the commit is dropped). Writes the
  /// replacement commits (unreachable until a ref takes one) and moves nothing.
  static func erasedCommits(repoPath: URL, head: String, objectPaths: [String]) throws -> [String: String] {
    try plan(repoPath: repoPath, head: head, drop: droppedPaths(objectPaths), seed: nil)?.map ?? [:]
  }

  /// The tree paths erasing the notes of `objectPaths` drops: each note and its asset.
  private static func droppedPaths(_ objectPaths: [String]) throws -> [String] {
    try objectPaths.flatMap { path -> [String] in
      let paths = try requireNotePath(path)
      return [paths.note, paths.asset]
    }
  }

  /// The notes of `objectPaths` (or their assets) that a commit `head` reaches holds, leaving out
  /// the commits `hiding` reaches, and how many commits that read.
  static func notesHeld(repoPath: URL, head: String, hiding: [String], objectPaths: [String]) throws -> (notes: Set<String>, walked: Int) {
    let repo = try open(repoPath)
    defer { git_repository_free(repo) }
    let order = try commitOrder(repo: repo, head: head, hiding: hiding)
    var held = Set<String>()
    for oid in order {
      for path in objectPaths where !held.contains(path) {
        let paths = try requireNotePath(path)
        if try entryExists(repo: repo, commit: LibGit2Call.oidHex(oid), path: paths.note) || entryExists(repo: repo, commit: LibGit2Call.oidHex(oid), path: paths.asset) {
          held.insert(path)
        }
      }
      if held.count == objectPaths.count { break }
    }
    return (held, order.count)
  }

  /// The pack of everything `head` reaches, kept owner-only under restore leftovers before a
  /// rewrite stops a ref from reaching it (STORE-1).
  @discardableResult
  static func keepPreRewritePack(driver: BundledLibGit2RepositoryDriver, repoPath: URL, head: String) async throws -> URL {
    let pack = try await driver.reachableCommitPack(repoPath: repoPath, headCommit: head)
    return try writePack(pack.data, repoPath: repoPath, name: head)
  }

  /// Device-local (`.poutine/` never syncs): every erase this device took into its own `main`,
  /// its own (`RemoteRelaySyncService` erase) or one it adopted from the remote or a LAN peer,
  /// oldest first and at most `erasuresKept`. Its bundles name the ones their head holds, and
  /// the peer that receives one verifies it before rewriting its copy (ERASE-LAN).
  static let erasuresPath = ".poutine/sync/history-erasures.json"
  static let erasuresKept = 32

  /// A missing file is no erase; one that cannot be read throws (READ-2).
  static func erasures(repoPath: URL) throws -> [RemoteHistoryErasure] {
    try sidecarList(erasuresPath, repoPath: repoPath)
  }

  /// The list a device-local sidecar under `.poutine/` holds: empty when the file is missing; a
  /// file that cannot be read throws (READ-2).
  static func sidecarList<Element: Decodable>(_ path: String, repoPath: URL) throws -> [Element] {
    let data: Data
    do {
      data = try Data(contentsOf: repoPath.appendingPathComponent(path))
    } catch CocoaError.fileReadNoSuchFile {
      return []
    }
    return try JSONDecoder().decode([Element].self, from: data)
  }

  /// Records `erasure`, and moves the `newHead` of every erase recorded before it to that head
  /// with this note erased too, the head this erase rewrote it to (ERASE-LAN-2): it stays history
  /// `main` holds, so a bundle still names that erase, a sync base before it still counts, and a
  /// peer that took neither verifies both from one head. One whose head can't be read stays.
  static func record(_ erasure: RemoteHistoryErasure, repoPath: URL) throws {
    try SyncSidecarFile.write(Array(recorded(erasure, repoPath: repoPath).suffix(erasuresKept)), to: repoPath.appendingPathComponent(erasuresPath))
  }

  /// The list `record` writes (not trimmed): the earlier erases at their moved heads, then `erasure`.
  /// The relay push names the same list on the remote, so a peer counts every erase in the head it fetches.
  static func recorded(_ erasure: RemoteHistoryErasure, repoPath: URL) throws -> [RemoteHistoryErasure] {
    var kept = try erasures(repoPath: repoPath).filter { $0.newHead != erasure.newHead }
    // Each kept head is later history than the one before it, so the previous head's rewrite seeds
    // the next: only the commits after it are read (a head that does not hold it reads the whole history).
    var seed: (original: String, erased: String)?
    for index in kept.indices {
      let original = kept[index].newHead
      let rewritten = SurfacedSyncFailure.optional("git.history_path_rewrite.call_187", { try erasedHead(repoPath: repoPath, head: original, objectPaths: [erasure.notePath], seed: seed).head })
      kept[index].newHead = rewritten ?? original
      seed = rewritten.map { (original: original, erased: $0) }
    }
    kept.append(erasure)
    return kept
  }

  private static func planned(repoPath: URL, head: String, paths: (note: String, asset: String)) throws -> Outcome {
    guard let planned = try plan(repoPath: repoPath, head: head, drop: [paths.note, paths.asset], seed: nil) else {
      throw LibGit2RepositoryError.operationFailed("Unable to erase \(paths.note) from history.")
    }
    return Outcome(
      changed: planned.rewrittenCommits > 0 && planned.newHead != head,
      rewrittenCommits: planned.rewrittenCommits,
      oldHead: head,
      newHead: planned.newHead,
      packPath: nil,
      notePath: paths.note
    )
  }

  /// Writes the pre-rewrite pack, `move`s the ref to the new head and scrubs the note out of
  /// the working tree. A failed move or scrub `move`s the ref back and deletes the pack.
  private static func apply(
    _ planned: Outcome, driver: BundledLibGit2RepositoryDriver, repoPath: URL, paths: (note: String, asset: String),
    scrubWorkingTree: Bool = true, move: (String) async throws -> Void
  ) async throws -> Outcome {
    var outcome = planned
    let packURL = try await keepPreRewritePack(driver: driver, repoPath: repoPath, head: outcome.oldHead)
    outcome.packPath = packURL.path
    do {
      try await move(outcome.newHead)
      try scrub(repoPath: repoPath, head: outcome.newHead, note: paths.note, asset: paths.asset, workingTree: scrubWorkingTree)
    } catch {
      _ = await SurfacedSyncFailure.optional("git.history_path_rewrite.call_220", { try await move(outcome.oldHead) })
      _ = SurfacedSyncFailure.optional("git.history_path_rewrite.remove_221", absentIfMissing: true, { try FileManager.default.removeItem(at: packURL) })
      throw error
    }
    return outcome
  }

  private struct Planned {
    var newHead: String
    var rewrittenCommits: Int
    var walkedCommits: Int
    var map: [String: String]
  }

  private struct TreeResult {
    var oid: git_oid
    var empty: Bool
  }

  /// Walks `main` oldest-first. `map` sends an original commit to the commit
  /// that replaces it (a new oid, or its parent when the commit is dropped). With a `seed`, only
  /// the commits after its original are walked and the original maps to its erased commit; nil
  /// when a walked commit has a parent behind the seed that is not the seed itself.
  private static func plan(repoPath: URL, head: String, drop: [String], seed: (original: String, erased: String)?) throws -> Planned? {
    let repo = try open(repoPath)
    defer { git_repository_free(repo) }
    let order = try commitOrder(repo: repo, head: head, hiding: seed.map { [$0.original] } ?? [])
    var map: [String: String] = seed.map { [$0.original: $0.erased] } ?? [:]
    var walked = Set<String>()
    var cache: [String: TreeResult] = [:]
    var rewritten = 0
    for stored in order {
      var oid = stored
      let hex = LibGit2Call.oidHex(oid)
      var commitPtr: OpaquePointer?
      try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to read a commit while erasing history.")
      let commit = try unwrap(commitPtr)
      defer { git_commit_free(commit) }
      guard let oldTreePtr = git_commit_tree_id(commit) else {
        throw LibGit2RepositoryError.operationFailed("A commit has no tree.")
      }
      let oldTree = oldTreePtr.pointee
      let rewrittenTree = try rewriteTree(repo: repo, oid: oldTree, prefix: "", drop: drop, cache: &cache, isRoot: true)
      let parentCount = Int(git_commit_parentcount(commit))
      var originalParents: [String] = []
      originalParents.reserveCapacity(parentCount)
      for index in 0..<parentCount {
        guard let parentPtr = git_commit_parent_id(commit, UInt32(index)) else {
          throw LibGit2RepositoryError.operationFailed("A commit parent is missing.")
        }
        originalParents.append(LibGit2Call.oidHex(parentPtr.pointee))
      }
      walked.insert(hex)
      if seed != nil, originalParents.contains(where: { map[$0] == nil && !walked.contains($0) }) { return nil }
      let resolvedParents = originalParents.map { map[$0] ?? $0 }
      if LibGit2Call.oidEquals(rewrittenTree.oid, oldTree) && resolvedParents == originalParents { continue }
      if parentCount == 1, let parent = resolvedParents.first, LibGit2Call.oidEquals(rewrittenTree.oid, try treeOid(repo: repo, commit: parent)) {
        map[hex] = parent
        rewritten += 1
        continue
      }
      let newHex = try writeCommit(repo: repo, commit: commit, tree: rewrittenTree.oid, parents: resolvedParents)
      map[hex] = newHex
      rewritten += 1
    }
    return Planned(newHead: map[head] ?? head, rewrittenCommits: rewritten, walkedCommits: order.count, map: map)
  }

  private static func writeCommit(repo: OpaquePointer, commit: OpaquePointer, tree treeOid: git_oid, parents parentHexes: [String]) throws -> String {
    guard let author = git_commit_author(commit), let committer = git_commit_committer(commit) else {
      throw LibGit2RepositoryError.operationFailed("A commit has no signature.")
    }
    let message = git_commit_message(commit).map { String(cString: $0) } ?? ""
    var treeId = treeOid
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_tree_lookup(&treePtr, repo, &treeId), "Unable to read a rewritten tree.")
    let tree = try unwrap(treePtr)
    defer { git_tree_free(tree) }
    var parentCommits: [OpaquePointer] = []
    defer { parentCommits.forEach { git_commit_free($0) } }
    for hex in parentHexes {
      var parentOid = try LibGit2Call.parseOid(hex)
      var parentPtr: OpaquePointer?
      try LibGit2Call.check(git_commit_lookup(&parentPtr, repo, &parentOid), "Unable to read a rewritten parent.")
      parentCommits.append(try unwrap(parentPtr))
    }
    var newId = git_oid()
    if parentCommits.isEmpty {
      try LibGit2Call.check(git_commit_create(&newId, repo, nil, author, committer, nil, message, tree, 0, nil), "Unable to rewrite a commit.")
    } else {
      let buffer = UnsafeMutablePointer<OpaquePointer?>.allocate(capacity: parentCommits.count)
      defer { buffer.deallocate() }
      for (index, parent) in parentCommits.enumerated() { buffer[index] = parent }
      try LibGit2Call.check(
        git_commit_create(&newId, repo, nil, author, committer, nil, message, tree, parentCommits.count, buffer),
        "Unable to rewrite a commit."
      )
    }
    return LibGit2Call.oidHex(newId)
  }

  private static func rewriteTree(
    repo: OpaquePointer,
    oid: git_oid,
    prefix: String,
    drop: [String],
    cache: inout [String: TreeResult],
    isRoot: Bool
  ) throws -> TreeResult {
    let key = prefix + "\n" + LibGit2Call.oidHex(oid)
    if let cached = cache[key] { return cached }
    var lookup = oid
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_tree_lookup(&treePtr, repo, &lookup), "Unable to read a tree while erasing history.")
    let tree = try unwrap(treePtr)
    defer { git_tree_free(tree) }
    var builderPtr: OpaquePointer?
    try LibGit2Call.check(git_treebuilder_new(&builderPtr, repo, tree), "Unable to rewrite a tree.")
    let builder = try unwrap(builderPtr)
    defer { git_treebuilder_free(builder) }

    struct Descent { var name: String; var oid: git_oid; var prefix: String }
    var removals: [String] = []
    var descents: [Descent] = []
    var seen = Set<String>()
    let prefixBase = prefix.isEmpty ? "" : prefix + "/"
    for path in drop {
      let relative: String
      if prefix.isEmpty {
        relative = path
      } else if path.hasPrefix(prefixBase) {
        relative = String(path.dropFirst(prefixBase.count))
      } else {
        continue
      }
      if relative.isEmpty { continue }
      let parts = relative.split(separator: "/", maxSplits: 1).map(String.init)
      let head = parts[0]
      if parts.count == 1 {
        removals.append(head)
        continue
      }
      if seen.contains(head) { continue }
      seen.insert(head)
      guard let entry = git_treebuilder_get(builder, head),
            git_tree_entry_filemode(entry) == GIT_FILEMODE_TREE,
            let idPtr = git_tree_entry_id(entry) else { continue }
      descents.append(Descent(name: head, oid: idPtr.pointee, prefix: prefix.isEmpty ? head : prefix + "/" + head))
    }

    var changed = false
    for descent in descents {
      let child = try rewriteTree(repo: repo, oid: descent.oid, prefix: descent.prefix, drop: drop, cache: &cache, isRoot: false)
      if child.empty {
        try LibGit2Call.check(git_treebuilder_remove(builder, descent.name), "Unable to drop an empty directory from history.")
        changed = true
      } else if !LibGit2Call.oidEquals(child.oid, descent.oid) {
        var childOid = child.oid
        try LibGit2Call.check(git_treebuilder_insert(nil, builder, descent.name, &childOid, GIT_FILEMODE_TREE), "Unable to replace a directory in history.")
        changed = true
      }
    }
    // libgit2 reports a name the tree lacks as a plain error, not GIT_ENOTFOUND, so a commit
    // whose `note/` folder held other notes but not this one failed the whole erase.
    for name in removals where git_treebuilder_get(builder, name) != nil {
      try LibGit2Call.check(git_treebuilder_remove(builder, name), "Unable to remove \(name) from history.")
      changed = true
    }
    if !changed {
      let sameTree = TreeResult(oid: oid, empty: false)
      cache[key] = sameTree
      return sameTree
    }
    if !isRoot, git_treebuilder_entrycount(builder) == 0 {
      let empty = TreeResult(oid: oid, empty: true)
      cache[key] = empty
      return empty
    }
    var written = git_oid()
    try LibGit2Call.check(git_treebuilder_write(&written, builder), "Unable to write a rewritten tree.")
    let result = TreeResult(oid: written, empty: false)
    cache[key] = result
    return result
  }

  private static func commitOrder(repo: OpaquePointer, head: String, hiding: [String] = []) throws -> [git_oid] {
    var walkPtr: OpaquePointer?
    try LibGit2Call.check(git_revwalk_new(&walkPtr, repo), "Unable to walk history.")
    let walk = try unwrap(walkPtr)
    defer { git_revwalk_free(walk) }
    let sort = GIT_SORT_TOPOLOGICAL.rawValue | GIT_SORT_TIME.rawValue | GIT_SORT_REVERSE.rawValue
    git_revwalk_sorting(walk, UInt32(sort))
    var headOid = try LibGit2Call.parseOid(head)
    try LibGit2Call.check(git_revwalk_push(walk, &headOid), "Unable to start the history walk.")
    for hidden in hiding {
      var hiddenOid = try LibGit2Call.parseOid(hidden)
      try LibGit2Call.check(git_revwalk_hide(walk, &hiddenOid), "Unable to leave out history from the walk.")
    }
    var order: [git_oid] = []
    while true {
      var next = git_oid()
      let code = git_revwalk_next(&next, walk)
      if code == GIT_ITEROVER.rawValue { break }
      try LibGit2Call.check(code, "Unable to read the next commit.")
      order.append(next)
    }
    return order
  }

  private static func scrub(repoPath: URL, head: String, note: String, asset: String, workingTree: Bool) throws {
    let repo = try open(repoPath)
    defer { git_repository_free(repo) }
    let noteLeft = try entryExists(repo: repo, commit: head, path: note)
    let assetLeft = try entryExists(repo: repo, commit: head, path: asset)
    if noteLeft || assetLeft {
      throw LibGit2RepositoryError.operationFailed("History erase left \(note) reachable from \(head).")
    }
    for path in [note, asset] where workingTree {
      let url = repoPath.appendingPathComponent(path)
      do {
        try FileManager.default.removeItem(at: url)
      } catch CocoaError.fileNoSuchFile {
      }
    }
  }

  private static func entryExists(repo: OpaquePointer, commit hex: String, path: String) throws -> Bool {
    var oid = try LibGit2Call.parseOid(hex)
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to read \(hex).")
    let commit = try unwrap(commitPtr)
    defer { git_commit_free(commit) }
    var treePtr: OpaquePointer?
    try LibGit2Call.check(git_commit_tree(&treePtr, commit), "Unable to read a tree.")
    let tree = try unwrap(treePtr)
    defer { git_tree_free(tree) }
    var entry: OpaquePointer?
    let code = git_tree_entry_bypath(&entry, tree, path)
    if code == GIT_ENOTFOUND.rawValue { return false }
    try LibGit2Call.check(code, "Unable to look up \(path).")
    git_tree_entry_free(entry)
    return true
  }

  private static func writePack(_ data: Data, repoPath: URL, name: String) throws -> URL {
    let directory = repoPath
      .appendingPathComponent(RestoreContract.leftoversFolder, isDirectory: true)
      .appendingPathComponent("history-erase", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try VaultFileProtection.apply(.ownerOnly, to: directory)
    let file = directory.appendingPathComponent("\(name).pack")
    try VaultFileAccess.replace(data, at: file, options: .atomic)
    try VaultFileProtection.apply(.ownerOnly, to: file)
    return file
  }

  private static func treeOid(repo: OpaquePointer, commit hex: String) throws -> git_oid {
    var oid = try LibGit2Call.parseOid(hex)
    var commitPtr: OpaquePointer?
    try LibGit2Call.check(git_commit_lookup(&commitPtr, repo, &oid), "Unable to read \(hex).")
    let commit = try unwrap(commitPtr)
    defer { git_commit_free(commit) }
    guard let tree = git_commit_tree_id(commit) else {
      throw LibGit2RepositoryError.operationFailed("A commit has no tree.")
    }
    return tree.pointee
  }

  private static func open(_ repoPath: URL) throws -> OpaquePointer {
    var repo: OpaquePointer?
    try LibGit2Call.check(LibGit2Runtime.openRepository(&repo, at: repoPath), "Unable to open git repository.")
    return try unwrap(repo)
  }

  private static func unwrap(_ pointer: OpaquePointer?) throws -> OpaquePointer {
    guard let pointer else { throw LibGit2RepositoryError.operationFailed("libgit2 returned no object.") }
    return pointer
  }
}
