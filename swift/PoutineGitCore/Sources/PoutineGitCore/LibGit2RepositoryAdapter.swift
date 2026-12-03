import Foundation
import PoutineSyncCore
import PoutineFileProtection

public enum LibGit2RepositoryError: Error, Equatable, LocalizedError {
  case backendUnavailable
  case bundleUnsupported
  case invalidPlan
  case missingImportedHead(String)
  case operationFailed(String)
  /// A sandboxed-agent run holds files in this vault (AgentRunHold): sync
  /// waits for the run's commit instead of committing or merging now.
  case agentRunInProgress
  /// A restore's `.git.restore-checkout` marker is in the vault: the restore has not settled and
  /// the working tree may be between two commits, so nothing commits it until launch recovery
  /// settles the restore (InPlaceGitRestore.recover on iOS, the app's recovery on the Mac).
  case restoreUnsettled
  /// Files the merge would change were also changed on this device after the
  /// round's local commit (saved during the sync): nothing was merged; the next
  /// round commits them first and merges them like any other edit.
  case localChangesDuringSync([String])
  /// The branch a merge, fast-forward or rollback was about to move had moved since the
  /// move was planned (a writer outside the repo lock): nothing changed; the next round
  /// plans from the new head.
  case branchMovedDuringSync(String)
  /// `device` (the peer's paired name)'s history of this vault shares no commit with this
  /// device's and may not merge with it (SY6, `cause`): nothing was merged, and sync with it
  /// waits for the user's answer (UnrelatedHistories).
  case unrelatedHistory(device: String, cause: UnrelatedHistoryCause)
  /// A version History asked for is a binary file (`ConflictSide.reading`: a NUL in the first
  /// 8000 bytes, or not UTF-8): it is never read as text.
  case notTextFile(path: String)
  /// A tree path that starts with `/` or has a `..` segment (`requireSafeIndexPath`): it never
  /// reaches the git index, and the merge or reset it was in stops with nothing applied.
  case unsafeIndexPath(String)

  public var errorDescription: String? {
    switch self {
    case .backendUnavailable:
      "A libgit2 backend is not linked into this app build."
    case .bundleUnsupported:
      "This libgit2 backend does not support Git bundle import or export yet."
    case .invalidPlan:
      "The sync bundle plan is missing the commits needed to create a bundle."
    case .missingImportedHead(let branch):
      "No imported head was recorded for \(branch)."
    case .operationFailed(let message):
      message
    case .localChangesDuringSync(let paths):
      "\(paths.count == 1 ? "A file" : "\(paths.count) files") changed on this device while syncing (\(paths.prefix(3).joined(separator: ", "))\(paths.count > 3 ? ", …" : "")); nothing was merged, and the next sync merges them once they are saved."
    case .branchMovedDuringSync(let branch):
      "\(branch) changed on this device while syncing; nothing was merged, and the next sync merges from the new \(branch)."
    case .unrelatedHistory(let device, let cause):
      "\(cause.explanation(peer: device)) Sync with \(device) is paused until you choose which to keep."
    case .notTextFile(let path):
      "\(path) is a binary file at that version, not text."
    case .unsafeIndexPath(let path):
      "A file path in the synced history (\(path)) starts with / or has a .. segment, which a vault never holds; nothing was merged. Remove that path from the device that has it."
    case .agentRunInProgress:
      "Sync is waiting for a Poutine agent run to finish writing to this vault; it syncs as soon as the run's changes are committed."
    case .restoreUnsettled:
      "A restore of this vault did not finish. Poutine finishes it the next time it opens this vault; nothing syncs until then."
    }
  }
}

public struct GitCommitIdentity: Equatable, Sendable {
  public var name: String
  public var email: String

  public init(name: String, email: String) {
    self.name = name
    self.email = email
  }
}

// SINGLE-SOURCED: prefix/separator/field-order come from shared/commit-message-format.json via
// the generated `CommitMessageFormat`; the timestamp matches JS `Date.toISOString()` (UTC, 3-digit
// ms) so macOS/desktop (electron/workspaceGit.ts poutineGitCommitMessage) and iOS emit a
// byte-identical message — proven by the shared golden fixtures (shared/commit-message-fixtures.json).
public func poutineSaveCommitMessage(osName: String, deviceName: String = "", user: String, date: Date = Date()) -> String {
  let normalizedUser = user.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "user" : user.trimmingCharacters(in: .whitespacesAndNewlines)
  return CommitMessageFormat.message(
    os: osName,
    deviceName: deviceName.trimmingCharacters(in: .whitespacesAndNewlines),
    deviceId: normalizedUser,
    timestamp: commitMessageTimestamp(date)
  )
}

/// JS `Date.toISOString()`-compatible UTC timestamp (always 3-digit milliseconds + `Z`), so the
/// Swift and TypeScript commit messages are byte-identical.
func commitMessageTimestamp(_ date: Date) -> String {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.timeZone = TimeZone(identifier: "UTC")
  formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"
  return formatter.string(from: date)
}

func sanitizeGitIdentityDeviceId(_ raw: String) -> String {
  let allowed: Set<Character> = Set("abcdefghijklmnopqrstuvwxyz0123456789._%+-")
  let sanitized = raw.trimmingCharacters(in: .whitespaces)
    .lowercased()
    .map { allowed.contains($0) ? $0 : "_" }
    .map(String.init)
    .joined()
    .trimmingCharacters(in: CharacterSet(charactersIn: "_"))
  return sanitized.isEmpty ? "device" : sanitized
}

