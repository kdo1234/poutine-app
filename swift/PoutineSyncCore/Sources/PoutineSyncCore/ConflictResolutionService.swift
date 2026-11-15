import Foundation
import PoutineLogging

/// Shared orchestration for resolving sync conflicts, used identically by iOS
/// (PoutineSyncPlugin) and the macOS sync helper (MacLanSyncService). Everything it
/// needs already lives in PoutineSyncCore/PoutineGitCore — the conflict inbox, the
/// synced resolution store, the audit log, atomic file rollback, and the
/// `GitVaultRepository` commit — so neither platform reimplements the logic.
///
/// The derived index is not its concern: each platform's device index learns the resolved
/// object from the resolution events (READ-6, STORE-11).

public enum ConflictResolutionError: LocalizedError {
  case conflictNotFound
  case mixedObjectGroup
  public var errorDescription: String? {
    switch self {
    case .conflictNotFound: return "Conflict not found."
    case .mixedObjectGroup: return "A resolve group must hold conflicts of one object."
    }
  }
}

enum AtomicResolveError: LocalizedError {
  case rollbackIncomplete(underlying: Error)
  var errorDescription: String? {
    switch self {
    case .rollbackIncomplete(let underlying):
      return "Conflict resolution failed and could not be fully rolled back (\(underlying.localizedDescription)). Re-run Sync; the object may need to re-resolve."
    }
  }
}

/// One field's local/remote proposal, read from the stored conflict copy. `field == ""`
/// denotes a whole-object conflict (so the dialog can still show local vs remote).
public struct ConflictFieldChange: Codable, Equatable, Sendable {
  public let field: String
  public let localValue: String?
  public let remoteValue: String?
  public let localUpdatedAt: String?
  public let remoteUpdatedAt: String?
  /// Y3: the side with no value ("local" / "remote"): it deleted the object in a
  /// whole-object modify/delete conflict (`field == ""`) or removed the field; nil when
  /// both sides have a value. A nil value is a deletion, never the same as "" (empty).
  /// A whole-object conflict reads it from its sides (`deleted: true`), so a binary side,
  /// which has no text, is never taken for a deletion (SY1).
  public let deleted: String?
  /// SY1: a whole-object conflict's sides (blob OID, size, binary, deleted), so the dialog
  /// shows a binary side without decoding it. Nil for a field conflict.
  public let localSide: ConflictSide?
  public let remoteSide: ConflictSide?
  /// `text-too-large`: the field conflicts because a text value is over the merge size cap (L2013); nil otherwise.
  public let reason: String?

  public init(field: String, localValue: String?, remoteValue: String?, localUpdatedAt: String?, remoteUpdatedAt: String?, localSide: ConflictSide? = nil, remoteSide: ConflictSide? = nil, reason: String? = nil) {
    self.field = field
    self.localValue = localValue
    self.remoteValue = remoteValue
    self.localUpdatedAt = localUpdatedAt
    self.remoteUpdatedAt = remoteUpdatedAt
    self.localSide = localSide
    self.remoteSide = remoteSide
    self.reason = reason
    let localGone = localSide.map(\.deleted) ?? (localValue == nil)
    let remoteGone = remoteSide.map(\.deleted) ?? (remoteValue == nil)
    guard localGone != remoteGone else {
      deleted = nil
      return
    }
    deleted = localGone ? "local" : "remote"
  }
}

/// A `ConflictInboxEntry` flattened with its field-level proposals — the exact wire
/// shape the renderer's `SyncConflictEntry` expects, so iOS and the helper produce
/// byte-identical JSON (both encode `detectedAt` with `UtcTimestamp.encodingStrategy`).
public struct EnrichedConflictEntry: Codable, Equatable, Sendable {
  public let id: String
  public let objectPath: String
  public let objectType: String
  public let device: String
  public let autoMergedFields: [String]
  public let pendingFields: [String]
  public let conflictCopyPath: String?
  public let manualMergePath: String?
  public let lifecycle: ConflictLifecycle
  public let detectedAt: Date
  public let beforeRestore: Bool?
  public let fieldChanges: [ConflictFieldChange]?
  public let entryKind: ConflictInboxEntryKind?
  /// True when neither side can be kept until a re-sync records the conflict again
  /// (`ConflictInboxManager.needsResync`); absent otherwise.
  public let needsResync: Bool?

