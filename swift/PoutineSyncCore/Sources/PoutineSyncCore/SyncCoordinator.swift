import Crypto
import Foundation
import PoutineFileProtection
import Synchronization

public enum SyncStatus: String, Codable, Sendable {
  case idle
  case committing
  case exchangingHeads = "exchanging_heads"
  case sending
  case receiving
  case importing
  case merging
  case conflict
  case indexed
  case complete
  case error
}

public struct PairedDevice: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var name: String
  public var publicKey: Data
  public var keyAgreementPublicKey: Data?
  public var lastSeenAt: Date?
  public var lastReceivedHead: String?
  public var lastSentHead: String?
  public var lastSyncAt: Date?
  /// The peer's secret Bonjour tag key (`LanDiscoveryTag`), from the trust store. Never
  /// encoded: persisted sync state is a plain file, and the key lives only in the keychain.
  public var tagKey: Data?

  enum CodingKeys: String, CodingKey {
    case id, name, publicKey, keyAgreementPublicKey, lastSeenAt, lastReceivedHead, lastSentHead, lastSyncAt
  }

  public init(id: String, name: String, publicKey: Data = Data(), keyAgreementPublicKey: Data? = nil, tagKey: Data? = nil, lastSeenAt: Date? = nil, lastReceivedHead: String? = nil, lastSentHead: String? = nil, lastSyncAt: Date? = nil) {
    self.id = id
    self.name = name
    self.publicKey = publicKey
    self.keyAgreementPublicKey = keyAgreementPublicKey
    self.tagKey = tagKey
    self.lastSeenAt = lastSeenAt
    self.lastReceivedHead = lastReceivedHead
    self.lastSentHead = lastSentHead
    self.lastSyncAt = lastSyncAt
  }

  /// User-facing name, falling back to the device id when no name is stored.
  /// Single source of the `name.isEmpty ? id : name` rule every call site repeated.
  public var displayName: String { name.isEmpty ? id : name }

  /// Build a sync peer from a stored pairing trust key. The display name falls back to the
  /// device id when the trust entry has no name. Centralizes the ~8 identical conversions
  /// that the Bluetooth/LAN plugins were each open-coding.
  public init(trustKey key: PairedDeviceKey, deviceId: String) {
    self.init(
      id: deviceId,
      name: key.displayName(forDeviceId: deviceId),
      publicKey: key.publicKey,
      keyAgreementPublicKey: key.keyAgreementPublicKey,
      tagKey: key.tagKey
    )
  }
}

public struct PersistentSyncState: Codable, Equatable, Sendable {
  public var repoId: String
  public var deviceId: String
  public var pairedDevices: [String: PairedDevice]

  public init(repoId: String, deviceId: String, pairedDevices: [String: PairedDevice] = [:]) {
    self.repoId = repoId
    self.deviceId = deviceId
    self.pairedDevices = pairedDevices
  }
}

public struct SyncBundlePlan: Codable, Equatable, Sendable {
  public var branch: String
  public var baseCommit: String?
  public var headCommit: String
  public var commits: [String]
  /// Root commits of `headCommit`'s history. A push puts them on the manifest so a head that
  /// moved on past a declined history is refused before the bundle is taken (32j), including a
  /// manifest that names none once that history was already declined (S39). Only
  /// `GitVaultRepository.pushPlan` fills them: the walk outlasts what a write lock should hold.
  public var historyRoots: [String]

  public init(branch: String, baseCommit: String? = nil, headCommit: String, commits: [String], historyRoots: [String] = []) {
    self.branch = branch
    self.baseCommit = baseCommit
    self.headCommit = headCommit
    self.commits = commits
    self.historyRoots = historyRoots
  }

  public var hasCommits: Bool { !commits.isEmpty }
}

/// A bundle's import: the pending branch it updated and the head it imported (the plan's head,
/// or the last commit of one range of a split, SY5).
public struct SyncImportedBundle: Equatable, Sendable {
  public var branch: String
  public var headCommit: String

  public init(branch: String, headCommit: String) {
    self.branch = branch
    self.headCommit = headCommit
  }
}

public struct SyncResult: Codable, Equatable, Sendable {
  public var status: SyncStatus
  public var conflicts: [ConflictRecord]
  public var message: String?
  public var fromDeviceId: String?
  public var toDeviceId: String?
  public var createdAt: Date?
  public var expiresAt: Date?
  public var nonce: Data
  public var signature: Data
  public var senderKeyId: String?
  public var recipientKeyId: String?
  public var bundleId: String?
  public var manifestDigest: String?
  public var branch: String?
  public var baseCommit: String?
  public var headCommit: String?
  /// W1: why an error result failed (`SyncErrorDescription.errorClass` of the thrown error).
  /// On the wire and in the signed payload: a peer that reads a signed `transient` result
  /// (another sync running there) throws `SyncProtocolError.remoteSyncTransient`.
  public var errorClass: SyncErrorClass?
  /// A complete result that only pushed this device's heads to a peer that owns the connection
  /// and runs the real exchange (its changes arrive as a passive completion). Sent as the
  /// `sync_complete` event's `headsOnly`; this device's own reading, never on the wire.
  public var headsOnly = false
  /// A refusal that says the sender's own sync with this peer goes on and syncs back
  /// (`SyncProtocolError.peerDrivesSync`). Signed, as `errorClass` is.
  public var peerDrivesSync: Bool?

  private enum CodingKeys: String, CodingKey {
    case status, conflicts, message, fromDeviceId, toDeviceId, createdAt, expiresAt, nonce, signature
    case senderKeyId, recipientKeyId, bundleId, manifestDigest, branch, baseCommit, headCommit, errorClass, peerDrivesSync
  }

  /// W1: the `errorClass` a failure event for this result carries: an error result's own class
  /// (`other` when it has none), `conflict` for conflicts to review, nil for any other status.
  public var failureClass: SyncErrorClass? {
    switch status {
    case .error: errorClass ?? .other
    case .conflict: errorClass ?? .conflict
    default: nil
    }
  }

  public init(
    status: SyncStatus,
    conflicts: [ConflictRecord] = [],
    message: String? = nil,
    fromDeviceId: String? = nil,
    toDeviceId: String? = nil,
    createdAt: Date? = nil,
    expiresAt: Date? = nil,
    nonce: Data = Data(),
    signature: Data = Data(),
    senderKeyId: String? = nil,
    recipientKeyId: String? = nil,
    bundleId: String? = nil,
    manifestDigest: String? = nil,
    branch: String? = nil,
    baseCommit: String? = nil,
    headCommit: String? = nil,
    errorClass: SyncErrorClass? = nil,
    headsOnly: Bool = false,
    peerDrivesSync: Bool? = nil
  ) {
    self.status = status
    self.conflicts = conflicts
    self.message = message
    self.fromDeviceId = fromDeviceId
    self.toDeviceId = toDeviceId
    self.createdAt = createdAt.map { Date(timeIntervalSince1970: floor($0.timeIntervalSince1970)) }
    self.expiresAt = expiresAt.map { Date(timeIntervalSince1970: floor($0.timeIntervalSince1970)) }
    self.nonce = nonce
    self.signature = signature
    self.senderKeyId = senderKeyId
    self.recipientKeyId = recipientKeyId
    self.bundleId = bundleId
    self.manifestDigest = manifestDigest
    self.branch = branch
    self.baseCommit = baseCommit
    self.headCommit = headCommit
    self.errorClass = errorClass
    self.headsOnly = headsOnly
    self.peerDrivesSync = peerDrivesSync
  }