// CONTRACT: the `Poutine <id>` author name + `<sanitizedId>@poutine.local` email convention
// is mirrored in TypeScript (workspaceGitCommitIdentityFromSettings + sanitizeGitIdentityDeviceId
// in electron/workspaceGit.ts). Build vault commit identities through here so the email is always
// sanitized — don't construct GitCommitIdentity inline.
public func poutineGitCommitIdentity(deviceId: String, deviceName: String) -> GitCommitIdentity {
  let sanitizedId = sanitizeGitIdentityDeviceId(deviceId)
  let trimmedName = deviceName.trimmingCharacters(in: .whitespaces)
  let name = trimmedName.isEmpty ? "Poutine \(deviceId)" : "Poutine \(trimmedName)"
  return GitCommitIdentity(name: name, email: "\(sanitizedId)@poutine.local")
}

public struct GitImportResult: Equatable, Sendable {
  /// The ref that holds `headCommit` after the import: the peer's pending branch, or its tracked
  /// branch when the import brought a head this device already tracks. A pending branch that
  /// already held `headCommit` or a newer head (a stale push during a conflicted merge) keeps
  /// that head. Never a ref the import neither wrote nor found.
  public var branch: String
  public var headCommit: String
  public var bundleBranch: String
  public var baseCommit: String?

  public init(branch: String, headCommit: String, bundleBranch: String = "main", baseCommit: String? = nil) {
    self.branch = branch
    self.headCommit = headCommit
    self.bundleBranch = bundleBranch
    self.baseCommit = baseCommit
  }
}

public enum GitMergeResult: Equatable, Sendable {
  case clean
  case conflicts([ConflictRecord])
}

public protocol LibGit2RepositoryDriver: Sendable {
  func ensureRepository(at repoPath: URL, mainBranch: String, deviceBranch: String) async throws
  func hasWorkingTreeChanges(repoPath: URL) async throws -> Bool
  /// Tracked paths missing from the working tree (deleted there or staged as deleted), for
  /// the commit's `WorktreeDeletionHold`. Default throws: a commit never guesses "none".
  func worktreeDeletedPaths(repoPath: URL) async throws -> [String]
  func stageAllVaultFiles(repoPath: URL, excluding excludedPaths: [String]) async throws
  func commit(repoPath: URL, message: String, identity: GitCommitIdentity, branch: String) async throws -> String?
  func refs(repoPath: URL, names: [String]) async throws -> [String: String]
  func listRefs(repoPath: URL, prefix: String) async throws -> [String: String]
  func objectExists(repoPath: URL, commit: String) async throws -> Bool
  func isAncestor(repoPath: URL, ancestor: String, descendant: String) async throws -> Bool
  func revList(repoPath: URL, from baseCommit: String?, to headCommit: String) async throws -> [String]
  /// The commits `headCommit` reaches that no `hiding` commit reaches (one revwalk), newest first.
  func commits(repoPath: URL, reachableFrom headCommit: String, hiding: [String]) async throws -> [String]
  /// Root commits reachable from `head` (parentless commits). Default throws: a push must not
  /// claim it has no roots when the driver cannot list them.
  func rootCommits(repoPath: URL, reachableFrom head: String) async throws -> [String]
  /// A bundle of `headCommit` without what `baseCommit` and every `hiding` commit reach (the
  /// peer holds them, SY5).
  func createBundle(repoPath: URL, baseCommit: String?, headCommit: String, branch: String, hiding: [String], destination: URL) async throws
  func verifyBundle(_ bundleURL: URL, repoPath: URL) async throws
  func importBundle(_ bundleURL: URL, repoPath: URL, remoteDeviceId: String, branch: String) async throws -> GitImportResult
  /// SY6: a peer's whole history (or one range of it) under its unrelated-history ref only
  /// (BundledLibGit2RepositoryDriver). Default throws.
  func importUnrelatedHistory(_ bundleURL: URL, repoPath: URL, peer: PairedDevice, branch: String, plan: SyncBundlePlan) async throws -> GitImportResult
  func updateLocalBranch(repoPath: URL, branch: String, to commit: String) async throws
  func deleteLocalBranch(repoPath: URL, branch: String) async throws
  /// Merges `branch` into `mainBranch`. `heldDeletions`: worktree deletions the local commit
  /// held back (`WorktreeDeletionHold`, SD2): the cloud's, not a local change the merge must
  /// stop for, so a peer's change of such a file merges and brings the file back.
  /// `peer`: the device `branch` came from, its name from the trust store and its `lastSyncAt`
  /// from this vault's sync state (whether it synced this vault before, UnrelatedHistoryRule).
  func merge(repoPath: URL, branch: String, into mainBranch: String, conflictResolver: PoutineGitConflictResolving, excluding excludedPaths: [String], heldDeletions: Set<String>, peer: PairedDevice) async throws -> GitMergeResult
  func commitMergeResolution(repoPath: URL, branch: String, into mainBranch: String, identity: GitCommitIdentity, message: String, excluding excludedPaths: [String]) async throws -> String?
  /// Paths changed between two commits (base → head). Throws when they can't be told (a driver
  /// that can't diff throws too): never [] for "unknown", which reads as "nothing changed".
  func changedPaths(repoPath: URL, from baseCommit: String?, to headCommit: String) async throws -> [SyncChangedPath]
  /// True if HEAD's committed tree on `branch` still contains a path under any of
  /// `excludedPaths` — e.g. a `logs/` file committed before the path was excluded.
  /// Lets `commitLocalChanges` drop such paths via a forward commit even when the
  /// working tree is otherwise clean. Default returns false for drivers that can't
  /// inspect the tree.
  func hasTrackedExcludedPaths(repoPath: URL, branch: String, excluding excludedPaths: [String]) async throws -> Bool
  /// Raw bytes of `path` at `commit` (nil when absent). Default throws.
  func fileData(repoPath: URL, atCommit commit: String, path: String) async throws -> Data?
  func mergeBase(repoPath: URL, _ a: String, _ b: String) async throws -> String?
  /// Reset the index entries of `paths` to `branch`'s committed tree (`git reset -- paths`):
  /// a path absent there leaves the index. The working tree is untouched.
  func resetIndexPaths(repoPath: URL, branch: String, paths: [String]) async throws
  /// Move `branch` back to `commit` and check out the paths that differed.
  func resetMain(repoPath: URL, branch: String, to commit: String) async throws
  /// SY6: settles a refused unrelated history from `device` (BundledLibGit2RepositoryDriver).
  func settleUnrelatedHistory(repoPath: URL, branch: String, device: String, incomingHead: String, adopt: Bool, keptRef: String) async throws
  /// Removes the ref/HEAD/packed-refs/index lock files a writer killed mid-write left
  /// (`GitIndexLockRecovery.removeAbandonedWriterLocks`). Called under the repo writer lock;
  /// an actor driver runs it on its own executor, so it never races the driver's own writes.
  func removeAbandonedWriterLocks(repoPath: URL) async -> [String]
  /// Finishes the checkout of a branch move a killed process left half done
  /// (PendingCheckout), and a "Use the peer's" answer to a forked question it left partway
  /// (PendingForkTake). Called under the repo writer lock before anything is staged.
  func finishInterruptedCheckout(repoPath: URL) async throws
}

