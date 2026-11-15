import Foundation
import PoutineSyncCore

/// The remote's `main` applied through the passive import (`deviceId` is `origin`).
public struct RemoteRelayPeerOutcome: Sendable {
  public var deviceId: String
  public var result: SyncResult
  public var changedPaths: [SyncChangedPath]?

  public init(deviceId: String, result: SyncResult, changedPaths: [SyncChangedPath]?) {
    self.deviceId = deviceId
    self.result = result
    self.changedPaths = changedPaths
  }
}

/// Why a Remote Sync round refused before it pushed.
public enum RemoteRelaySyncError: Error, LocalizedError, Equatable {
  /// A shared vault's `main` holds `chat/`: pushing it would give the chats to everyone with access.
  case sharedVaultHoldsChats

  public var errorDescription: String? {
    switch self {
    case .sharedVaultHoldsChats:
      "This shared vault's history holds chats, so Poutine didn't push it. Use a new vault for sharing."
    }
  }
}

/// Terminal summary of a Remote Sync round (fetch `main`, merge, push `main`).
public struct RemoteRelaySyncSummary: Sendable {
  public var status: SyncStatus
  public var message: String
  public var pushedHead: String?
  public var peerOutcomes: [RemoteRelayPeerOutcome]
  /// The server lets this token read the repository but not push to it.
  public var readOnly: Bool

  public init(status: SyncStatus, message: String, pushedHead: String? = nil, peerOutcomes: [RemoteRelayPeerOutcome] = [], readOnly: Bool = false) {
    self.status = status
    self.message = message
    self.pushedHead = pushedHead
    self.peerOutcomes = peerOutcomes
    self.readOnly = readOnly
  }
}

/// Terminal summary of erasing one note from the remote's history (PV6).
public struct RemoteHistoryEraseSummary: Sendable {
  public var status: SyncStatus
  public var message: String
  public var rewrittenCommits: Int?

  public init(status: SyncStatus, message: String, rewrittenCommits: Int? = nil) {
    self.status = status
    self.message = message
    self.rewrittenCommits = rewrittenCommits
  }
}

/// Streamed progress from a relay sync round, mapped by the platform adapter
/// onto its existing sync event surface (the Mac helper reuses the LAN panel's
/// progress/sync_complete events).
public enum RemoteRelaySyncEvent: Sendable {
  case status(SyncStatus, message: String)
  /// The remote's `main` was applied through the passive-import path, semantically identical
  /// to a passive LAN sync completion (`deviceId` is `origin`).
  case peerSynced(deviceId: String, result: SyncResult, changedPaths: [SyncChangedPath]?)
}