  /// The result of a sync that only told `device`, which runs the real exchange and syncs back.
  public static func notifiedPeer(_ device: PairedDevice) -> SyncResult {
    SyncResult(status: .complete, message: "Notified \(device.displayName); it will sync back.", headsOnly: true)
  }

  /// An error result for a thrown error: its plain-language message and its class (W1).
  public static func failure(_ error: Error) -> SyncResult {
    SyncResult(status: .error, message: SyncErrorDescription.describe(error), errorClass: SyncErrorDescription.errorClass(error))
  }

  public var signingPayload: Data {
    let payload = SyncResultSigningPayload(
      status: status.rawValue,
      message: message ?? "",
      conflicts: conflicts.sorted { left, right in
        [left.id, left.path, left.objectType, left.field ?? "", left.baseValue ?? "", left.localValue ?? "", left.remoteValue ?? ""]
          .lexicographicallyPrecedes([right.id, right.path, right.objectType, right.field ?? "", right.baseValue ?? "", right.localValue ?? "", right.remoteValue ?? ""])
      },
      fromDeviceId: fromDeviceId ?? "",
      toDeviceId: toDeviceId ?? "",
      createdAt: createdAt.map { SyncHeadSummary.iso8601String($0) } ?? "",
      expiresAt: expiresAt.map { SyncHeadSummary.iso8601String($0) } ?? "",
      nonce: nonce.base64EncodedString(),
      senderKeyId: senderKeyId ?? "",
      recipientKeyId: recipientKeyId ?? "",
      bundleId: bundleId ?? "",
      manifestDigest: manifestDigest ?? "",
      branch: branch ?? "",
      baseCommit: baseCommit ?? "",
      headCommit: headCommit ?? "",
      errorClass: errorClass?.rawValue ?? "",
      peerDrivesSync: peerDrivesSync == true
    )
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return (SurfacedSyncFailure.optional("sync.sync_coordinator.failure_9164", { try encoder.encode(payload) })) ?? Data()
  }

  public func signed(with privateKey: P256.Signing.PrivateKey, fromDeviceId: String, toDeviceId: String) throws -> SyncResult {
    var copy = self
    copy.fromDeviceId = fromDeviceId
    copy.toDeviceId = toDeviceId
    let createdAt = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
    copy.createdAt = createdAt
    copy.expiresAt = Date(timeIntervalSince1970: floor(createdAt.addingTimeInterval(BluetoothSyncSecurityPolicy.messageLifetimeSeconds).timeIntervalSince1970))
    copy.nonce = SignedChallenge.challenge()
    copy.senderKeyId = fromDeviceId
    copy.recipientKeyId = toDeviceId
    copy.signature = try privateKey.signature(for: copy.signingPayload).derRepresentation
    return copy
  }

  public func withBundleContext(manifest: BundleManifest) -> SyncResult {
    var copy = self
    copy.bundleId = manifest.bundleId
    copy.manifestDigest = manifest.ackDigest
    copy.branch = manifest.branch
    copy.baseCommit = manifest.baseCommit
    copy.headCommit = manifest.headCommit
    return copy
  }

  public func validateBundleContext(manifest: BundleManifest) throws {
    guard bundleId == manifest.bundleId,
          manifestDigest == manifest.ackDigest,
          branch == manifest.branch,
          baseCommit == manifest.baseCommit,
          headCommit == manifest.headCommit else {
      throw SyncProtocolError.invalidSignature
    }
  }

  public func validateSignature(publicKey: P256.Signing.PublicKey, now: Date = Date()) throws {
    guard nonce.count >= BluetoothSyncSecurityPolicy.minimumNonceBytes, !signature.isEmpty else {
      throw SyncProtocolError.unsignedManifest
    }
    guard let fromDeviceId, !fromDeviceId.isEmpty, let toDeviceId, !toDeviceId.isEmpty else {
      throw SyncProtocolError.invalidSignature
    }
    if let expiresAt, expiresAt <= now {
      throw SyncProtocolError.insecureManifest("sync result is expired")
    }
    guard senderKeyId == nil || senderKeyId == fromDeviceId else {
      throw SyncProtocolError.invalidSignature
    }
    guard recipientKeyId == nil || recipientKeyId == toDeviceId else {
      throw SyncProtocolError.invalidSignature
    }
    guard let signature = SurfacedSyncFailure.optional("sync.sync_coordinator.validate_signature_11383", { try P256.Signing.ECDSASignature(derRepresentation: signature) }),
          publicKey.isValidSignature(signature, for: signingPayload) else {
      throw SyncProtocolError.invalidSignature
    }
  }
}

public struct SyncTransferSummary: Equatable, Sendable {
  public var sentCommitCount: Int
  public var receivedCommitCount: Int
  /// Record (object/file) counts — more meaningful than commits in the UI: how many
  /// records this sync committed locally, sent to the peer, and received + applied.
  public var committedRecordCount: Int
  public var sentRecordCount: Int
  public var receivedRecordCount: Int

  public init(
    sentCommitCount: Int = 0,
    receivedCommitCount: Int = 0,
    committedRecordCount: Int = 0,
    sentRecordCount: Int = 0,
    receivedRecordCount: Int = 0
  ) {
    self.sentCommitCount = sentCommitCount
    self.receivedCommitCount = receivedCommitCount
    self.committedRecordCount = committedRecordCount
    self.sentRecordCount = sentRecordCount
    self.receivedRecordCount = receivedRecordCount
  }

  public var completionMessage: String {
    var parts: [String] = []
    if committedRecordCount > 0 { parts.append("committed \(committedRecordCount)") }
    if sentRecordCount > 0 { parts.append("sent \(sentRecordCount)") }
    if receivedRecordCount > 0 { parts.append("received \(receivedRecordCount)") }
    if parts.isEmpty {
      return "Sync complete: no changes."
    }
    let total = committedRecordCount + sentRecordCount + receivedRecordCount
    return "Sync complete: \(parts.joined(separator: ", ")) record\(total == 1 ? "" : "s")."
  }
}