public extension LibGit2RepositoryDriver {
  /// A merge from a peer this vault never synced with, named by its device id (tests and tools
  /// that merge a branch directly); by default with no held deletions (a vault no cloud provider
  /// holds files of).
  func merge(repoPath: URL, branch: String, into mainBranch: String, conflictResolver: PoutineGitConflictResolving, excluding excludedPaths: [String], heldDeletions: Set<String> = []) async throws -> GitMergeResult {
    try await merge(
      repoPath: repoPath, branch: branch, into: mainBranch, conflictResolver: conflictResolver, excluding: excludedPaths, heldDeletions: heldDeletions,
      peer: PairedDevice(id: HeldDeletions.device(ofBranch: branch), name: "")
    )
  }
  func worktreeDeletedPaths(repoPath: URL) async throws -> [String] {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot list deleted files.")
  }
  func removeAbandonedWriterLocks(repoPath: URL) async -> [String] {
    GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: repoPath)
  }
  /// Only the bundled driver moves branches with a PendingCheckout record.
  func finishInterruptedCheckout(repoPath: URL) async throws {}
  func fileData(repoPath: URL, atCommit commit: String, path: String) async throws -> Data? {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot read file history.")
  }
  func mergeBase(repoPath: URL, _ a: String, _ b: String) async throws -> String? {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot compute merge bases.")
  }
  func changedPaths(repoPath: URL, from baseCommit: String?, to headCommit: String) async throws -> [SyncChangedPath] {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot diff commits.")
  }
  func hasTrackedExcludedPaths(repoPath: URL, branch: String, excluding excludedPaths: [String]) async throws -> Bool { false }
  func resetIndexPaths(repoPath: URL, branch: String, paths: [String]) async throws {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot reset index paths.")
  }
  func resetMain(repoPath: URL, branch: String, to commit: String) async throws {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot move a branch back.")
  }

  func settleUnrelatedHistory(repoPath: URL, branch: String, device: String, incomingHead: String, adopt: Bool, keptRef: String) async throws {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot settle an unrelated history.")
  }

  func importUnrelatedHistory(_ bundleURL: URL, repoPath: URL, peer: PairedDevice, branch: String, plan: SyncBundlePlan) async throws -> GitImportResult {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot import an unrelated history.")
  }

  func rootCommits(repoPath: URL, reachableFrom head: String) async throws -> [String] {
    throw LibGit2RepositoryError.operationFailed("This git driver cannot list root commits.")
  }
}

public protocol PoutineGitConflictResolving: Sendable {
  func resolveConflicts(repoPath: URL, branch: String, nativeConflicts: [ConflictRecord]) async throws -> ConflictResolverResult
}

/// What a resolver did: the conflicts it leaves for the user, and what it wrote into the
/// working tree, path to the SHA-256 hex of the bytes ("" for a file it removed), taken as it
/// wrote them. A merge that stops holds those bytes as its output. A save to one of those
/// files during the merge then differs from them, and stays a local edit: a digest taken after
/// the resolver could not tell the two writes apart.
public struct ConflictResolverResult: Sendable {
  public var unresolved: [ConflictRecord]
  public var written: [String: String]

  public init(unresolved: [ConflictRecord], written: [String: String] = [:]) {
    self.unresolved = unresolved
    self.written = written
  }
}