  public init(entry: ConflictInboxEntry, fieldChanges: [ConflictFieldChange]?, needsResync: Bool = false) {
    id = entry.id
    objectPath = entry.objectPath
    objectType = entry.objectType
    device = entry.device
    autoMergedFields = entry.autoMergedFields
    pendingFields = entry.pendingFields
    conflictCopyPath = entry.conflictCopyPath
    manualMergePath = entry.manualMergePath
    lifecycle = entry.lifecycle
    detectedAt = entry.detectedAt
    beforeRestore = entry.beforeRestore
    self.fieldChanges = fieldChanges
    entryKind = entry.entryKind
    self.needsResync = needsResync ? true : nil
  }
}

/// The UI-facing notification a resolution produced. The caller turns each into its
/// platform event (`notifyListeners` on iOS, a helper stdio event on macOS).
public struct ConflictResolutionEvent: Equatable, Sendable {
  public enum Kind: String, Sendable { case resolved, updated }
  public let kind: Kind
  public let id: String
  public let decision: String
  public let objectPath: String?

  public init(kind: Kind, id: String, decision: String, objectPath: String?) {
    self.kind = kind
    self.id = id
    self.decision = decision
    self.objectPath = objectPath
  }
}

public struct ConflictResolveOutcome: Sendable {
  /// A commit records the resolved object: the pending merge's commit (its last conflict was
  /// resolved), or a save commit (a conflict that names no pending merge). False when the
  /// resolution waits in the working tree for the other conflicts of its merge, or nothing
  /// changed.
  public let committed: Bool
  /// The resolution waits for the other open conflicts of the same pending merge: that merge
  /// is committed with the last of them (the peer is never sent a merge that pins its edits to
  /// this device's values while they are undecided).
  public let waitsForMerge: Bool
  public let objectPath: String?
  public let events: [ConflictResolutionEvent]

  public init(committed: Bool, waitsForMerge: Bool = false, objectPath: String?, events: [ConflictResolutionEvent]) {
    self.committed = committed
    self.waitsForMerge = waitsForMerge
    self.objectPath = objectPath
    self.events = events
  }
}