public struct ConflictRecord: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var path: String
  public var objectType: String
  public var field: String?
  public var baseValue: String?
  public var localValue: String?
  public var remoteValue: String?
  /// The whole object's `updatedAt` on each side, so the UI can show who/when and a
  /// "newer" hint (A2). Optional — nil for non-structured conflicts.
  public var localUpdatedAt: String?
  public var remoteUpdatedAt: String?
  /// SY1: each side of a whole-file conflict (`field` nil) as git stores it: blob OID, size,
  /// binary, deleted (`ConflictRecord.wholeFile`). Nil for a field conflict, and for a
  /// whole-file record that names a held path only (it can't be resolved; a re-sync rebuilds it).
  public var baseSide: ConflictSide?
  public var localSide: ConflictSide?
  public var remoteSide: ConflictSide?
  /// Why the field conflicts when it is more than "both sides changed it": `text-too-large`, a text value
  /// over the merge size cap that is never diffed (L2013). Nil otherwise.
  public var reason: String?

  public init(id: String, path: String, objectType: String, field: String? = nil, baseValue: String? = nil, localValue: String? = nil, remoteValue: String? = nil, localUpdatedAt: String? = nil, remoteUpdatedAt: String? = nil, reason: String? = nil) {
    self.id = id
    self.path = path
    self.objectType = objectType
    self.field = field
    self.baseValue = baseValue
    self.localValue = localValue
    self.remoteValue = remoteValue
    self.localUpdatedAt = localUpdatedAt
    self.remoteUpdatedAt = remoteUpdatedAt
    self.reason = reason
  }
}

private struct SyncResultSigningPayload: Codable {
  var status: String
  var message: String
  var conflicts: [ConflictRecord]
  var fromDeviceId: String
  var toDeviceId: String
  var createdAt: String
  var expiresAt: String
  var nonce: String
  var senderKeyId: String
  var recipientKeyId: String
  var bundleId: String
  var manifestDigest: String
  var branch: String
  var baseCommit: String
  var headCommit: String
  var errorClass: String
  var peerDrivesSync: Bool
}

public protocol DraftStateProvider: Sendable {
  func ensureNoUnsavedDraftsOrCommitThem() async throws
}

/// A path that changed between two commits, for scoped (delta) reindexing after a sync/merge.
/// `status` is a git short status: "A" added, "M" modified, "D" deleted, "R" renamed, etc.
public struct SyncChangedPath: Sendable, Equatable, Codable {
  public let path: String
  public let status: String
  public init(path: String, status: String) {
    self.path = path
    self.status = status
  }
  public var isDeletion: Bool { status == "D" }
}