/// Orchestrates Remote Sync for one vault (docs/shared-vaults-design.md "How a remote round
/// works"): commit local edits, fetch the remote's `main`, apply it through the EXISTING
/// passive-import machinery (`SyncCoordinator.applyPassiveBundle`, the same commit → import →
/// merge → finalize → index path a passive LAN sync uses, with the same tree validation,
/// mass-deletion guard, deterministic conflict resolution and resolution-record propagation),
/// then push `main` back without force; a push the remote refuses because someone pushed in
/// between fetches, merges and pushes again. The server's access is the trust: no members file,
/// no device signatures. A token the server lets read but not push gets a read-only vault.
public actor RemoteRelaySyncService {
  /// Push attempts per round before it gives up (the next round tries again).
  static let maxPushAttempts = 5

  private let repoPath: URL
  private let repoId: String
  private let deviceId: String
  private let driver: BundledLibGit2RepositoryDriver
  private let repository: LibGit2VaultRepository
  private let transport: RemoteGitRelayTransport
  private let writeLock: RepoWriteLocking
  private let draftState: DraftStateProvider
  private let loadSyncState: @Sendable () -> PersistentSyncState
  private let onEvent: @Sendable (RemoteRelaySyncEvent) -> Void
  private let privacyCheck: RemoteRepositoryPrivacyCheck
  private let retryPause: @Sendable (Int) async -> Void

  public init(
    repoPath: URL,
    repoId: String,
    deviceId: String,
    deviceName: String = "",
    writeLock: RepoWriteLocking,
    draftState: DraftStateProvider = RemoteRelayNoopDraftState(),
    conflictResolver: PoutineGitConflictResolving = StructuredPoutineGitConflictResolver(),
    loadSyncState: (@Sendable () -> PersistentSyncState)? = nil,
    privacyCheck: RemoteRepositoryPrivacyCheck = RemoteRepositoryPrivacyCheck(),
    retryPause: (@Sendable (Int) async -> Void)? = nil,
    onEvent: @escaping @Sendable (RemoteRelaySyncEvent) -> Void = { _ in }
  ) {
    self.privacyCheck = privacyCheck
    self.repoPath = repoPath
    self.repoId = repoId
    self.deviceId = deviceId
    let driver = BundledLibGit2RepositoryDriver()
    self.driver = driver
    self.repository = LibGit2VaultRepository(
      repoPath: repoPath,
      repoId: repoId,
      deviceId: deviceId,
      deviceName: deviceName,
      driver: driver,
      conflictResolver: conflictResolver
    )
    self.transport = RemoteGitRelayTransport()
    self.writeLock = writeLock
    self.draftState = draftState
    self.loadSyncState = loadSyncState ?? { PoutineSyncStatePersistence.load(repoPath: repoPath, repoId: repoId, deviceId: deviceId) }
    // A short random pause between push attempts, so devices that pushed at once don't collide again.
    self.retryPause = retryPause ?? { attempt in
      try? await Task.sleep(nanoseconds: UInt64.random(in: 200_000_000 ... 600_000_000) * UInt64(attempt)) // best-effort: a cancelled wait ends the pause
    }
    self.onEvent = onEvent
  }

  /// Connect-time check for the settings "Connect" flow: classifies the remote
  /// against this vault's stamped id (fetching its `main` into a scratch repository).
  public func verifyRemote(remoteUrl: String, credentials: RemoteGitCredentials?) async throws -> RemoteVaultStatus {
    let vaultId = try stampedVaultId()
    try await privacyCheck.ensurePrivate(remoteUrl: remoteUrl, credentials: credentials)
    return try await transport.verifyRemote(repoPath: repoPath, remoteUrl: remoteUrl, localVaultId: vaultId, credentials: credentials)
  }

  /// Identity of a requested round, used to coalesce queued requests.
  private struct RoundRequest: Equatable {
    var remoteUrl: String
    var credentials: RemoteGitCredentials?
    var pushOnly: Bool

    /// A queued full round also satisfies a push-only request for the same
    /// remote; a push-only round never satisfies a full one.
    func covers(_ other: RoundRequest) -> Bool {
      remoteUrl == other.remoteUrl && credentials == other.credentials && (!pushOnly || other.pushOnly)
    }
  }

  /// Serialization state. Rounds run strictly one at a time (chained on
  /// `tail`); a request arriving while a compatible round is already QUEUED
  /// (not yet started) joins it instead of queueing another.
  private var tail: Task<Void, Never>?
  private var queued: (id: UUID, request: RoundRequest, task: Task<RemoteRelaySyncSummary, Never>)?

  /// One Remote Sync round. `pushOnly` (the debounced after-commit push) tries the push first
  /// and only fetches and merges when the remote moved. Never throws: errors come back as an
  /// `.error` summary, mirroring `SyncCoordinator`'s result-style error surface.
  ///
  /// Rounds are SERIALIZED: the periodic loop, focus rounds, manual syncs and debounced pushes
  /// may call this concurrently, and the actor is re-entrant at every `await`.
  public func sync(remoteUrl: String, credentials: RemoteGitCredentials?, pushOnly: Bool = false) async -> RemoteRelaySyncSummary {
    let request = RoundRequest(remoteUrl: remoteUrl, credentials: credentials, pushOnly: pushOnly)
    if let queued, queued.request.covers(request) {
      return await queued.task.value
    }
    let previous = tail
    let id = UUID()
    let task = Task { [previous] () -> RemoteRelaySyncSummary in
      _ = await previous?.value
      self.roundStarted(id)
      return await self.runRound(remoteUrl: remoteUrl, credentials: credentials, pushOnly: pushOnly)
    }
    tail = Task { _ = await task.value }
    queued = (id, request, task)
    return await task.value
  }

  /// "Erase a note from remote history" (PV6, decision 6): merge the remote first, rewrite the
  /// note out of `main` and force-push it with an erase tag, which other devices follow (they
  /// rewrite their own copy the same way, `adoptErasures`). Only when the remote's `main` is not
  /// protected: a protected one is refused before anything is rewritten, and a force push the
  /// server refuses moves `main` back. Queued on `tail` so it cannot overlap a round.
  public func eraseRemoteNoteHistory(remoteUrl: String, credentials: RemoteGitCredentials?, objectPath: String, previewOnly: Bool) async -> RemoteHistoryEraseSummary {
    let previous = tail
    let task = Task { [previous] () -> RemoteHistoryEraseSummary in
      _ = await previous?.value
      return await self.runErase(remoteUrl: remoteUrl, credentials: credentials, objectPath: objectPath, previewOnly: previewOnly)
    }
    tail = Task { _ = await task.value }
    return await task.value
  }

  private func runErase(remoteUrl: String, credentials: RemoteGitCredentials?, objectPath: String, previewOnly: Bool) async -> RemoteHistoryEraseSummary {
    let driver = self.driver
    let repoPath = self.repoPath
    if previewOnly {
      do {
        let outcome = try await writeLock.withLock {
          try await HistoryPathRewrite.rewrite(driver: driver, repoPath: repoPath, branch: GitRefPolicy.mainBranch, objectPath: objectPath, previewOnly: true)
        }
        let message = outcome.rewrittenCommits == 0
          ? "\(outcome.notePath) is not in the vault's history. Nothing was changed."
          : "\(outcome.rewrittenCommits) commits would change. Nothing was pushed."
        return RemoteHistoryEraseSummary(status: .complete, message: message, rewrittenCommits: outcome.rewrittenCommits)
      } catch {
        return eraseFailure(error)
      }
    }

    do {
      _ = try HistoryPathRewrite.requireNotePath(objectPath)
      let access = try await privacyCheck.ensurePrivate(remoteUrl: remoteUrl, credentials: credentials)
      if access.push == .denied {
        return RemoteHistoryEraseSummary(status: .error, message: "You have read-only access to this vault's remote, so its history was not rewritten.")
      }
      if await privacyCheck.mainIsProtected(access: access, credentials: credentials) == true {
        return RemoteHistoryEraseSummary(status: .error, message: Self.protectedMainMessage)
      }
      // Bring the remote's changes in first, so the rewrite covers every commit the remote has.
      let round = await runRound(remoteUrl: remoteUrl, credentials: credentials, pushOnly: false)
      guard round.status == .complete else {
        return RemoteHistoryEraseSummary(status: .error, message: "Erase stopped before rewriting history: \(round.message)")
      }

      let repository = self.repository
      let draftState = self.draftState
      let deviceId = self.deviceId
      let transport = self.transport
      let summary = try await writeLock.withLock { () -> RemoteHistoryEraseSummary in
        try await draftState.ensureNoUnsavedDraftsOrCommitThem()
        try await repository.commitLocalChanges(deviceId: deviceId)
        let outcome = try await HistoryPathRewrite.rewrite(
          driver: driver, repoPath: repoPath, branch: GitRefPolicy.mainBranch, objectPath: objectPath, previewOnly: false
        )
        guard outcome.changed else {
          return RemoteHistoryEraseSummary(status: .complete, message: "\(outcome.notePath) is not in the vault's history. Nothing was pushed.", rewrittenCommits: 0)
        }
        let staging = Self.stagingURL("erase")
        defer { try? FileManager.default.removeItem(at: staging) } // best-effort: a temp file the next sweep removes
        let erasure = RemoteHistoryErasure(notePath: outcome.notePath, oldHead: outcome.oldHead, newHead: outcome.newHead)
        let erasures = Array(try HistoryPathRewrite.recorded(erasure, repoPath: repoPath).suffix(HistoryPathRewrite.erasuresKept))
        do {
          _ = try await transport.pushMain(stagingRepoPath: staging, vaultRepoPath: repoPath, remoteUrl: remoteUrl, credentials: credentials, force: true, erasures: erasures)
          try await driver.setRef(repoPath: repoPath, name: Self.trackingRef, to: outcome.newHead)
        } catch {
          var movedBack = true
          do {
            try await driver.moveBranchHead(repoPath: repoPath, branch: GitRefPolicy.mainBranch, to: outcome.oldHead, message: "Roll back history erase")
          } catch {
            movedBack = false
          }
          let restore = movedBack ? "the vault's history was moved back" : "the vault's history could not be moved back"
          let detail: String
          if case RemoteGitRelayError.pushRejected = error {
            detail = Self.protectedMainMessage
          } else {
            detail = (error as? LocalizedError)?.errorDescription ?? String(describing: error)
          }
          return RemoteHistoryEraseSummary(
            status: .error,
            message: "The push failed, so \(restore). The pre-rewrite pack was kept. \(detail)",
            rewrittenCommits: outcome.rewrittenCommits
          )
        }
        // The remote has the erased head now. LAN peers take the erase from this device's bundles
        // (ERASE-LAN), and the imports their conflicts hold pending are erased now (ERASE-LAN-2).
        try HistoryPathRewrite.record(erasure, repoPath: repoPath)
        try await LanHistoryErasures.eraseHeldImports(erasure, driver: driver, repoPath: repoPath)
        let message = "Erased \(outcome.notePath) from the vault's history (\(outcome.rewrittenCommits) commits) and pushed \(String(outcome.newHead.prefix(12))). The pre-rewrite pack was kept in restore leftovers. Other devices erase it from their copy when they next sync."
        return RemoteHistoryEraseSummary(status: .complete, message: message, rewrittenCommits: outcome.rewrittenCommits)
      }
      if summary.status == .error { onEvent(.status(.error, message: summary.message)) }
      return summary
    } catch {
      return eraseFailure(error)
    }
  }

  static let protectedMainMessage = "The remote's main branch is protected, so its history can't be rewritten. Turn off the branch protection (or allow force pushes) on the server to erase a note."

  private func eraseFailure(_ error: Error) -> RemoteHistoryEraseSummary {
    let message = (error as? LocalizedError)?.errorDescription ?? String(describing: error)
    onEvent(.status(.error, message: message))
    return RemoteHistoryEraseSummary(status: .error, message: message)
  }

  private func roundStarted(_ id: UUID) {
    if queued?.id == id { queued = nil }
  }

  private static let trackingRef = GitRefPolicy.remoteTrackingBranch(deviceId: RemoteSyncRefPolicy.remotePeerId, branch: GitRefPolicy.mainBranch)

  private static func stagingURL(_ purpose: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("poutine-remote-\(purpose)-\(UUID().uuidString)", isDirectory: true)
  }

  private func runRound(remoteUrl: String, credentials: RemoteGitCredentials?, pushOnly: Bool) async -> RemoteRelaySyncSummary {
    do {
      let vaultId = try stampedVaultId()

      // Commit pending local edits first (drafts flushed via the same renderer
      // round-trip a passive LAN sync uses), so the push carries current state.
      onEvent(.status(.committing, message: "Committing local changes before Remote Sync."))
      let repository = self.repository
      let draftState = self.draftState
      let deviceId = self.deviceId
      try await writeLock.withLock {
        try await draftState.ensureNoUnsavedDraftsOrCommitThem()
        try await repository.commitLocalChanges(deviceId: deviceId)
      }

      // PV6 before anything leaves the device; the same answer says whether this token may push.
      let access = try await privacyCheck.ensurePrivate(remoteUrl: remoteUrl, credentials: credentials)
      let readOnly = access.push == .denied
      // Only a round that can push needs the chat check; a read-only one never pushes.
      if !readOnly { try await refuseToPushChatsFromSharedVault() }

      var outcomes: [RemoteRelayPeerOutcome] = []
      var pushedHead: String?
      var upToDate = false
      var tryPushFirst = pushOnly && !readOnly
      for attempt in 1 ... Self.maxPushAttempts {
        let staging = Self.stagingURL("sync")
        defer { try? FileManager.default.removeItem(at: staging) } // best-effort: a temp file the next sweep removes
        let localHeads = try await repository.readLocalRefs()
        let localMain = localHeads.heads[GitRefPolicy.mainBranch]
        let trackedRemote = localHeads.heads[Self.trackingRef]

        if tryPushFirst, let localMain, localMain != trackedRemote {
          tryPushFirst = false
          try await refuseToPushChatsFromSharedVault()
          // The debounced push: the remote is where this device last saw it, so a push lands
          // unless someone else pushed; then it falls through to a full round.
          if let pushed = try await pushIfAhead(staging: staging, remoteUrl: remoteUrl, credentials: credentials) {
            pushedHead = pushed
            break
          }
          continue
        }

        onEvent(.status(.receiving, message: "Fetching main from the remote."))
        let haves = Array(localHeads.heads.values)
        let fetched = try await transport.fetchMain(
          stagingRepoPath: staging, vaultRepoPath: repoPath, haves: haves,
          remoteUrl: remoteUrl, localVaultId: vaultId, credentials: credentials
        )
        if let fetched {
          try await adoptErasures(fetched, staging: staging)
          if let outcome = await applyFetchedMain(fetched, staging: staging) {
            outcomes.append(outcome)
            if outcome.result.status != .complete {
              // A conflict leaves main where it was until it is resolved; pushing now would only
              // be refused as behind. The resolution's commit goes out with the next round.
              return roundSummary(status: outcome.result.status == .conflict ? .conflict : .error, pushedHead: pushedHead,
                                  outcomes: outcomes, readOnly: readOnly, upToDate: false, failure: outcome.result.message)
            }
          }
        }
        if readOnly {
          if pushOnly {
            return RemoteRelaySyncSummary(status: .complete, message: "You have read-only access to this vault's remote; nothing was pushed.", readOnly: true)
          }
          break
        }
        let mainNow = try await repository.readLocalRefs().heads[GitRefPolicy.mainBranch]
        if let mainNow, mainNow == fetched?.headCommit {
          upToDate = outcomes.isEmpty
          break
        }
        guard mainNow != nil else { break }
        // The merge above may have brought chats into main: check again before they go out.
        try await refuseToPushChatsFromSharedVault()
        onEvent(.status(.sending, message: "Pushing main to the remote."))
        switch try await transport.pushMain(stagingRepoPath: staging, vaultRepoPath: repoPath, remoteUrl: remoteUrl, credentials: credentials) {
        case let .pushed(head):
          try await setTrackingRef(head)
          pushedHead = head
        case .behind:
          if attempt == Self.maxPushAttempts {
            return roundSummary(status: .error, pushedHead: nil, outcomes: outcomes, readOnly: false, upToDate: false,
                                failure: "Others kept pushing to the remote while this device merged, so its changes were not pushed after \(Self.maxPushAttempts) tries. The next sync tries again.")
          }
          onEvent(.status(.receiving, message: "The remote moved while merging; fetching again."))
          await retryPause(attempt)
          continue
        }
        break
      }
      return roundSummary(status: .complete, pushedHead: pushedHead, outcomes: outcomes, readOnly: readOnly, upToDate: upToDate, failure: nil)
    } catch {
      let message = (error as? LocalizedError)?.errorDescription ?? String(describing: error)
      onEvent(.status(.error, message: message))
      return RemoteRelaySyncSummary(status: .error, message: message)
    }
  }

  /// The push-first half of a debounced push: push `main`, nil when the remote moved since this
  /// device last fetched it (or its push was refused as behind).
  /// A vault marked shared (`sharedVault: true`) never pushes a `main` that holds `chat/`.
  private func refuseToPushChatsFromSharedVault() async throws {
    guard VaultIdentity.isSharedVault(vaultRoot: repoPath), try await repository.tracksPaths(under: "chat") else { return }
    throw RemoteRelaySyncError.sharedVaultHoldsChats
  }

  private func pushIfAhead(staging: URL, remoteUrl: String, credentials: RemoteGitCredentials?) async throws -> String? {
    onEvent(.status(.sending, message: "Pushing main to the remote."))
    switch try await transport.pushMain(stagingRepoPath: staging, vaultRepoPath: repoPath, remoteUrl: remoteUrl, credentials: credentials) {
    case let .pushed(head):
      try await setTrackingRef(head)
      return head
    case .behind:
      return nil
    }
  }

  /// Another device erased a note from the remote's history (decision 6): when this device's
  /// `main` still holds the note and doesn't have the rewritten head yet, rewrite the same note
  /// out of it the same way. The rewrite keeps every commit's author, committer and message, so
  /// the history this device shares with the remote comes out as the same commits the remote now
  /// has, and this device's own newer commits sit on top of them. The tracking ref is dropped,
  /// since the old remote head is no longer an ancestor. The remote's head a conflicted round
  /// holds pending is rewritten the same way (`HistoryPathRewrite.rewriteParked`): the erased
  /// head holds the rewritten one, where it forked from the old one, whose import is refused
  /// (PENDING-FORK). Only erasures in the remote's current history count.
  private func adoptErasures(_ fetched: RemoteFetchedMain, staging: URL) async throws {
    let driver = self.driver
    let repoPath = self.repoPath
    let repository = self.repository
    let draftState = self.draftState
    let deviceId = self.deviceId
    let parkedRef = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: RemoteSyncRefPolicy.remotePeerId, branch: GitRefPolicy.mainBranch)
    for erasure in fetched.erasures {
      // In the scratch repository: it has the fetched commits and borrows every vault object.
      let lacksErasure = { (head: String) async -> Bool in
        (await SurfacedSyncFailure.optional("git.remote_relay_sync_service.ancestor_440", { try await driver.isAncestor(repoPath: staging, ancestor: erasure.newHead, descendant: head) })) != true
      }
      guard await !lacksErasure(fetched.headCommit) else { continue }
      if let parked = try await driver.refs(repoPath: repoPath, names: [parkedRef])[parkedRef], await lacksErasure(parked) {
        try await writeLock.withLock {
          _ = try await HistoryPathRewrite.rewriteParked(driver: driver, repoPath: repoPath, ref: parkedRef, objectPath: erasure.notePath)
        }
      }
      // A main that took the erase over LAN first still tracks the remote's old head (ERASE-LAN).
      if let tracked = try await driver.refs(repoPath: repoPath, names: [Self.trackingRef])[Self.trackingRef], await lacksErasure(tracked) {
        try await writeLock.withLock { try await driver.setRef(repoPath: repoPath, name: Self.trackingRef, to: nil) }
      }
      guard let main = try await repository.readLocalRefs().heads[GitRefPolicy.mainBranch], await lacksErasure(main) else { continue }
      let preview = try await writeLock.withLock {
        try await HistoryPathRewrite.rewrite(driver: driver, repoPath: repoPath, branch: GitRefPolicy.mainBranch, objectPath: erasure.notePath, previewOnly: true)
      }
      guard preview.rewrittenCommits > 0 else { continue }
      onEvent(.status(.merging, message: "Erasing \(erasure.notePath) from this device's history, as another device erased it from the remote."))
      try await writeLock.withLock {
        try await draftState.ensureNoUnsavedDraftsOrCommitThem()
        try await repository.commitLocalChanges(deviceId: deviceId)
        let outcome = try await HistoryPathRewrite.rewrite(driver: driver, repoPath: repoPath, branch: GitRefPolicy.mainBranch, objectPath: erasure.notePath, previewOnly: false)
        if outcome.changed {
          try HistoryPathRewrite.record(RemoteHistoryErasure(notePath: outcome.notePath, oldHead: outcome.oldHead, newHead: outcome.newHead), repoPath: repoPath)
        }
      }
    }
  }

  /// Apply the fetched `main` through the passive-import path. The fetch landed the objects in
  /// the round's scratch repository (`staging`), so the "bundle" is created from it:
  /// byte-identical machinery to a LAN passive import. nil when it brings nothing new.
  private func applyFetchedMain(_ fetched: RemoteFetchedMain, staging: URL) async -> RemoteRelayPeerOutcome? {
    let branch = GitRefPolicy.mainBranch
    let peerId = RemoteSyncRefPolicy.remotePeerId
    let localRefs = await SurfacedSyncFailure.optional("git.remote_relay_sync_service.refs_475", { try await repository.readLocalRefs() })
    let knownHead = localRefs?.heads[Self.trackingRef]
    if fetched.headCommit == knownHead { return nil }
    // Ancestry is asked in the scratch repository: it holds the fetched commits, which the vault
    // doesn't have yet, and borrows every vault object.
    // A remote main behind where this device last saw it moved backwards (a force push or a
    // restore that isn't an erase): refused, and this round pushes nothing over it.
    if let knownHead, (await SurfacedSyncFailure.optional("git.remote_relay_sync_service.ancestor_482", { try await driver.isAncestor(repoPath: staging, ancestor: fetched.headCommit, descendant: knownHead) })) == true {
      return backwards(from: knownHead, to: fetched.headCommit)
    }
    // Already in this vault's main (this device pushed it, or LAN sync brought it): nothing new.
    if let main = localRefs?.heads[branch], (await SurfacedSyncFailure.optional("git.remote_relay_sync_service.ancestor_486", { try await driver.isAncestor(repoPath: staging, ancestor: fetched.headCommit, descendant: main) })) == true {
      _ = await SurfacedSyncFailure.optional("git.remote_relay_sync_service.call_487", { try await setTrackingRef(fetched.headCommit) })
      return nil
    }
    // A remote main behind what this device already took from it moved backwards (a force push
    // or a restore that isn't an erase): refused, never imported over newer history.
    // A remote main that doesn't descend from where this device last saw it was rewritten.
    let base: String?
    if let knownHead {
      guard (await SurfacedSyncFailure.optional("git.remote_relay_sync_service.ancestor_495", { try await driver.isAncestor(repoPath: staging, ancestor: knownHead, descendant: fetched.headCommit) })) == true else {
        return backwards(from: knownHead, to: fetched.headCommit)
      }
      base = knownHead
    } else {
      base = nil
    }

    let bundleURL = Self.stagingURL("bundle").appendingPathComponent("\(fetched.headCommit).bundle")
    defer { try? FileManager.default.removeItem(at: bundleURL.deletingLastPathComponent()) } // best-effort: a temp file the next sweep removes
    do {
      try await driver.createBundle(repoPath: staging, baseCommit: base, headCommit: fetched.headCommit, branch: branch, destination: bundleURL)
    } catch {
      let message = "Unable to stage the remote's main: \(SyncErrorDescription.describe(error))"
      return RemoteRelayPeerOutcome(deviceId: peerId, result: SyncResult(status: .error, message: message), changedPaths: nil)
    }
    let byteLength = (SurfacedSyncFailure.optional("git.remote_relay_sync_service.read_511", absentIfMissing: true, { try Data(contentsOf: bundleURL, options: [.mappedIfSafe]).count })) ?? 0
    let manifest = BundleManifest(
      bundleId: UUID().uuidString,
      repoId: repoId,
      fromDeviceId: peerId,
      branch: branch,
      baseCommit: base,
      headCommit: fetched.headCommit,
      byteLength: byteLength,
      chunkCount: 1,
      sha256: ""
    )
    let peerDevice = PairedDevice(id: peerId, name: "the remote")
    let repository = self.repository
    let draftState = self.draftState
    let loadSyncState = self.loadSyncState
    let onEvent = self.onEvent
    let writeLock = self.writeLock
    let outcome = await repository.applyReportingChangedPaths { @Sendable in
      await writeLock.withLock { @Sendable in
        await SyncCoordinator.applyPassiveBundle(
          repository: repository,
          draftState: draftState,
          statusSink: CallbackStatusSink { status in
            onEvent(.status(status, message: "Remote Sync: \(status.rawValue)"))
          },
          state: loadSyncState(),
          bundleURL: bundleURL,
          manifest: manifest,
          from: peerDevice
        )
      }
    }
    onEvent(.peerSynced(deviceId: peerId, result: outcome.result, changedPaths: outcome.changedPaths))
    return RemoteRelayPeerOutcome(deviceId: peerId, result: outcome.result, changedPaths: outcome.changedPaths)
  }

  /// Where this device last saw the remote's `main`, under the repo write lock (SYNC-3).
  private func setTrackingRef(_ head: String?) async throws {
    let driver = self.driver
    let repoPath = self.repoPath
    let name = Self.trackingRef
    try await writeLock.withLock { try await driver.setRef(repoPath: repoPath, name: name, to: head) }
  }

  private func backwards(from knownHead: String, to head: String) -> RemoteRelayPeerOutcome {
    let message = "The remote's main moved backwards or was rewritten (from \(shortCommit(knownHead)) to \(shortCommit(head))): someone force-pushed or restored it. Nothing was imported or pushed. Ask whoever changed it, or push this vault's main back to the remote."
    onEvent(.status(.error, message: message))
    return RemoteRelayPeerOutcome(deviceId: RemoteSyncRefPolicy.remotePeerId, result: SyncResult(status: .error, message: message), changedPaths: nil)
  }

  private func stampedVaultId() throws -> String {
    guard let vaultId = VaultIdentity.readVaultId(vaultRoot: repoPath), !vaultId.isEmpty else {
      throw RemoteGitRelayError.vaultNotStamped
    }
    return vaultId
  }

  private func roundSummary(status: SyncStatus, pushedHead: String?, outcomes: [RemoteRelayPeerOutcome], readOnly: Bool, upToDate: Bool, failure: String?) -> RemoteRelaySyncSummary {
    var parts: [String] = []
    if let failure { parts.append(failure) }
    if outcomes.contains(where: { $0.result.status == .complete }) {
      parts.append("Merged changes from the remote.")
    } else if status == .conflict {
      parts.append("Merged the remote's changes with conflicts to review.")
    }
    if let pushedHead {
      parts.append("Pushed to the remote (\(shortCommit(pushedHead))).")
    } else if readOnly {
      parts.append("You have read-only access to this vault's remote: local changes were not pushed.")
    } else if status == .complete, outcomes.isEmpty {
      parts.append(upToDate ? "Already up to date with the remote." : "Nothing to push.")
    }
    let message = parts.joined(separator: " ")
    if status == .error { onEvent(.status(.error, message: message)) }
    return RemoteRelaySyncSummary(status: status, message: message, pushedHead: pushedHead, peerOutcomes: outcomes, readOnly: readOnly)
  }

  private func shortCommit(_ commit: String) -> String {
    String(commit.prefix(12))
  }
}