public actor ConflictResolutionService {
  public struct Resolution: Sendable {
    public let id: String
    public let decision: ConflictResolutionDecision
    public let value: String?
    public init(id: String, decision: ConflictResolutionDecision, value: String? = nil) {
      self.id = id
      self.decision = decision
      self.value = value
    }
  }

  private let repoPath: URL
  private let repository: any GitVaultRepository

  public init(repoPath: URL, repository: any GitVaultRepository) {
    self.repoPath = repoPath
    self.repository = repository
  }

  private func makeInbox() -> ConflictInboxManager {
    ConflictInboxManager(repoPath: repoPath, fieldWriter: repository.conflictFieldWriter)
  }

  /// List inbox entries enriched with each conflict's stored field proposal.
  public func listConflicts() async throws -> [EnrichedConflictEntry] {
    let inbox = makeInbox()
    let entries = try await inbox.list()
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
    var enriched: [EnrichedConflictEntry] = []
    for entry in entries {
      var change: ConflictFieldChange?
      // A copy of an object's file (SD2) is the object's file against the copy, with sides.
      let objectCopy = ConflictRecord.objectCopy(of: entry, repoPath: repoPath)
      if let record = objectCopy ?? entry.conflictCopyPath
        .flatMap({ path in
          SurfacedSyncFailure.optional("sync.conflict_resolution_service.copy_unreadable", absentIfMissing: true, {
            try Data(contentsOf: repoPath.appendingPathComponent(path))
          })
        })
        .flatMap({ data in
          SurfacedSyncFailure.optional("sync.conflict_resolution_service.copy_undecodable", {
            try decoder.decode(ConflictRecord.self, from: data)
          })
        }) {
        // field nil → whole-object conflict; surface as an empty-named field.
        change = ConflictFieldChange(
          field: record.field ?? "",
          localValue: record.localValue,
          remoteValue: record.remoteValue,
          localUpdatedAt: record.localUpdatedAt,
          remoteUpdatedAt: record.remoteUpdatedAt,
          localSide: record.localSide,
          remoteSide: record.remoteSide,
          reason: record.reason
        )
      }
      enriched.append(EnrichedConflictEntry(entry: entry, fieldChanges: change.map { [$0] }, needsResync: await inbox.needsResync(entry)))
    }
    return enriched
  }

  /// The deletions this vault holds back from peers (Y2), oldest first.
  public func listHeldDeletions() throws -> [HeldDeletion] {
    try HeldDeletions.list(repoPath: repoPath)
  }

  /// Settles one hold: `.apply` removes the held files still as they were held and
  /// commits the deletions (they reach every peer with the next sync); `.keep` drops the
  /// hold. Returns the removed paths.
  @discardableResult
  public func resolveHeldDeletion(id: String, decision: HeldDeletionDecision, deviceId: String) async throws -> [String] {
    let removed = try HeldDeletions.resolve(id: id, decision: decision, repoPath: repoPath)
    if !removed.isEmpty { try await repository.commitLocalChanges(deviceId: deviceId) }
    return removed
  }

  /// The questions about a peer's history that shares no commit with this device's (SY6): the
  /// open ones, and the declined ones the user may ask again (`askable`).
  public func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion] {
    var listed: [UnrelatedHistoryQuestion] = []
    for question in try UnrelatedHistories.list(repoPath: repoPath) where try await askable(question) { listed.append(question) }
    return listed
  }

  /// A kept forked question (FORK-CHOICE) may be asked again only while the conflict still holds
  /// the parked head it kept: once that conflict is resolved, the parked commits are main's and
  /// there is no choice left (the record stays only so the peer's forked head is taken as no
  /// change until it holds them). Every other question is.
  private func askable(_ question: UnrelatedHistoryQuestion) async throws -> Bool {
    guard question.cause == .forked, question.declined else { return true }
    return try await repository.pendingMergeHead(from: question.id) == question.localHead
  }

  /// Answers one (SY6). `.keepIncoming` commits this device's unsaved changes first, so the
  /// replaced head kept under `refs/poutine/kept-history/` holds them, then moves main to the
  /// peer's head; `.keepLocal` leaves main and keeps the question as declined. Either drops what
  /// held the peer's history for the question. `.askAgain` forgets a declined one, so the next
  /// sync with the peer asks again (a kept forked one while its conflict holds the parked head,
  /// `askable`). A `.forked` question (FORK-CHOICE) moves no branch: main
  /// stays, so nothing is committed first; `.keepIncoming` drops the parked head from the
  /// conflict, and the repository settles the question and that peer's conflicts as the last
  /// steps of that answer, which a kill leaves for the next launch to finish (PendingForkTake).
  public func resolveUnrelatedHistory(id: String, decision: UnrelatedHistoryDecision, deviceId: String) async throws {
    let question = try UnrelatedHistories.question(id: id, awaiting: decision, repoPath: repoPath)
    guard try await askable(question) else { throw UnrelatedHistoriesError.unknownQuestion(id) }
    let forked = question.cause == .forked
    if decision != .askAgain {
      if decision == .keepIncoming, !forked { try await repository.commitLocalChanges(deviceId: deviceId) }
      try await repository.settleUnrelatedHistory(question, decision: decision)
    }
    if forked, decision == .keepIncoming { return }
    try UnrelatedHistories.settle(id: id, decision: decision, repoPath: repoPath)
  }

  /// Single resolve. Committing decisions (keepLocal/keepRemote/applyManualMerge) route
  /// through the atomic apply + commit; non-committing (merge) just updates inbox state.
  @discardableResult
  public func resolve(
    id: String,
    decision: ConflictResolutionDecision,
    deviceId: String
  ) async throws -> ConflictResolveOutcome {
    let inbox = makeInbox()
    let objectPath = try await existingEntry(id, in: inbox).objectPath
    let commits = decision == .keepRemote || decision == .keepLocal || decision == .applyManualMerge
    if commits {
      let result = try await applyResolutionsAtomically(
        objectPath: objectPath, resolutions: [(id, decision, nil)], deviceId: deviceId)
      ConflictResolutionAudit.log(
        repoPath: repoPath, objectPath: objectPath, field: Self.field(fromConflictId: id),
        decision: decision.rawValue, deviceId: deviceId, beforeHash: result.beforeHash, afterHash: result.afterHash)
      return ConflictResolveOutcome(committed: result.committed, waitsForMerge: result.waitsForMerge, objectPath: objectPath, events: [
        ConflictResolutionEvent(kind: .resolved, id: id, decision: decision.rawValue, objectPath: objectPath),
      ])
    }
    // Non-committing decision (no working-tree change to commit) — just update inbox state.
    try await inbox.resolve(id: id, decision: decision)
    return ConflictResolveOutcome(committed: false, objectPath: objectPath, events: [
      ConflictResolutionEvent(kind: .updated, id: id, decision: decision.rawValue, objectPath: objectPath),
    ])
  }

  /// Resolve all of one object's per-field conflicts at once and commit ONCE (the single
  /// per-object resolve dialog's Local/Remote switches). Avoids N merge commits.
  @discardableResult
  public func resolveGroup(
    _ resolutions: [Resolution],
    deviceId: String
  ) async throws -> ConflictResolveOutcome {
    guard !resolutions.isEmpty else {
      return ConflictResolveOutcome(committed: false, objectPath: nil, events: [])
    }
    let inbox = makeInbox()
    let objectPath = try await existingEntry(resolutions[0].id, in: inbox).objectPath
    for resolution in resolutions.dropFirst() {
      // One commit per object: a decision for another object would be applied to this one.
      guard try await existingEntry(resolution.id, in: inbox).objectPath == objectPath else {
        throw ConflictResolutionError.mixedObjectGroup
      }
    }
    let tuples = resolutions.map { (id: $0.id, decision: $0.decision, value: $0.value) }
    let result = try await applyResolutionsAtomically(
      objectPath: objectPath, resolutions: tuples, deviceId: deviceId)
    var events: [ConflictResolutionEvent] = []
    for resolution in resolutions {
      ConflictResolutionAudit.log(
        repoPath: repoPath, objectPath: objectPath, field: Self.field(fromConflictId: resolution.id),
        decision: resolution.decision.rawValue, deviceId: deviceId,
        beforeHash: result.beforeHash, afterHash: result.afterHash)
      events.append(ConflictResolutionEvent(
        kind: .resolved, id: resolution.id, decision: resolution.decision.rawValue, objectPath: objectPath))
    }
    return ConflictResolveOutcome(committed: result.committed, waitsForMerge: result.waitsForMerge, objectPath: objectPath, events: events)
  }

  @discardableResult
  public func promote(
    id: String,
    deviceId: String
  ) async throws -> ConflictResolveOutcome {
    let inbox = makeInbox()
    let objectPath = try await existingEntry(id, in: inbox).objectPath
    try await inbox.promote(id: id)
    // The promoted entry stays open, so a sync conflict's merge keeps waiting for it.
    let persisted = try await persistResolvedObjectChanges(ids: [id], objectPath: objectPath, remaining: try await inbox.list(), deviceId: deviceId)
    return ConflictResolveOutcome(committed: persisted.committed, waitsForMerge: persisted.waitsForMerge, objectPath: objectPath, events: [
      ConflictResolutionEvent(kind: .updated, id: id, decision: "promote", objectPath: objectPath),
    ])
  }

  /// Drop a conflict and its copy without writing the object. It never commits a pending
  /// merge: that would record the peer's undecided edit as merged at this device's value.
  @discardableResult
  public func discard(id: String) async throws -> ConflictResolveOutcome {
    let inbox = makeInbox()
    let objectPath = try await existingEntry(id, in: inbox).objectPath
    try await inbox.discard(id: id)
    return ConflictResolveOutcome(committed: false, objectPath: objectPath, events: [
      ConflictResolutionEvent(kind: .resolved, id: id, decision: "discard", objectPath: objectPath),
    ])
  }

  // MARK: - Internals

  private func existingEntry(_ id: String, in inbox: ConflictInboxManager) async throws -> ConflictInboxEntry {
    guard let entry = try await inbox.list().first(where: { $0.id == id }) else {
      throw ConflictResolutionError.conflictNotFound
    }
    return entry
  }

  /// A file's bytes for a rollback snapshot: nil when it doesn't exist. A file that exists but
  /// can't be read stops the resolution before anything is written, so a rollback can never
  /// delete it (STORE-4).
  private static func snapshotData(_ url: URL) throws -> Data? {
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    do {
      return try Data(contentsOf: url)
    } catch {
      throw ConflictInboxError.unreadableObject(url.lastPathComponent)
    }
  }

  /// Sidecar of files a merge left uncommitted (PoutineGitCore PendingMergeFiles).
  private static let pendingMergeFilesRelativePath = SyncSidecarPaths.pendingMergeFiles

  /// Apply a set of one object's per-field resolutions atomically: snapshot the
  /// working-tree object, inbox, resolution store, conflict copies, and the
  /// pending-merge sidecar, apply every field, write the resolution records, then
  /// commit once. On any error, move main back when that commit landed, then restore
  /// the snapshots. The worktree is never left as the pre-decision bytes while HEAD
  /// stays on the resolution commit. `dropResolved` stays outside this catch: a kill
  /// after the commit and before the drop is how the choice survives.
  private func applyResolutionsAtomically(
    objectPath: String,
    resolutions: [(id: String, decision: ConflictResolutionDecision, value: String?)],
    deviceId: String
  ) async throws -> (beforeHash: String?, afterHash: String?, committed: Bool, waitsForMerge: Bool) {
    let normalizedRoot = repoPath.resolvingSymlinksInPath()
    let inbox = makeInbox()
    let objectURL = normalizedRoot.appendingPathComponent(objectPath)
    let inboxURL = normalizedRoot.appendingPathComponent(SyncSidecarPaths.conflictInbox)
    let storeURL = normalizedRoot.appendingPathComponent(ConflictResolutionStore.relativePath)
    let pendingURL = normalizedRoot.appendingPathComponent(Self.pendingMergeFilesRelativePath)
    let objectBefore = try Self.snapshotData(objectURL)
    let inboxBefore = try Self.snapshotData(inboxURL)
    let storeBefore = try Self.snapshotData(storeURL)
    let pendingBefore = try Self.snapshotData(pendingURL)
    let headBefore = try await repository.readLocalRefs().heads[GitRefPolicy.mainBranch]
    // An unreadable store is never replaced by an empty one (STORE-4): fail before writing.
    var resolutionStore = try ConflictResolutionStore.load(repoPath: repoPath)
    // B1: capture each conflict's record BEFORE resolving (resolving deletes the entry +
    // copy). We turn these into synced resolution records so peers converge.
    let entriesBefore = try await inbox.list()
    let captured: [(record: ConflictRecord, decision: ConflictResolutionDecision, value: String?)] = resolutions.compactMap { resolution in
      guard let entry = entriesBefore.first(where: { $0.id == resolution.id }),
            let copyPath = entry.conflictCopyPath,
            let data = SurfacedSyncFailure.optional("sync.conflict_resolution_service.apply_resolutions_atomically_19298", absentIfMissing: true, { try Data(contentsOf: normalizedRoot.appendingPathComponent(copyPath)) }),
            let record = SurfacedSyncFailure.optional("sync.conflict_resolution_service.apply_resolutions_atomically_19395", { try JSONDecoder().decode(ConflictRecord.self, from: data) }) else { return nil }
      return (record, resolution.decision, resolution.value)
    }
    // Snapshot conflict-copy + manual-merge files these resolutions DELETE, so a rollback
    // can restore them too (otherwise the conflict could never be re-resolved).
    var copyBackups: [(url: URL, data: Data?)] = []
    for resolution in resolutions {
      guard let entry = entriesBefore.first(where: { $0.id == resolution.id }) else { continue }
      for relPath in entry.conflictCopyFilePaths + [entry.manualMergePath].compactMap({ $0 }) {
        let url = normalizedRoot.appendingPathComponent(relPath)
        copyBackups.append((url, try Self.snapshotData(url)))
      }
    }
    let persisted: (committed: Bool, waitsForMerge: Bool)
    do {
      for resolution in resolutions {
        // Writes the chosen bytes and leaves the inbox entry and conflict copy.
        // Those go away only after the commit below returns, so a kill does not
        // destroy the choice before it is recorded.
        try await inbox.applyDecision(id: resolution.id, decision: resolution.decision, overrideValue: resolution.value)
      }
      // B1: record resolutions BEFORE the commit so the synced store change is part of the
      // same atomic commit and propagates with the resolution.
      if !captured.isEmpty {
        // STORE-10: the synced sync-resolutions.json stores milliseconds.
        let nowIso = UtcTimestamp.string(from: Date())
        // A whole file's kept side is the file as the decision left it (SY1: its blob OID,
        // so a binary file or a deletion is recorded as itself, never as a nil text).
        let objectAfter = try Self.snapshotData(objectURL)
        let keptFile = objectAfter.map(ConflictSide.reading)
        for (record, decision, value) in captured {
          guard let key = record.resolutionKey else { continue }
          let resolution = record.field == nil
            ? ConflictResolutionRecord(objectPath: record.path, field: nil, resolvedValue: keptFile?.text, resolvedSide: keptFile?.side ?? .deletion, decision: decision.rawValue, deviceId: deviceId, at: nowIso)
            : ConflictResolutionRecord(objectPath: record.path, field: record.field, resolvedValue: value ?? (decision == .keepRemote ? record.remoteValue : record.localValue), decision: decision.rawValue, deviceId: deviceId, at: nowIso)
          resolutionStore.put(resolution, forKey: key)
        }
        try resolutionStore.save(repoPath: repoPath)
      }
      let dropping = Set(resolutions.filter { $0.decision != .merge }.map(\.id))
      let remaining = try await inbox.list().filter { !dropping.contains($0.id) }
      persisted = try await persistResolvedObjectChanges(
        ids: resolutions.map(\.id), objectPath: objectPath, remaining: remaining, deviceId: deviceId)
    } catch {
      let failure = error
      let headAfter = (await SurfacedSyncFailure.optional("sync.conflict_resolution_service.apply_resolutions_atomically_22323", { try await repository.readLocalRefs() }))?.heads[GitRefPolicy.mainBranch]
      if headAfter != headBefore {
        // The resolution commit is already on main. Restoring the pre-decision
        // bytes over it would leave a live commit the worktree no longer matches.
        guard let headBefore else { throw AtomicResolveError.rollbackIncomplete(underlying: failure) }
        do {
          try await repository.resetMain(to: headBefore)
        } catch {
          throw AtomicResolveError.rollbackIncomplete(underlying: error)
        }
      }
      let snapshots = [
        FileSnapshot(url: objectURL, data: objectBefore),
        FileSnapshot(url: inboxURL, data: inboxBefore),
        FileSnapshot(url: storeURL, data: storeBefore),
        FileSnapshot(url: pendingURL, data: pendingBefore),
      ] + copyBackups.map { FileSnapshot(url: $0.url, data: $0.data) }
      if !AtomicFileTransaction.restore(snapshots) { throw AtomicResolveError.rollbackIncomplete(underlying: failure) }
      throw failure
    }
    let committedIds = resolutions.filter { $0.decision != .merge }.map(\.id)
    try await inbox.dropResolved(ids: committedIds)
    return (
      beforeHash: ConflictResolutionAudit.contentHash(objectBefore),
      afterHash: ConflictResolutionAudit.contentHash(SurfacedSyncFailure.optional("sync.conflict_resolution_service.apply_resolutions_atomically_23610", absentIfMissing: true, { try Data(contentsOf: objectURL) })),
      committed: persisted.committed,
      waitsForMerge: persisted.waitsForMerge
    )
  }

  /// Record the resolution in git, once:
  /// - a sync conflict whose merge is still pending (`pendingMergeHead`): when it was that
  ///   merge's last open conflict, the merge commit (the peer as a parent) records every
  ///   resolution of the merge; while others are open, the resolved object is held out of save
  ///   commits and waits for that merge commit. A merge commit made earlier would stage the
  ///   other conflicted objects at this device's values with the peer as a parent, and the peer
  ///   would fast-forward its own edits away.
  /// - any other conflict (an in-app save, the tracker mirror, quick capture: ids that name no
  ///   paired device; a sync conflict whose merge already landed): a save commit
  ///   (`commitLocalChanges`), no merge.
  /// The save commit also runs while a resolution waits, so the synced resolution record
  /// (`sync-resolutions.json`) reaches the peer, whose own merge then settles the same way.
  private func persistResolvedObjectChanges(
    ids: [String],
    objectPath: String?,
    remaining: [ConflictInboxEntry],
    deviceId: String
  ) async throws -> (committed: Bool, waitsForMerge: Bool) {
    let peers = Set(ids.compactMap(ConflictInboxEntry.sourcePrefix(ofConflictId:)))
    var merged = false
    var waits = false
    for peer in peers.sorted() where try await repository.pendingMergeHead(from: peer) != nil {
      if remaining.contains(where: { $0.sourcePrefix == peer }) {
        waits = true
      } else if try await repository.commitResolvedMerge(from: peer, deviceId: deviceId) {
        merged = true
      }
    }
    if waits, let objectPath {
      try await repository.holdForPendingMerge(paths: [objectPath])
    }
    if merged { return (true, waits) }
    let headBefore = try await repository.readLocalRefs().heads[GitRefPolicy.mainBranch]
    try await repository.commitLocalChanges(deviceId: deviceId)
    let headAfter = try await repository.readLocalRefs().heads[GitRefPolicy.mainBranch]
    return (!waits && headAfter != headBefore, waits)
  }

  /// Conflict ids are "device:path#field"; pull the field (nil for whole-object).
  static func field(fromConflictId id: String) -> String? {
    guard let hash = id.firstIndex(of: "#") else { return nil }
    let field = String(id[id.index(after: hash)...])
    return field.isEmpty ? nil : field
  }
}