public protocol GitVaultRepository: SyncBundleProvider {
  var repoPath: URL { get }
  func commitLocalChanges(deviceId: String) async throws
  func readLocalRefs() async throws -> SyncHeadSummary
  func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan
  /// The root commits of `head`'s history, sorted. A walk of the whole history, by commit id: it
  /// reads no ref, so it never needs the write lock. A repository that cannot list them throws: a
  /// push must not claim it has no roots.
  func historyRoots(reachableFrom head: String) async throws -> [String]
  func commits(localNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan
  func createBundle(plan: SyncBundlePlan) async throws -> URL
  /// A bundle for `plan` that leaves out what the `hiding` commits (ones the peer holds) reach.
  func createBundle(plan: SyncBundlePlan, hiding: [String]) async throws -> URL
  /// Imports a bundle that answers `expectedPlan`: up to its head, or one range of a split
  /// (SY5) up to a commit before it. Returns the pending branch and the head it imported.
  func importBundle(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle
  /// SY6: imports a bundle of `device`'s whole history, or one range of it, asked for after the
  /// peer refused the base this device tracks for it (`SyncBundleRefusalReason.unknownBase`), into
  /// `UnrelatedHistories.incomingRef` only: never the peer's tracked ref, its pending branch or
  /// main. The last range throws: the unrelated-history question when it shares no commit with
  /// main, else the refused sideways move of the peer's ref.
  func importUnrelatedHistory(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle
  /// Merges `branch`, imported from `device` (`mergePeer`: its trust-store name and whether it
  /// synced this vault before, which UnrelatedHistoryRule reads).
  func mergeImportedDeviceBranch(_ branch: String, from device: PairedDevice) async throws -> [ConflictRecord]
  func finalizeImportedDeviceBranch(_ branch: String, from device: PairedDevice) async throws
  /// Commit the merge of `remoteDeviceId`'s pending branch from the working tree (every conflict
  /// of that merge resolved), with the peer as a parent. False when there was nothing left to
  /// merge (its head is already in main): nothing was committed.
  @discardableResult
  func commitResolvedMerge(from remoteDeviceId: String, deviceId: String) async throws -> Bool
  /// The head of `remoteDeviceId`'s imported branch while a merge of it waits on conflict
  /// resolution (not yet in main); nil when no merge from that device is pending — a conflict
  /// whose id names no paired device (an in-app save, the tracker mirror, quick capture) too.
  func pendingMergeHead(from remoteDeviceId: String) async throws -> String?
  /// Keep `paths` (a resolution written while other conflicts of the same pending merge are
  /// still open) out of local save commits until that merge's commit records them.
  func holdForPendingMerge(paths: [String]) async throws
  /// Applies a field conflict's kept value through the one merge engine (SYNC-2); nil when this
  /// repository has none (only whole-object conflicts can then be applied).
  var conflictFieldWriter: (any ConflictFieldWriting)? { get }
  func persistSyncState(_ state: PersistentSyncState) async throws
  func objectExists(commit: String) async throws -> Bool
  func isAncestor(_ ancestor: String, of descendant: String) async throws -> Bool
  /// The commits `head` reaches that no `hiding` commit reaches, from one revwalk.
  func commits(reachableFrom head: String, hiding: [String]) async throws -> [String]
  /// Whether a bundle of `head` may start from `base`, a head the peer holds: `base` is history
  /// `head` holds, or (PoutineGitCore LanHistoryErasures) history from before an erase whose head
  /// `head` holds. Default: `isAncestor`.
  func isSyncBase(_ base: String, of head: String) async throws -> Bool
  /// Paths that changed between two commits (base → head), for scoped reindexing. Throws when
  /// they can't be told (never [] for "unknown": that reads as "nothing changed").
  func changedPaths(from baseCommit: String?, to headCommit: String) async throws -> [SyncChangedPath]
  /// The files merges waiting on conflict resolution wrote into the working tree without a
  /// commit (the peer's clean changes, the partial merges of conflicted objects), as they are
  /// now ("D": the merge removed it): what a sync that stopped on a conflict changed on disk.
  func pendingMergeWorkingTreePaths() async throws -> [SyncChangedPath]
  /// Bytes of `path` in `commit`'s tree; nil when the path is absent there.
  func fileData(atCommit commit: String, path: String) async throws -> Data?
  /// Merge base of two commits; nil when they share no history.
  func mergeBase(_ a: String, _ b: String) async throws -> String?
  /// Move the local main ref back to `commit` and check out the paths that commit
  /// differs on. Used when a resolution commit landed and a later step failed.
  /// A local ref update, not a push.
  func resetMain(to commit: String) async throws
  /// SY6: settles a refused unrelated history (UnrelatedHistories): `.keepIncoming` moves main
  /// to the peer's head and keeps the replaced one under a ref; `.keepLocal` changes no branch.
  func settleUnrelatedHistory(_ question: UnrelatedHistoryQuestion, decision: UnrelatedHistoryDecision) async throws
}

public extension GitVaultRepository {
  func isSyncBase(_ base: String, of head: String) async throws -> Bool {
    try await isAncestor(base, of: head)
  }

  /// SY6: forgets the question (open or declined) about `deviceId`'s history once the peer's head
  /// (`remoteHead`, from the head exchange) shares a commit with main: its user took this
  /// device's history, so nothing is left to ask. A head this device lacks changes nothing (the
  /// merge of it decides). A `.forked` question shares history from the start: the import of a
  /// head that holds its parked head forgets it (`BundledLibGit2RepositoryDriver.importBundle`).
  func forgetSettledUnrelatedHistory(from deviceId: String, remoteHead: String) async throws {
    guard let question = try UnrelatedHistories.list(repoPath: repoPath).first(where: { $0.id == deviceId }), question.cause != .forked,
          try await objectExists(commit: remoteHead),
          let main = try await readLocalRefs().heads[GitRefPolicy.mainBranch],
          try await mergeBase(main, remoteHead) != nil else { return }
    try await settleUnrelatedHistory(question, decision: .keepLocal)
    try UnrelatedHistories.forget(id: deviceId, repoPath: repoPath)
  }

  /// Default for conformers that cannot read history: throws.
  func fileData(atCommit commit: String, path: String) async throws -> Data? { throw SyncProtocolError.unavailable }
  func mergeBase(_ a: String, _ b: String) async throws -> String? { throw SyncProtocolError.unavailable }
  func resetMain(to commit: String) async throws { throw SyncProtocolError.unavailable }
  func settleUnrelatedHistory(_ question: UnrelatedHistoryQuestion, decision: UnrelatedHistoryDecision) async throws { throw SyncProtocolError.unavailable }
  func importUnrelatedHistory(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle { throw SyncProtocolError.unavailable }

  /// Paths changed locally on `branch` since `headBefore`, for scoped reindexing
  /// after a sync. Shared by iOS and the Mac helper so the head-before/after + diff
  /// logic (and its edge cases) live in one place:
  ///  - `[]`  → nothing changed locally (no-op push / already-had pull) ⇒ skip reindex.
  ///  - `[paths]` → reindex exactly those.
  ///  - `nil` → undeterminable (couldn't read the head, or the head moved but the
  ///    diff failed) ⇒ caller should do a full reload, never silently skip.
  /// A sync that stopped on a conflict moved no head but wrote the peer's clean changes and
  /// the partial merges into the working tree: those paths are reported too.
  func changedPathsSinceHead(_ headBefore: String?, status: SyncStatus, branch: String = "main") async -> [SyncChangedPath]? {
    guard let headAfter = (await SurfacedSyncFailure.optional("sync.sync_coordinator.changed_paths_since_head_23643", { try await readLocalRefs() }))?.heads[branch] else { return nil }
    var changed: [SyncChangedPath] = []
    if headAfter != headBefore {
      guard let diff = await SurfacedSyncFailure.optional("sync.sync_coordinator.changed_paths_since_head_23802", { try await changedPaths(from: headBefore, to: headAfter) }) else { return nil }
      changed = diff
    }
    if status == .conflict {
      guard let written = await SurfacedSyncFailure.optional("sync.sync_coordinator.changed_paths_since_head_23961", { try await pendingMergeWorkingTreePaths() }) else { return nil }
      let committed = Set(changed.map(\.path))
      changed += written.filter { !committed.contains($0.path) }
    }
    return changed
  }

  /// Run a sync `apply` (active, passive, or background — anything that may advance
  /// `branch`) and return its result paired with the paths it changed in the working
  /// tree. Snapshots the head before, runs `apply`, then diffs via
  /// `changedPathsSinceHead`. Folds the head-before/apply/diff pattern that every
  /// sync path on both platforms repeated into one place so the reindex hint can't
  /// drift between them.
  func applyReportingChangedPaths(branch: String = "main", _ apply: () async throws -> SyncResult) async rethrows -> (result: SyncResult, changedPaths: [SyncChangedPath]?) {
    let headBefore = (await SurfacedSyncFailure.optional("sync.sync_coordinator.apply_reporting_changed_paths_24793", { try await readLocalRefs() }))?.heads[branch]
    let result = try await apply()
    return (result, await changedPathsSinceHead(headBefore, status: result.status, branch: branch))
  }
}

public protocol SyncHeadProvider: Sendable {
  func readLocalRefs() async throws -> SyncHeadSummary
}

public protocol SyncBundleProvider: SyncHeadProvider {
  func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan
  /// A new bundle file for `plan`, owned by the caller, who deletes it once it is sent.
  func createBundle(plan: SyncBundlePlan) async throws -> URL
}

public protocol SyncTransport: Sendable {
  /// The largest bundle this transport carries: a push is split into commit ranges that fit.
  var maxBundleBytes: Int { get }
  func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary
  func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws
  func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL
  /// Returns once `device` said its sync ended (a signed `SYNC_ENDED`, `SyncPeerActivity`) since
  /// this device's own sync with it started; throws `SyncProtocolError.peerSyncEndTimedOut` when
  /// it did not within `SyncPeerActivity.maxWaitSeconds`. The one rerun of a sync the peer
  /// refused while its sync ran waits for it (`SyncCoordinator.syncWithDevice`).
  func waitForPeerSyncToEnd(_ device: PairedDevice) async throws
  /// This device's own sync with `device` took its sync lock, and let it go: what a transport
  /// that sees the peer's frames needs to settle crossed syncs (`SyncPeerActivity.Crossing`).
  func ownSyncStarted(with device: PairedDevice)
  func ownSyncEnded(with device: PairedDevice)
}

extension SyncTransport {
  /// The shared cap (`SyncBundleLimits`); a transport configured with another one says so.
  public var maxBundleBytes: Int { SyncBundleLimits.maxBundleBytes }

  /// A transport with no concurrent peer (one that serves nothing, or an in-process one) has
  /// no sync to wait for.
  public func waitForPeerSyncToEnd(_ device: PairedDevice) async throws {}

  public func ownSyncStarted(with device: PairedDevice) {}
  public func ownSyncEnded(with device: PairedDevice) {}
}

public protocol BluetoothUnpairNoticeTransport: Sendable {
  func sendUnpairNotice(to device: PairedDevice, reason: String) async throws
}

public protocol SyncStatusSink: Sendable {
  func emit(_ status: SyncStatus) async
}

public final class SyncCoordinator: Sendable {
  /// The most commit ranges one sync takes in either direction (SY5); more is a peer that never advances.
  static let maxBundleRanges = 1_000

  private struct Fields: Sendable {
    var repository: GitVaultRepository
    var transport: SyncTransport
    var draftState: DraftStateProvider
    var statusSink: SyncStatusSink
    var state: PersistentSyncState
    var faultInjector: SyncFaultInjector?
    var writeSection: RepoWriteLocking
  }

  /// Each field is copied out under this lock. The lock is not held across an await.
  private let fields: Mutex<Fields>

  public var repository: GitVaultRepository {
    get { fields.withLock { $0.repository } }
    set { fields.withLock { $0.repository = newValue } }
  }
  public var transport: SyncTransport {
    get { fields.withLock { $0.transport } }
    set { fields.withLock { $0.transport = newValue } }
  }
  public var draftState: DraftStateProvider {
    get { fields.withLock { $0.draftState } }
    set { fields.withLock { $0.draftState = newValue } }
  }
  public var statusSink: SyncStatusSink {
    get { fields.withLock { $0.statusSink } }
    set { fields.withLock { $0.statusSink = newValue } }
  }
  public var state: PersistentSyncState {
    get { fields.withLock { $0.state } }
    set { fields.withLock { $0.state = newValue } }
  }
  /// Test-only fault seam (`SyncFaultInjector`); always nil in production.
  public var faultInjector: SyncFaultInjector? {
    get { fields.withLock { $0.faultInjector } }
    set { fields.withLock { $0.faultInjector = newValue } }
  }
  /// Held only while an active sync writes the repository or the working tree: committing
  /// local changes, importing, merging and finalizing a received bundle (with its conflict
  /// copies), and writing its results; and for the ref reads the heads it sends and the push
  /// it plans come from (LAN-PULL-LOCK). Never across a network wait (exchanging heads,
  /// receiving or sending a bundle) or the draft flush. SYNC-3: every git write holds the
  /// repo write lock; STORE-9: on iOS this is the vault write queue's exclusive `sync` job,
  /// so a save waits for the sync's writes, never for its transfers. Every caller names it:
  /// a passive apply whose caller already holds the lock passes `NoopRepoWriteLock()`.
  public var writeSection: RepoWriteLocking { fields.withLock { $0.writeSection } }

  public init(
    repository: GitVaultRepository,
    transport: SyncTransport,
    draftState: DraftStateProvider,
    statusSink: SyncStatusSink,
    state: PersistentSyncState,
    writeSection: RepoWriteLocking
  ) {
    fields = Mutex(Fields(
      repository: repository,
      transport: transport,
      draftState: draftState,
      statusSink: statusSink,
      state: state,
      faultInjector: nil,
      writeSection: writeSection
    ))
  }

  /// The peer as a merge of its history at `incomingHead` sees it (SY6): its name from the trust
  /// store (`remoteDevice`, as the transport's pairing gives it) and when it synced this vault
  /// before: its last completed sync (this vault's sync state), else the first pull this device
  /// served it that the peer's history no longer starts from (`ServedPulls.syncedBefore`). A peer
  /// that never synced this vault has no `lastSyncAt`.
  func mergePeer(_ remoteDevice: PairedDevice, incomingHead: String?) async throws -> PairedDevice {
    var peer = remoteDevice
    if let synced = state.pairedDevices[remoteDevice.id]?.lastSyncAt {
      peer.lastSyncAt = synced
    } else {
      peer.lastSyncAt = try await ServedPulls.syncedBefore(peerId: remoteDevice.id, incomingHead: incomingHead, in: repository)
    }
    return peer
  }

  /// A sync the peer refused because its own sync was running (`rerunsAfterPeerSync`) runs once
  /// more after that sync ended (`SyncTransport.waitForPeerSyncToEnd`), outside this device's
  /// sync lock, which the peer's sync may need to push here. A peer whose end notice does not
  /// come ends the sync in `SyncProtocolError.peerSyncEndTimedOut`.
  public func syncWithDevice(_ remoteDevice: PairedDevice) async -> SyncResult {
    var rerun = false
    let first = await withOwnSync(remoteDevice) { [self] in
      let attempt = await syncWithDeviceUnlocked(remoteDevice, mayRerun: true)
      rerun = attempt.rerun
      return attempt.result
    }
    guard rerun else { return first }
    do {
      try await transport.waitForPeerSyncToEnd(remoteDevice)
    } catch {
      await statusSink.emit(.error)
      return SyncResult.failure(error)
    }
    return await withOwnSync(remoteDevice) { [self] in
      await syncWithDeviceUnlocked(remoteDevice, mayRerun: false).result
    }
  }

  /// `withSyncLock` for this device's own sync with `device`, which the transport knows about
  /// from the moment it holds the lock until the lock is free.
  private func withOwnSync(_ device: PairedDevice, _ operation: () async -> SyncResult) async -> SyncResult {
    var started = false
    let result = await withSyncLock { [self] in
      started = true
      transport.ownSyncStarted(with: device)
      return await operation()
    }
    if started { transport.ownSyncEnded(with: device) }
    return result
  }

  /// The failures of a sync that overlapped the peer's own sync with this device, which a rerun
  /// after it ends can get past: the peer's busy refusal and its head moving under the pull.
  /// Never a security, conflict or pairing failure.
  static func rerunsAfterPeerSync(_ error: Error) -> Bool {
    switch error {
    case SyncProtocolError.remoteSyncTransient: true
    case let refused as SyncBundleRefused: refused.reason == .staleHead
    default: false
    }
  }

  private func syncWithDeviceUnlocked(_ remoteDevice: PairedDevice, mayRerun: Bool) async -> (result: SyncResult, rerun: Bool) {
    let journal = SyncJournalManager(repoPath: repository.repoPath)
    // Sweep outgoing bundles a crash left (each is deleted right after it's sent below,
    // and a served one right after it's read). Then bound the journal once this sync finishes.
    pruneOutgoingBundles()
    defer { Task<Void, Never> { [journal] in _ = await SurfacedSyncFailure.optional("sync.sync_coordinator.sync_with_device_unlocked_32090", { try await journal.pruneCompleted() })} }
    func runPhase<T>(_ phase: SyncPhase, _ operation: () async throws -> T) async throws -> T {
      let entry = try await journal.start(phase: phase, resumeHints: ["deviceId": remoteDevice.id])
      do {
        let value = try await operation()
        try await journal.complete(entry: entry, success: true)
        return value
      } catch {
        _ = await SurfacedSyncFailure.optional("sync.sync_coordinator.run_phase_32488", { try await journal.complete(entry: entry, success: false, errorMessage: SyncErrorDescription.describe(error)) })
        throw error
      }
    }

    do {
      var nextState = state
      var trackedDevice = nextState.pairedDevices[remoteDevice.id] ?? remoteDevice
      trackedDevice.lastSeenAt = Date()

      await statusSink.emit(.committing)
      try await runPhase(.draftSaving) {
        try await draftState.ensureNoUnsavedDraftsOrCommitThem()
      }
      // Head before committing pending local edits, so we can report how many records
      // this sync committed locally (diff old→new head). Best-effort; never blocks sync.
      let headBeforeCommit = (await SurfacedSyncFailure.optional("sync.sync_coordinator.run_phase_33156", { try await repository.readLocalRefs() }))?.heads[GitRefPolicy.mainBranch]
      try await writeSection.withLock {
        try await runPhase(.committing) {
          try await repository.commitLocalChanges(deviceId: state.deviceId)
        }
      }

      await statusSink.emit(.exchangingHeads)
      // The heads sent and the push planned from this device are read under the write lock
      // (SyncBundleRequests.servedHeads, LAN-PULL-LOCK), as the passive side serves them: never
      // a head another writer is moving inside its hold.
      var localHeads = try await runPhase(.planning) {
        try await SyncBundleRequests.servedHeads(from: repository, under: writeSection)
      }
      let remoteHeads: SyncHeadSummary
      do {
        remoteHeads = try await runPhase(.headExchange) { [localHeads] in
          try await transport.exchangeHeads(localHeads, with: remoteDevice)
        }
      } catch SyncProtocolError.vaultAdopted {
        // This new device just adopted the peer's vault id (VaultJoinRule):
        // commit the restamped settings.yaml and re-exchange heads once.
        try await writeSection.withLock {
          try await runPhase(.committing) {
            try await repository.commitLocalChanges(deviceId: state.deviceId)
          }
        }
        localHeads = try await SyncBundleRequests.servedHeads(from: repository, under: writeSection)
        remoteHeads = try await runPhase(.headExchange) { [localHeads] in
          try await transport.exchangeHeads(localHeads, with: remoteDevice)
        }
      }
      let localBranch = GitRefPolicy.mainBranch
      let remoteBranch = GitRefPolicy.mainBranch
      let trackingRef = GitRefPolicy.remoteTrackingBranch(deviceId: remoteDevice.id, branch: remoteBranch)
      OwnPullMoves.clear(peerId: remoteDevice.id, repoPath: repository.repoPath)
      if let remoteHead = remoteHeads.heads[remoteBranch] {
        try await repository.forgetSettledUnrelatedHistory(from: remoteDevice.id, remoteHead: remoteHead)
      }
      var receivedHeadToPersist: String?
      var sentHeadToPersist: String?
      var transferSummary = SyncTransferSummary()
      // Records committed locally this sync = files changed by commitLocalChanges above.
      if let newHead = localHeads.heads[localBranch], newHead != headBeforeCommit {
        transferSummary.committedRecordCount = (await SurfacedSyncFailure.optional("sync.sync_coordinator.run_phase_35520", { try await repository.changedPaths(from: headBeforeCommit, to: newHead) }))?.count ?? 0
      }

      var incomingPlan = try await runPhase(.planning) {
        try await repository.commits(localNeeds: remoteBranch, remoteHeads: remoteHeads)
      }
      let firstIncomingBase = incomingPlan.baseCommit
      // SY6: the peer's head is the history the user declined ("Keep this device's"): refused
      // before it is asked for, so a declined history is not fetched again on every sync.
      if incomingPlan.hasCommits,
         let declined = try UnrelatedHistories.declined(id: remoteDevice.id, head: incomingPlan.headCommit, repoPath: repository.repoPath) {
        throw UnrelatedHistoriesError.declined(device: remoteDevice.displayName, cause: declined.cause)
      }
      // FORK-CHOICE: the user kept the head a conflict with this peer holds over the peer's fork
      // of it. Nothing is taken from the forked head, nor from a later one that no longer holds
      // the base this device tracks (the kept head, once resolved): the peer gets this device's
      // head below and merges the kept commits, and its next head is taken as usual.
      let keptOverFork = try UnrelatedHistories.forked(id: remoteDevice.id, repoPath: repository.repoPath).flatMap { $0.declined ? $0 : nil }
      if let keptOverFork, incomingPlan.headCommit == keptOverFork.incomingHead {
        incomingPlan.commits = []
      }
      var receivedRanges = 0
      // SY6: the peer refused the base this device tracks for it (its history was restored or
      // started over), so this pull asks for its whole history, which may only be asked about.
      var unrelatedPull = false
      // A pull the peer serves in commit ranges (SY5: its bundle would be over the size cap)
      // takes one round per range, each imported, merged and finalized before the next.
      pull: while incomingPlan.hasCommits {
        receivedRanges += 1
        guard receivedRanges <= Self.maxBundleRanges else {
          throw SyncProtocolError.insecureManifest("the other device sent more than \(Self.maxBundleRanges) parts for one sync")
        }
        await statusSink.emit(.receiving)
        let bundle: URL
        do {
          bundle = try await runPhase(.bundleReceive) { [incomingPlan] in
            try await transport.receiveBundle(for: incomingPlan, from: remoteDevice)
          }
        } catch let refused as SyncBundleRefused where refused.reason == .unknownBase && keptOverFork != nil {
          break pull
        } catch let refused as SyncBundleRefused where refused.reason == .unknownBase && !unrelatedPull && incomingPlan.baseCommit != nil {
          unrelatedPull = true
          incomingPlan.baseCommit = nil
          continue
        }
        // The received bundle is a transient staging file consumed by the import
        // below; delete it on every exit (success, conflict return, or throw) so
        // the incoming-bundles dir doesn't accumulate.
        defer { try? FileManager.default.removeItem(at: bundle) } // best-effort: a bundle file the next sweep removes
        // Import, merge and finalize write the repository and the working tree: one write
        // section, with no network wait inside it.
        let requested = incomingPlan
        let outcome: (stopped: SyncResult?, head: String) = try await writeSection.withLock {
          await statusSink.emit(.importing)
          if unrelatedPull {
            // Only into its own ref: its last range throws the question (or the refusal).
            let range = try await runPhase(.import) {
              try await repository.importUnrelatedHistory(bundle, from: mergePeer(remoteDevice, incomingHead: nil), expectedPlan: requested)
            }
            return (nil, range.headCommit)
          }
          let imported = try await runPhase(.import) {
            try await repository.importBundle(bundle, from: remoteDevice, expectedPlan: requested)
          }
          try faultInjector?.check(.afterImport)
          await statusSink.emit(.merging)
          let conflicts = try await runPhase(.merge) {
            try await repository.mergeImportedDeviceBranch(imported.branch, from: mergePeer(remoteDevice, incomingHead: imported.headCommit))
          }
          if !conflicts.isEmpty {
            try await recordConflicts(conflicts, from: remoteDevice)
            await statusSink.emit(.conflict)
            return (SyncResult(status: .conflict, conflicts: conflicts, message: conflictMessage(conflicts)), imported.headCommit)
          }
          try faultInjector?.check(.afterMergeBeforeFinalize)
          try await repository.finalizeImportedDeviceBranch(imported.branch, from: remoteDevice)
          await settleConflicts(from: remoteDevice)
          return (nil, imported.headCommit)
        }
        if !unrelatedPull,
           let refs = await SurfacedSyncFailure.optional("sync.sync_coordinator.run_phase_40318", { try await repository.readLocalRefs() }),
           let tracked = refs.heads[trackingRef] {
          OwnPullMoves.record(peerId: remoteDevice.id, trackingRef: trackingRef, before: localHeads.heads[trackingRef], after: tracked, repoPath: repository.repoPath)
        }
        if let stopped = outcome.stopped { return (stopped, false) }
        if unrelatedPull {
          // One range of the whole history: ask for the rest from it.
          guard outcome.head != requested.headCommit else { throw SyncProtocolError.invalidEnvelope }
          incomingPlan.baseCommit = outcome.head
          continue
        }
        receivedHeadToPersist = outcome.head
        transferSummary.receivedCommitCount += requested.commits.count
        if outcome.head == requested.headCommit { break }
        // One range of a split: ask for the rest, from the head just imported.
        let next = try await runPhase(.planning) {
          try await repository.commits(localNeeds: remoteBranch, remoteHeads: remoteHeads)
        }
        guard next.baseCommit == outcome.head else {
          throw SyncProtocolError.insecureManifest("a partial sync from the other device did not advance")
        }
        incomingPlan = next
      }
      if let receivedHeadToPersist {
        transferSummary.receivedRecordCount = (await SurfacedSyncFailure.optional("sync.sync_coordinator.run_phase_41597", { try await repository.changedPaths(from: firstIncomingBase, to: receivedHeadToPersist) }))?.count ?? 0
      }

      var outgoingPlan = try await runPhase(.planning) {
        try await repository.pushPlan(localBranch, remoteHeads: remoteHeads, under: writeSection)
      }
      let firstOutgoingBase = outgoingPlan.baseCommit
      // Each range must move the peer's ref for this device forward: the first from the head it
      // tracks for us, each later one from the range before.
      var peerTracks = remoteHeads.heads[GitRefPolicy.remoteTrackingBranch(deviceId: state.deviceId, branch: localBranch)]
      // A push over the transport's size cap goes as commit ranges that each fit (SY5), each
      // applied by the peer before the next is sent.
      while outgoingPlan.hasCommits {
        await statusSink.emit(.sending)
        let pending = outgoingPlan
        let served = try await runPhase(.bundleCreate) {
          try await repository.createFittingBundle(plan: pending, maxBundleBytes: transport.maxBundleBytes, descendingFrom: peerTracks, peer: remoteHeads)
        }
        // The outgoing bundle is only needed for the send; drop it on every exit.
        defer { try? FileManager.default.removeItem(at: served.url) } // best-effort: a bundle file the next sweep removes
        try await runPhase(.bundleSend) {
          try await transport.sendBundle(served.url, plan: served.plan, to: remoteDevice)
        }
        sentHeadToPersist = served.plan.headCommit
        transferSummary.sentCommitCount += served.plan.commits.count
        if served.plan.headCommit == pending.headCommit { break }
        peerTracks = served.plan.headCommit
        outgoingPlan = SyncBundlePlan(
          branch: pending.branch, baseCommit: served.plan.headCommit, headCommit: pending.headCommit,
          commits: try await repository.commitsAfter(served.plan.headCommit, branch: pending.branch),
          historyRoots: pending.historyRoots
        )
      }
      if let sentHeadToPersist {
        transferSummary.sentRecordCount = (await SurfacedSyncFailure.optional("sync.sync_coordinator.run_phase_43595", { try await repository.changedPaths(from: firstOutgoingBase, to: sentHeadToPersist) }))?.count ?? 0
      }

      await statusSink.emit(.indexed)
      if let receivedHeadToPersist {
        trackedDevice.lastReceivedHead = receivedHeadToPersist
      }
      if let sentHeadToPersist {
        trackedDevice.lastSentHead = sentHeadToPersist
      }
      trackedDevice.lastSyncAt = Date()
      nextState.pairedDevices[remoteDevice.id] = trackedDevice
      // Writing the results: the index hint and the sync state.
      try await writeSection.withLock { [nextState] in
        try await repository.persistSyncState(nextState)
      }
      state = nextState
      await statusSink.emit(.complete)
      _ = await SurfacedSyncFailure.optional("sync.sync_coordinator.run_phase_44303", { try await runPhase(.complete) { () } })
      return (SyncResult(status: .complete, message: transferSummary.completionMessage), false)
    } catch SyncProtocolError.peerDrivesSync {
      await statusSink.emit(.complete)
      return (SyncResult.notifiedPeer(remoteDevice), false)
    } catch {
      let rerun = mayRerun && Self.rerunsAfterPeerSync(error)
      if !rerun { await statusSink.emit(.error) }
      return (SyncResult.failure(error), rerun)
    }
  }

  public func applyReceivedBundle(_ bundleURL: URL, manifest: BundleManifest, from remoteDevice: PairedDevice) async -> SyncResult {
    await withSyncLock { [self] in
      await applyReceivedBundleUnlocked(bundleURL, manifest: manifest, from: remoteDevice)
    }
  }

  /// Apply a passively-received bundle via a one-shot coordinator that never
  /// initiates transport operations. Shared by every platform's passive LAN
  /// `passiveBundleHandler` so the one-shot construction (and the
  /// `UnavailableSyncTransport` rationale) lives in one place.
  public static func applyPassiveBundle(
    repository: GitVaultRepository,
    draftState: DraftStateProvider,
    statusSink: SyncStatusSink,
    state: PersistentSyncState,
    bundleURL: URL,
    manifest: BundleManifest,
    from remoteDevice: PairedDevice
  ) async -> SyncResult {
    let coordinator = SyncCoordinator(
      repository: repository,
      transport: UnavailableSyncTransport(reason: "Passive LAN sync apply does not initiate transport operations."),
      draftState: draftState,
      statusSink: statusSink,
      state: state,
      writeSection: NoopRepoWriteLock()
    )
    return await coordinator.applyReceivedBundle(bundleURL, manifest: manifest, from: remoteDevice)
  }

  private func applyReceivedBundleUnlocked(_ bundleURL: URL, manifest: BundleManifest, from remoteDevice: PairedDevice) async -> SyncResult {
    do {
      var nextState = state
      var trackedDevice = nextState.pairedDevices[remoteDevice.id] ?? remoteDevice
      trackedDevice.lastSeenAt = Date()
      await statusSink.emit(.committing)
      try await draftState.ensureNoUnsavedDraftsOrCommitThem()
      try await repository.commitLocalChanges(deviceId: state.deviceId)
      let plan = try await passiveImportPlan(for: manifest, from: remoteDevice)

      await statusSink.emit(.importing)
      let imported = try await repository.importBundle(bundleURL, from: remoteDevice, expectedPlan: plan)
      try faultInjector?.check(.afterImport)
      await statusSink.emit(.merging)
      let conflicts = try await repository.mergeImportedDeviceBranch(imported.branch, from: mergePeer(remoteDevice, incomingHead: imported.headCommit))
      if !conflicts.isEmpty {
        try await recordConflicts(conflicts, from: remoteDevice)
        await statusSink.emit(.conflict)
        return SyncResult(status: .conflict, conflicts: conflicts, message: conflictMessage(conflicts))
      }
      try faultInjector?.check(.afterMergeBeforeFinalize)
      try await repository.finalizeImportedDeviceBranch(imported.branch, from: remoteDevice)
      await settleConflicts(from: remoteDevice)

      await statusSink.emit(.indexed)
      trackedDevice.lastReceivedHead = manifest.headCommit
      trackedDevice.lastSyncAt = Date()
      nextState.pairedDevices[remoteDevice.id] = trackedDevice
      try await repository.persistSyncState(nextState)
      state = nextState
      await statusSink.emit(.complete)
      let peerName = remoteDevice.displayName
      let shortHead = String(manifest.headCommit.prefix(12))
      let baseText = manifest.baseCommit.map { " from base \(String($0.prefix(12)))" } ?? " with no known base"
      return SyncResult(
        status: .complete,
        message: "Received and applied changes from \(peerName): branch \(manifest.branch), head \(shortHead)\(baseText); merge and index completed."
      )
    } catch {
      await statusSink.emit(.error)
      return SyncResult.failure(error)
    }
  }

  private func passiveImportPlan(for manifest: BundleManifest, from remoteDevice: PairedDevice) async throws -> SyncBundlePlan {
    let localHeads = try await repository.readLocalRefs()
    let remoteTrackingRef = GitRefPolicy.remoteTrackingBranch(deviceId: remoteDevice.id, branch: manifest.branch)
    let knownRemoteHead = localHeads.heads[remoteTrackingRef]
    if manifest.headCommit == knownRemoteHead {
      return SyncBundlePlan(branch: manifest.branch, baseCommit: manifest.baseCommit, headCommit: manifest.headCommit, commits: [])
    }
    if let baseCommit = manifest.baseCommit {
      guard try await repository.objectExists(commit: baseCommit) else {
        throw SyncProtocolError.invalidEnvelope
      }
      if let knownRemoteHead, try await !pushBase(baseCommit, fits: knownRemoteHead) {
        // The one overlap of two syncs: this device's own pull moved the tracked head after the
        // peer planned this push against the one before (OwnPullMoves). Anything else is security.
        guard let moved = OwnPullMoves.take(peerId: remoteDevice.id, trackingRef: remoteTrackingRef, tracked: knownRemoteHead, repoPath: repository.repoPath) else {
          throw SyncProtocolError.invalidEnvelope
        }
        if let before = moved.before, try await !pushBase(baseCommit, fits: before) {
          throw SyncProtocolError.invalidEnvelope
        }
        throw SyncProtocolError.pushBaseMoved
      }
    } else if knownRemoteHead != nil {
      throw SyncProtocolError.invalidEnvelope
    }
    return SyncBundlePlan(
      branch: manifest.branch,
      baseCommit: manifest.baseCommit,
      headCommit: manifest.headCommit,
      commits: [manifest.headCommit]
    )
  }

  /// A pushed base fits a tracked head when one of them is the other or its ancestor.
  private func pushBase(_ base: String, fits tracked: String) async throws -> Bool {
    if base == tracked { return true }
    let baseIsTrackedAncestor = try await repository.isAncestor(base, of: tracked)
    let trackedIsBaseAncestor = try await repository.isSyncBase(tracked, of: base)
    return baseIsTrackedAncestor || trackedIsBaseAncestor
  }

  private func withSyncLock(_ operation: () async -> SyncResult) async -> SyncResult {
    let lock = SyncLockManager(repoPath: repository.repoPath)
    do {
      switch try await lock.acquire(deviceId: state.deviceId) {
      case .acquired, .staleLockRecovered:
        break
      case .alreadyLocked(let record):
        await statusSink.emit(.error)
        return SyncResult(
          status: .error,
          message: record.map { "Another sync is already running for device \($0.deviceId). Last heartbeat \(SyncHeadSummary.iso8601String($0.heartbeatAt))." }
            ?? "Another sync is starting for this vault.",
          errorClass: .transient
        )
      }
    } catch {
      await statusSink.emit(.error)
      return SyncResult.failure(error)
    }

    let result = await operation()
    await lock.release()
    return result
  }

  /// Sweep outgoing bundles a crash left (`OutgoingBundles`): only residue, since a bundle a
  /// concurrent serve just staged (it holds no sync lock) is not ours to take. The
  /// journal/conflicts/nonces/inbox live one level up and are untouched.
  private func pruneOutgoingBundles() {
    OutgoingBundles.sweepResidue(repoPath: repository.repoPath)
  }

  /// The merge from `remoteDevice` stopped on `conflicts`: they are its open conflicts now. An
  /// entry of that device's an earlier merge recorded and this one no longer has was settled
  /// meanwhile (the peer resolved it, or both sides agree now) and is dropped, so the inbox
  /// never offers a stale side (and the merge commit never waits for it).
  private func recordConflicts(_ conflicts: [ConflictRecord], from remoteDevice: PairedDevice) async throws {
    let inbox = ConflictInboxManager(repoPath: repository.repoPath)
    var ids = Set<String>()
    for conflict in conflicts {
      let copyPath = try writeConflictCopy(conflict, from: remoteDevice)
      let id = "\(remoteDevice.id):\(conflict.id)"
      ids.insert(id)
      try await inbox.add(ConflictInboxEntry(
        id: id,
        objectPath: conflict.path,
        objectType: conflict.objectType,
        device: remoteDevice.displayName,
        pendingFields: conflict.field.map { [$0] } ?? [],
        conflictCopyPath: copyPath,
        lifecycle: .temporary
      ))
    }
    try await inbox.settle(syncConflictsFrom: remoteDevice.id, keeping: ids)
  }

  /// A clean merge from `remoteDevice` landed: none of its conflicts stands any more. Best
  /// effort: an unreadable inbox is left as it is (STORE-4) and reported when it is next read.
  private func settleConflicts(from remoteDevice: PairedDevice) async {
    _ = await SurfacedSyncFailure.optional("sync.sync_coordinator.settle_conflicts_53001", { try await ConflictInboxManager(repoPath: repository.repoPath).settle(syncConflictsFrom: remoteDevice.id, keeping: []) })
  }

  private func conflictMessage(_ conflicts: [ConflictRecord]) -> String {
    "Sync has \(conflicts.count) unresolved conflict\(conflicts.count == 1 ? "" : "s"). Open the conflict inbox to keep local, keep remote, or resolve manually."
  }

  private func writeConflictCopy(_ conflict: ConflictRecord, from remoteDevice: PairedDevice) throws -> String {
    let safeId = conflict.id
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: ":", with: "_")
    let relativePath = ".poutine/sync/conflicts/\(remoteDevice.id)_\(safeId).json"
    // A binary remote side's bytes are written beside the record (SY1). A record read back
    // from an earlier copy carries none: the bytes that copy wrote stay.
    for file in try ConflictCopyFiles.files(for: conflict, copyPath: relativePath) {
      let url = repository.repoPath.appendingPathComponent(file.path)
      try VaultRuntimeFolder.createDirectory(url.deletingLastPathComponent())
      try VaultFileAccess.replace(file.data, at: url)
    }
    return relativePath
  }
}