/// Open shared vault (docs/shared-vaults-design.md "Joining a shared vault"): a member opens a
/// shared vault from its address and their token, with no pairing.
public enum RemoteSharedVaultClone {
  /// Clones the remote's `main` into `target`, a folder that doesn't exist yet or is empty, after
  /// the privacy check, and returns the vault's id from its `settings/settings.yaml`. A remote
  /// whose `main` holds no Poutine vault is refused and the folder removed again.
  public static func clone(
    into target: URL,
    remoteUrl: String,
    credentials: RemoteGitCredentials?,
    privacyCheck: RemoteRepositoryPrivacyCheck = RemoteRepositoryPrivacyCheck()
  ) async throws -> (vaultId: String, head: String) {
    let files = FileManager.default
    var isDirectory: ObjCBool = false
    if files.fileExists(atPath: target.path, isDirectory: &isDirectory) {
      guard isDirectory.boolValue, (try files.contentsOfDirectory(atPath: target.path)).filter({ $0 != ".DS_Store" }).isEmpty else {
        throw RemoteGitRelayError.operationFailed("\(target.lastPathComponent) already holds files. Choose an empty folder for the shared vault.")
      }
      try files.removeItem(at: target)
    }
    try await privacyCheck.ensurePrivate(remoteUrl: remoteUrl, credentials: credentials)
    let head = try await RemoteGitRelayTransport().cloneMain(into: target, remoteUrl: remoteUrl, credentials: credentials)
    guard let vaultId = VaultIdentity.readVaultId(vaultRoot: target), !vaultId.isEmpty else {
      try? files.removeItem(at: target) // best-effort: a rejected clone is removed and the thrown error is the result
      throw RemoteGitRelayError.notAPoutineRelay
    }
    return (vaultId, head)
  }
}

/// No-op draft provider for platforms/tests without an editor to flush.
public struct RemoteRelayNoopDraftState: DraftStateProvider {
  public init() {}
  public func ensureNoUnsavedDraftsOrCommitThem() async throws {}
}