public struct DefaultPoutineGitConflictResolver: PoutineGitConflictResolving {
  public init() {}

  public func resolveConflicts(repoPath: URL, branch: String, nativeConflicts: [ConflictRecord]) async throws -> ConflictResolverResult {
    ConflictResolverResult(unresolved: nativeConflicts)
  }
}

extension LibGit2RepositoryDriver {
  /// A bundle of `headCommit` without what `baseCommit` reaches.
  public func createBundle(repoPath: URL, baseCommit: String?, headCommit: String, branch: String, destination: URL) async throws {
    try await createBundle(repoPath: repoPath, baseCommit: baseCommit, headCommit: headCommit, branch: branch, hiding: [], destination: destination)
  }
}

public struct UnavailableLibGit2RepositoryDriver: LibGit2RepositoryDriver {
  public init() {}

  public func ensureRepository(at repoPath: URL, mainBranch: String, deviceBranch: String) async throws {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func hasWorkingTreeChanges(repoPath: URL) async throws -> Bool {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func stageAllVaultFiles(repoPath: URL, excluding excludedPaths: [String]) async throws {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func commit(repoPath: URL, message: String, identity: GitCommitIdentity, branch: String) async throws -> String? {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func refs(repoPath: URL, names: [String]) async throws -> [String: String] {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func listRefs(repoPath: URL, prefix: String) async throws -> [String: String] {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func objectExists(repoPath: URL, commit: String) async throws -> Bool {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func isAncestor(repoPath: URL, ancestor: String, descendant: String) async throws -> Bool {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func revList(repoPath: URL, from baseCommit: String?, to headCommit: String) async throws -> [String] {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func commits(repoPath: URL, reachableFrom headCommit: String, hiding: [String]) async throws -> [String] {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func createBundle(repoPath: URL, baseCommit: String?, headCommit: String, branch: String, hiding: [String], destination: URL) async throws {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func verifyBundle(_ bundleURL: URL, repoPath: URL) async throws {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func importBundle(_ bundleURL: URL, repoPath: URL, remoteDeviceId: String, branch: String) async throws -> GitImportResult {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func updateLocalBranch(repoPath: URL, branch: String, to commit: String) async throws {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func deleteLocalBranch(repoPath: URL, branch: String) async throws {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func merge(repoPath: URL, branch: String, into mainBranch: String, conflictResolver: PoutineGitConflictResolving, excluding excludedPaths: [String], heldDeletions: Set<String>, peer: PairedDevice) async throws -> GitMergeResult {
    throw LibGit2RepositoryError.backendUnavailable
  }

  public func commitMergeResolution(repoPath: URL, branch: String, into mainBranch: String, identity: GitCommitIdentity, message: String, excluding excludedPaths: [String]) async throws -> String? {
    throw LibGit2RepositoryError.backendUnavailable
  }
}

public actor LibGit2VaultRepository: GitVaultRepository, SyncBundleProvider {
  public let repoPath: URL
  public let repoId: String
  public let deviceId: String
  public let deviceName: String
  public let mainBranch: String
  public let excludedPaths: [String]
  private let driver: LibGit2RepositoryDriver
  private let conflictResolver: PoutineGitConflictResolving
  /// Which worktree deletions a local commit leaves out (SD2): an evicted cloud file always,
  /// every deletion of a cloud vault on the Mac LAN helper.
  private let deletionHold: WorktreeDeletionHold

  /// The platform written into "save:" commits: the Mac LAN helper also uses this repository.
  #if os(iOS)
  public static let localOSName = "ios"
  #elseif os(Windows)
  public static let localOSName = "windows"
  #elseif os(Linux)
  public static let localOSName = "linux"
  #else
  public static let localOSName = "macos"
  #endif

  public init(
    repoPath: URL,
    repoId: String,
    deviceId: String,
    deviceName: String = "",
    driver: LibGit2RepositoryDriver,
    conflictResolver: PoutineGitConflictResolving = DefaultPoutineGitConflictResolver(),
    mainBranch: String = "main",
    excludedPaths: [String] = PoutineGitExclusions.defaultExcludedPaths,
    deletionHold: WorktreeDeletionHold = .evictedFiles
  ) {
    self.repoPath = repoPath
    self.repoId = repoId
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.driver = driver
    self.conflictResolver = conflictResolver
    self.mainBranch = mainBranch
    self.excludedPaths = excludedPaths
    self.deletionHold = deletionHold
  }

  /// Every sync step that commits or merges the working tree checks this under
  /// the sync lock (see AgentRunHold).
  private func refuseWhileAgentRunHoldsVault() throws {
    if AgentRunHold.isActive(repoPath: repoPath) { throw LibGit2RepositoryError.agentRunInProgress }
  }

  /// True while a branch move's PendingCheckout record is on disk (a sync was killed between
  /// moving main and checking out its tree) or a forked-history answer's PendingForkTake is (the
  /// Mac helper finishes either as its transport starts). File checks, no lock needed.
  public nonisolated var hasInterruptedCheckout: Bool {
    PendingCheckout.isRecorded(repoPath: repoPath) || PendingForkTake.isRecorded(repoPath: repoPath)
  }

  /// Finishes the checkout a killed sync left (PendingCheckout) and the forked-history answer a
  /// kill stopped (PendingForkTake); nothing when none is pending.
  /// `commitLocalChanges` runs it first; a host also runs it as it starts (the Mac helper's
  /// transport start), so a desktop snapshot waiting on the record waits only until then.
  /// Callers hold the repo writer lock.
  public func finishInterruptedCheckout() async throws {
    try await driver.finishInterruptedCheckout(repoPath: repoPath)
  }

  /// Whether the main branch's tree holds a file or folder at `prefix` (a shared vault must not hold `chat`).
  public func tracksPaths(under prefix: String) async throws -> Bool {
    try await driver.hasTrackedExcludedPaths(repoPath: repoPath, branch: mainBranch, excluding: [prefix])
  }

  public func commitLocalChanges(deviceId: String) async throws {
    try refuseWhileAgentRunHoldsVault()
    if InPlaceGitRestore.hasUnsettledRestore(vaultRoot: repoPath) { throw LibGit2RepositoryError.restoreUnsettled }
    let branch = mainBranch
    // Every sync (active and passive) and every save commit starts here, under the repo
    // writer lock (MacRepoWriteLock on the Mac, InProcessRepoWriteLock on iOS): clear the ref
    // locks (refs/heads/main.lock, a sync's refs/poutine/ or refs/remotes/ lock), HEAD.lock,
    // packed-refs.lock or index.lock a writer killed mid-write left — or every later commit
    // and fast-forward would fail "failed to lock file" forever (F2 fault injection). The
    // sweep takes the same per-path lock as every open repository (`RepoGitLock`), including
    // a second driver actor on this vault, and leaves a lock younger than 2 s alone, so it
    // never deletes one a live writer holds (SYNC-3, SYNC-4).
    _ = await driver.removeAbandonedWriterLocks(repoPath: repoPath)
    try await driver.ensureRepository(at: repoPath, mainBranch: mainBranch, deviceBranch: branch)
    // A sync killed after it moved main but before it wrote the new tree left the index and
    // working tree on the old commit: staged now, the peer's files would commit as this
    // device's deletions. Finish that checkout first (PendingCheckout).
    try await finishInterruptedCheckout()
    // Y1: this build's vault format goes into the vault before it commits for sync, so a
    // build that is behind refuses these commits (a no-op until a format bump).
    try VaultFormatGate.stamp(repoPath: repoPath)
    // Y4: resolution records of objects that are gone (or no longer objects) go with the
    // same commit, so sync-resolutions.json does not grow forever or keep deleted content.
    try ConflictResolutionStore.pruneInWorkingTree(repoPath: repoPath)
    // Commit when the working tree is dirty, OR when HEAD still tracks a
    // non-syncable path (e.g. a `logs/` file committed before it was excluded).
    // The latter would otherwise persist in every exported bundle and be
    // rejected by the receiving peer as non-syncable; staging with
    // `excludedPaths` drops it and `commit` records an ancestry-safe forward
    // commit. The tree scan only runs on an otherwise-clean tree.
    if try await !driver.hasWorkingTreeChanges(repoPath: repoPath),
       try await !driver.hasTrackedExcludedPaths(repoPath: repoPath, branch: branch, excluding: excludedPaths) {
      // A clean tree has no deletions: a kept file that came back is forgotten now, so it is
      // asked about again if it goes missing before the next dirty-tree commit (S16).
      _ = deletionHold.held(repoPath: repoPath, deleted: [])
      return
    }
    // SD2: a deletion the cloud provider made (an evicted file, or on the LAN helper any
    // missing file of a cloud vault) is left out, so it never syncs as the user's deletion.
    let deletionsHeld = deletionHold.held(repoPath: repoPath, deleted: try await driver.worktreeDeletedPaths(repoPath: repoPath))
    try await driver.stageAllVaultFiles(repoPath: repoPath, excluding: excludedPaths)
    let held = try await pathsHeldByPendingMerges().union(deletionsHeld)
    if !held.isEmpty {
      try await driver.resetIndexPaths(repoPath: repoPath, branch: branch, paths: held.sorted())
    }
    _ = try await driver.commit(
      repoPath: repoPath,
      message: poutineSaveCommitMessage(osName: Self.localOSName, deviceName: self.deviceName, user: deviceId),
      identity: poutineGitCommitIdentity(deviceId: deviceId, deviceName: self.deviceName),
      branch: branch
    )
  }

  /// Working-tree paths that belong to a merge still waiting on conflict resolution, so
  /// a local save must not commit them. A sync that stops on an unresolved conflict
  /// leaves the peer's imported branch pending (refs/poutine/pending-remotes/…) and its
  /// changes in the working tree for the resolution commit (`commitMergeResolution`,
  /// which records the peer as a merge parent). Committing those files here instead —
  /// as a plain single-parent save by THIS device — re-authored the peer's work and
  /// dropped the merge lineage, so the peer's next edit of its own file conflicted and
  /// the stale copy won (multi-device soak, PendingConflictSweepTests). Held: files the
  /// pending merge left (`PendingMergeFiles`) that nobody has edited since, on paths an
  /// unmerged pending branch changed. Anything the user edited is still committed.
  private func pathsHeldByPendingMerges() async throws -> Set<String> {
    let left = try PendingMergeFiles.untouched(repoPath: repoPath)
    guard !left.isEmpty else { return [] }
    let pending = try await driver.listRefs(repoPath: repoPath, prefix: GitRefPolicy.pendingRemotesRefPrefix)
    guard !pending.isEmpty, let mainHead = try await driver.refs(repoPath: repoPath, names: [mainBranch])[mainBranch] else { return [] }
    var held = Set<String>()
    for head in Set(pending.values) where head != mainHead {
      if try await driver.isAncestor(repoPath: repoPath, ancestor: head, descendant: mainHead) { continue }
      let base = try await driver.mergeBase(repoPath: repoPath, mainHead, head)
      for change in try await driver.changedPaths(repoPath: repoPath, from: base, to: head) where left.contains(change.path) {
        held.insert(change.path)
      }
    }
    return held
  }

  public func readLocalRefs() async throws -> SyncHeadSummary {
    var refs = try await driver.refs(repoPath: repoPath, names: [mainBranch])
    let remoteRefs = try await driver.listRefs(repoPath: repoPath, prefix: "refs/remotes/")
    for (name, value) in remoteRefs {
      refs[name] = value
    }
    return SyncHeadSummary(repoId: repoId, deviceId: deviceId, heads: refs)
  }

  public func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    let localRefs = try await readLocalRefs()
    guard let headCommit = localRefs.heads[branch] else {
      return SyncBundlePlan(branch: branch, baseCommit: nil, headCommit: "", commits: [])
    }
    let baseCommit = try await bestKnownBaseCommit(
      headCommit: headCommit,
      remoteHeads: remoteHeads,
      preferredRemoteRef: GitRefPolicy.remoteTrackingBranch(deviceId: deviceId, branch: branch)
    )
    let commits = try await driver.revList(repoPath: repoPath, from: baseCommit, to: headCommit)
    return SyncBundlePlan(branch: branch, baseCommit: baseCommit, headCommit: headCommit, commits: commits)
  }

  public func historyRoots(reachableFrom head: String) async throws -> [String] {
    try await driver.rootCommits(repoPath: repoPath, reachableFrom: head)
  }

  public func commits(localNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    guard let remoteHead = remoteHeads.heads[branch] else {
      return SyncBundlePlan(branch: branch, baseCommit: nil, headCommit: "", commits: [])
    }
    let localRefs = try await readLocalRefs()
    let remoteTrackingRef = GitRefPolicy.remoteTrackingBranch(deviceId: remoteHeads.deviceId, branch: branch)
    // A tracked head this device rewrote with its own erase is one the peer lacks: ask from the
    // head it replaced, which the peer holds (ERASE-LAN-2).
    let baseCommit = try localRefs.heads[remoteTrackingRef].map { try LanHistoryErasures.peerHead($0, peerId: remoteHeads.deviceId, repoPath: repoPath) }
    if baseCommit == remoteHead {
      return SyncBundlePlan(branch: branch, baseCommit: baseCommit, headCommit: remoteHead, commits: [])
    }
    return SyncBundlePlan(branch: branch, baseCommit: baseCommit, headCommit: remoteHead, commits: [remoteHead])
  }

  public func createBundle(plan: SyncBundlePlan) async throws -> URL {
    try await createBundle(plan: plan, hiding: [])
  }

  public func createBundle(plan: SyncBundlePlan, hiding: [String]) async throws -> URL {
    guard plan.hasCommits else { throw LibGit2RepositoryError.invalidPlan }
    // Outgoing bundles live in their own folder (.poutine/sync/outgoing-bundles), one file
    // per bundle. The caller owns the file and deletes it once sent (SyncCoordinator after a
    // push, LanTcpSyncTransport after serving a pull); residue a crash left is swept here.
    let bundleURL = try OutgoingBundles.stagingURL(repoPath: repoPath, headCommit: plan.headCommit)
    try await driver.createBundle(repoPath: repoPath, baseCommit: plan.baseCommit, headCommit: plan.headCommit, branch: plan.branch, hiding: hiding, destination: bundleURL)
    return bundleURL
  }

  public func importBundle(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle {
    try await driver.verifyBundle(bundleURL, repoPath: repoPath)
    let branch = mainBranch
    let result: GitImportResult
    // A paired device's head that forks from the one a conflict with it holds is asked about
    // (FORK-CHOICE); the remote relay's is only refused.
    let asking = device.id == RemoteSyncRefPolicy.remotePeerId ? nil : device
    if let bundled = driver as? BundledLibGit2RepositoryDriver {
      var importHead: String?
      let claimed = try await bundled.bundleErasures(bundleURL)
      if try !claimed.isEmpty || !HistoryPathRewrite.erasures(repoPath: repoPath).isEmpty {
        // An erase on either side (ERASE-LAN): its objects first, then the erase verified and taken.
        let incoming = try await bundled.importBundleObjects(bundleURL, repoPath: repoPath, branch: branch)
        let head = try await LanHistoryErasures.importHead(driver: bundled, repoPath: repoPath, peerId: device.id, incoming: incoming, claimed: claimed)
        importHead = head == incoming ? nil : head
      }
      result = try await bundled.importBundle(bundleURL, repoPath: repoPath, remoteDeviceId: device.id, branch: branch, importHead: importHead, peer: asking)
    } else {
      result = try await driver.importBundle(bundleURL, repoPath: repoPath, remoteDeviceId: device.id, branch: branch)
    }
    // The plan's head, or one range of a split up to a commit before it (SY5); the import
    // itself refuses to move the device's branch backward or sideways.
    guard expectedPlan.isAnswered(byBranch: result.bundleBranch, baseCommit: result.baseCommit, headCommit: result.headCommit) else {
      throw SyncProtocolError.invalidEnvelope
    }
    return SyncImportedBundle(branch: result.branch, headCommit: result.headCommit)
  }

  public func importUnrelatedHistory(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle {
    try await driver.verifyBundle(bundleURL, repoPath: repoPath)
    let result = try await driver.importUnrelatedHistory(bundleURL, repoPath: repoPath, peer: device, branch: mainBranch, plan: expectedPlan)
    return SyncImportedBundle(branch: result.branch, headCommit: result.headCommit)
  }

  public func changedPaths(from baseCommit: String?, to headCommit: String) async throws -> [SyncChangedPath] {
    try await driver.changedPaths(repoPath: repoPath, from: baseCommit, to: headCommit)
  }

  public func mergeImportedDeviceBranch(_ branch: String, from peer: PairedDevice) async throws -> [ConflictRecord] {
    try refuseWhileAgentRunHoldsVault()
    let refs = try await driver.refs(repoPath: repoPath, names: [branch])
    guard refs[branch] != nil else { throw LibGit2RepositoryError.missingImportedHead(branch) }
    // SD2: what the local commit holds back of the worktree's deletions is the cloud's, not a
    // local change: a peer's change of such a file merges instead of stopping every sync with
    // localChangesDuringSync until the desktop app asks (or the evicted file downloads).
    let heldDeletions = deletionHold.held(repoPath: repoPath, deleted: try await driver.worktreeDeletedPaths(repoPath: repoPath))
    let merged: GitMergeResult
    do {
      merged = try await driver.merge(
        repoPath: repoPath, branch: branch, into: mainBranch, conflictResolver: conflictResolver, excluding: excludedPaths, heldDeletions: heldDeletions, peer: peer
      )
    } catch let refusal as VaultFormatUpdateRequired {
      throw refusal.naming(deviceName)
    }
    switch merged {
    case .clean:
      return []
    case .conflicts(let conflicts):
      return conflicts
    }
  }

  @discardableResult
  public func commitResolvedMerge(from remoteDeviceId: String, deviceId: String) async throws -> Bool {
    try refuseWhileAgentRunHoldsVault()
    let branch = try await importedBranchForResolution(remoteDeviceId: remoteDeviceId)
    let commit = try await driver.commitMergeResolution(
      repoPath: repoPath,
      branch: branch,
      into: mainBranch,
      identity: poutineGitCommitIdentity(deviceId: deviceId, deviceName: self.deviceName),
      message: "Resolve sync conflicts from \(remoteDeviceId)",
      excluding: excludedPaths
    )
    try await finalizeImportedDeviceBranch(branch, from: PairedDevice(id: remoteDeviceId, name: remoteDeviceId, publicKey: Data()))
    // Resolving keeps the parked head a forked head was asked about (FORK-CHOICE): an open
    // question is answered so.
    if let fork = try UnrelatedHistories.forked(id: remoteDeviceId, repoPath: repoPath), !fork.declined {
      try await settleUnrelatedHistory(fork, decision: .keepLocal)
      try UnrelatedHistories.settle(id: remoteDeviceId, decision: .keepLocal, repoPath: repoPath)
    }
    return commit != nil
  }

  public func resetMain(to commit: String) async throws {
    try await driver.resetMain(repoPath: repoPath, branch: mainBranch, to: commit)
  }

  public func settleUnrelatedHistory(_ question: UnrelatedHistoryQuestion, decision: UnrelatedHistoryDecision) async throws {
    if question.cause == .forked {
      guard let bundled = driver as? BundledLibGit2RepositoryDriver else { throw LibGit2RepositoryError.backendUnavailable }
      return try await bundled.settleForkedHistory(
        repoPath: repoPath, branch: mainBranch, device: question.id, parkedHead: question.localHead, incomingHead: question.incomingHead,
        takeIncoming: decision == .keepIncoming, keptRef: UnrelatedHistories.keptRef(device: question.id)
      )
    }
    try await driver.settleUnrelatedHistory(
      repoPath: repoPath, branch: mainBranch, device: question.id,
      incomingHead: question.incomingHead, adopt: decision == .keepIncoming, keptRef: UnrelatedHistories.keptRef(device: question.id)
    )
  }

  public func pendingMergeHead(from remoteDeviceId: String) async throws -> String? {
    let pendingBranch = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: remoteDeviceId, branch: mainBranch)
    let refs = try await driver.refs(repoPath: repoPath, names: [pendingBranch, mainBranch])
    guard let head = refs[pendingBranch] else { return nil }
    if let main = refs[mainBranch], try await driver.isAncestor(repoPath: repoPath, ancestor: head, descendant: main) { return nil }
    return head
  }

  public func pendingMergeWorkingTreePaths() async throws -> [SyncChangedPath] {
    try PendingMergeFiles.recorded(repoPath: repoPath).sorted().map { path in
      let exists = FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(path).path)
      return SyncChangedPath(path: path, status: exists ? "M" : "D")
    }
  }

  public func holdForPendingMerge(paths: [String]) async throws {
    try PendingMergeFiles.record(Set(paths), repoPath: repoPath)
  }

  public nonisolated var conflictFieldWriter: (any ConflictFieldWriting)? { MergeEngine.shared }

  public func finalizeImportedDeviceBranch(_ branch: String, from device: PairedDevice) async throws {
    let remoteBranch = GitRefPolicy.remoteTrackingBranch(deviceId: device.id, branch: mainBranch)
    let refs = try await driver.refs(repoPath: repoPath, names: [branch])
    guard let head = refs[branch] else { throw LibGit2RepositoryError.missingImportedHead(branch) }
    if branch != remoteBranch {
      try await driver.updateLocalBranch(repoPath: repoPath, branch: remoteBranch, to: head)
      try await driver.deleteLocalBranch(repoPath: repoPath, branch: branch)
    }
  }

  private func importedBranchForResolution(remoteDeviceId: String) async throws -> String {
    let pendingBranch = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: remoteDeviceId, branch: mainBranch)
    let remoteBranch = GitRefPolicy.remoteTrackingBranch(deviceId: remoteDeviceId, branch: mainBranch)
    let refs = try await driver.refs(repoPath: repoPath, names: [pendingBranch, remoteBranch])
    if refs[pendingBranch] != nil { return pendingBranch }
    if refs[remoteBranch] != nil { return remoteBranch }
    throw LibGit2RepositoryError.missingImportedHead(remoteBranch)
  }

  public func persistSyncState(_ state: PersistentSyncState) async throws {
    let url = PoutineSyncStatePersistence.fileURL(repoPath: repoPath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    encoder.dateEncodingStrategy = .iso8601
    try VaultFileAccess.replace(encoder.encode(state), at: url)
  }

  public func objectExists(commit: String) async throws -> Bool {
    try await driver.objectExists(repoPath: repoPath, commit: commit)
  }

  public func isAncestor(_ ancestor: String, of descendant: String) async throws -> Bool {
    try await driver.isAncestor(repoPath: repoPath, ancestor: ancestor, descendant: descendant)
  }

  public func commits(reachableFrom head: String, hiding: [String]) async throws -> [String] {
    try await driver.commits(repoPath: repoPath, reachableFrom: head, hiding: hiding)
  }

  public func fileData(atCommit commit: String, path: String) async throws -> Data? {
    try await driver.fileData(repoPath: repoPath, atCommit: commit, path: path)
  }

  public func mergeBase(_ a: String, _ b: String) async throws -> String? {
    try await driver.mergeBase(repoPath: repoPath, a, b)
  }

  private func bestKnownBaseCommit(headCommit: String, remoteHeads: SyncHeadSummary, preferredRemoteRef: String) async throws -> String? {
    // Preferred first, then the other heads in commit-id order. A Set (or dictionary
    // order) picked a different ancestor whenever two were the same distance apart, so
    // two devices bundled different commits for the same peer (SYNC-1).
    let candidates = orderedBaseCandidates(heads: remoteHeads.heads, preferredRemoteRef: preferredRemoteRef)
    if candidates.contains(headCommit) { return headCommit }
    var distances: [String: Int] = [:]
    for candidate in candidates {
      guard try await driver.objectExists(repoPath: repoPath, commit: candidate) else { continue }
      guard try await driver.isAncestor(repoPath: repoPath, ancestor: candidate, descendant: headCommit) else { continue }
      distances[candidate] = try await driver.revList(repoPath: repoPath, from: candidate, to: headCommit).count
    }
    // A peer that has not taken an erase this device took holds only history from before it
    // (ERASE-LAN): such a head is the base when no head of the peer is history this one holds.
    if distances.isEmpty, let bundled = driver as? BundledLibGit2RepositoryDriver {
      for candidate in candidates where try await LanHistoryErasures.isSyncBase(driver: bundled, repoPath: repoPath, base: candidate, head: headCommit) {
        distances[candidate] = try await driver.revList(repoPath: repoPath, from: candidate, to: headCommit).count
      }
    }
    return selectClosestBase(candidates) { distances[$0] }
  }

  public func isSyncBase(_ base: String, of head: String) async throws -> Bool {
    guard let bundled = driver as? BundledLibGit2RepositoryDriver else { return try await isAncestor(base, of: head) }
    return try await LanHistoryErasures.isSyncBase(driver: bundled, repoPath: repoPath, base: base, head: head)
  }
}

/// The remote heads a bundle base is chosen from: the preferred remote first (it wins a
/// distance tie), then every other head in commit-id order. Empty ids are not commits.
func orderedBaseCandidates(heads: [String: String], preferredRemoteRef: String) -> [String] {
  var seen = Set<String>()
  var ordered: [String] = []
  func add(_ commit: String) {
    guard !commit.isEmpty, seen.insert(commit).inserted else { return }
    ordered.append(commit)
  }
  if let preferred = heads[preferredRemoteRef] { add(preferred) }
  for commit in heads.values.sorted() { add(commit) }
  return ordered
}

/// The earliest candidate with the smallest distance. Nil distances are skipped, so a
/// candidate that is not an ancestor of HEAD loses to one that is, and a tie keeps the
/// earlier candidate (the preferred remote, when it was listed first).
func selectClosestBase(_ candidates: [String], distance: (String) -> Int?) -> String? {
  var best: (commit: String, distance: Int)?
  for candidate in candidates {
    guard let steps = distance(candidate) else { continue }
    if best.map({ steps < $0.distance }) ?? true {
      best = (candidate, steps)
    }
  }
  return best?.commit
}
