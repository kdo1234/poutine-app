import Crypto
import Foundation

/// Why a device did not serve a bundle request it verified as its paired peer's (both transports,
/// `SyncBundleRequests.check`).
public enum SyncBundleRefusalReason: String, Codable, Equatable, Sendable {
  /// The requested base is not a commit this device's head descends from: its history was made
  /// again (restored or started over) after the requester last pulled from it. The requester then
  /// asks for the whole history and may only ask its user about it (SY6, `SyncCoordinator`).
  case unknownBase
  /// The requested head is not this device's head any more (it moved after the heads exchange).
  case staleHead
  /// A push refused at its manifest (`SyncBundleRequests.checkPush`): this device's user kept its
  /// own history over the pusher's ("Keep this device's", SY6). The pushed head is the one
  /// declined, or it moved on and every root the manifest names was already declined, or the
  /// manifest names no roots and that peer's history was already declined, so no part of it is
  /// taken until that user asks again.
  case declinedHistory

  /// W1: a head that moved is worth another round; a declined history waits on the user.
  public var syncErrorClass: SyncErrorClass {
    switch self {
    case .staleHead: .transient
    case .declinedHistory: .conflict
    case .unknownBase: .other
    }
  }
}

/// The serving device's answer to a request it will not serve: the request's nonce, so it answers
/// exactly that request, the reason, and the words its user would read.
public struct SyncBundleRefusalBody: Codable, Equatable, Sendable {
  public var requestNonce: Data
  public var reason: SyncBundleRefusalReason
  public var message: String

  public init(requestNonce: Data, reason: SyncBundleRefusalReason, message: String) {
    self.requestNonce = requestNonce
    self.reason = reason
    self.message = message
  }
}

/// A refusal, signed by the device that was asked.
public typealias SyncBundleRefusal = SignedSyncMessage<SyncBundleRefusalBody>

/// What the serving side's check throws: the refusal it signs back (`SyncBundleRequests.refusal`).
public struct SyncBundleRequestRefusal: LocalizedError, Equatable, Sendable, SyncErrorClassifying {
  public var syncErrorClass: SyncErrorClass { reason.syncErrorClass }

  public var reason: SyncBundleRefusalReason
  public var message: String

  public init(reason: SyncBundleRefusalReason, message: String) {
    self.reason = reason
    self.message = message
  }

  public var errorDescription: String? { message }
}

/// The requester's error for a refusal the peer signed: the peer's own reason, never a
/// connection failure.
public struct SyncBundleRefused: LocalizedError, Equatable, Sendable, SyncErrorClassifying {
  public var syncErrorClass: SyncErrorClass { reason.syncErrorClass }

  public var reason: SyncBundleRefusalReason
  public var message: String
  public var deviceName: String

  public init(reason: SyncBundleRefusalReason, message: String, deviceName: String) {
    self.reason = reason
    self.message = message
    self.deviceName = deviceName
  }

  public var errorDescription: String? {
    switch reason {
    case .declinedHistory: "\(deviceName) did not take this device's changes: \(message)"
    case .unknownBase, .staleHead: "\(deviceName) did not send its changes: \(message)"
    }
  }
}

/// The one bundle-request rule both transports (LAN and Bluetooth) serve by.
public enum SyncBundleRequests {
  /// The heads a device answers a peer's heads with, read under its repo write lock (SYNC-3,
  /// LAN-PULL-LOCK). A writer moves main and may move it back inside one hold (a resolution
  /// rejected after its commit resets main, a restore's undo, an erase's roll back): read under
  /// the lock, a head is never one such a writer is still moving. The hold is one ref read; the
  /// serve waits for a writer already inside the lock, and for nothing else.
  public static func servedHeads(from provider: SyncHeadProvider, under writeLock: RepoWriteLocking) async throws -> SyncHeadSummary {
    try await writeLock.withLock { try await provider.readLocalRefs() }
  }

  /// `check` against this device's plan for the requester's heads, that plan read under the repo
  /// write lock as `servedHeads` reads the heads. Only the ref read and the walk from it to the
  /// peer's base hold the lock; the check's ancestry reads and the bundle the caller builds next
  /// read commits by id, which no later ref move changes, so neither holds it. A serve never needs
  /// the plan's `historyRoots`, so it never walks them (`GitVaultRepository.pushPlan`).
  public static func check(_ plan: SyncBundlePlan, peerHeads: SyncHeadSummary, provider: SyncBundleProvider, under writeLock: RepoWriteLocking) async throws {
    let expected = try await writeLock.withLock { try await provider.commits(remoteNeeds: plan.branch, remoteHeads: peerHeads) }
    try await check(plan, expected: expected, provider: provider)
  }

  /// Throws the refusal for a verified request this device does not serve. `expected` is this
  /// device's plan for the requester's heads. The requested head must be this device's head for
  /// the branch: a bundle never goes beyond it. A base other than `expected`'s must be a commit
  /// that head descends from: the requester cannot know the closest base before it has the head,
  /// so it asks from the one it tracks, and a wider bundle from an older base is safe. A nil base
  /// is the whole history, which the requester asks for once its base was refused (`unknownBase`).
  public static func check(_ plan: SyncBundlePlan, expected: SyncBundlePlan, provider: SyncBundleProvider) async throws {
    guard plan.branch == expected.branch, plan.headCommit == expected.headCommit, plan.hasCommits else {
      throw SyncBundleRequestRefusal(
        reason: .staleHead,
        message: "it has changes newer than the ones this sync asked for (\(String(plan.headCommit.prefix(12))) is not its head \(String(expected.headCommit.prefix(12)))). Sync again."
      )
    }
    guard let base = plan.baseCommit, base != expected.baseCommit else { return }
    guard let repository = provider as? GitVaultRepository,
          try await repository.objectExists(commit: base),
          try await repository.isSyncBase(base, of: plan.headCommit) else {
      throw SyncBundleRequestRefusal(
        reason: .unknownBase,
        message: "its history no longer holds \(String(base.prefix(12))), the last of its changes this device has: its copy of the vault was restored or started over."
      )
    }
  }

  /// The one push rule both transports (LAN and Bluetooth) apply to a pushed manifest verified as
  /// the peer's, before any chunk of it is taken (32h, 32j, S39, SY6): when this device's user
  /// kept its own history over the pusher's, the push is refused if the pushed head is the one
  /// declined, or if it moved on and every root the manifest names was already declined, or if
  /// the manifest names no roots and that peer's history was already declined. Those roots are
  /// the sender's signed claim (a sender who names a new root is taken and asked at the merge; a
  /// pull of a moved head is still fetched once, `SyncCoordinator`). Nothing is taken until the
  /// user asks again.
  public static func checkPush(_ manifest: BundleManifest, provider: SyncBundleProvider?) throws {
    guard let repository = provider as? GitVaultRepository else { return }
    let repoPath = repository.repoPath
    let exact = try UnrelatedHistories.declined(id: manifest.fromDeviceId, head: manifest.headCommit, repoPath: repoPath)
    let moved = exact == nil
      ? try UnrelatedHistories.declined(id: manifest.fromDeviceId, roots: manifest.historyRoots, repoPath: repoPath)
      : nil
    guard exact != nil || moved != nil else { return }
    throw SyncBundleRequestRefusal(
      reason: .declinedHistory,
      message: "its user kept its own history instead of this device's, so it takes no changes from this device until its user asks again."
    )
  }

  /// The signed answer to `request` for `refusal`.
  public static func refusal(_ refusal: SyncBundleRequestRefusal, answering request: SyncBundleRequest, from localDeviceId: String, with privateKey: P256.Signing.PrivateKey) throws -> SyncBundleRefusal {
    try signed(refusal, answering: request.nonce, of: request.fromDeviceId, from: localDeviceId, with: privateKey)
  }

  /// The signed answer to the pushed `manifest` for `refusal` (`checkPush`).
  public static func refusal(_ refusal: SyncBundleRequestRefusal, answering manifest: BundleManifest, from localDeviceId: String, with privateKey: P256.Signing.PrivateKey) throws -> SyncBundleRefusal {
    try signed(refusal, answering: manifest.nonce, of: manifest.fromDeviceId, from: localDeviceId, with: privateKey)
  }

  private static func signed(_ refusal: SyncBundleRequestRefusal, answering nonce: Data, of requester: String, from localDeviceId: String, with privateKey: P256.Signing.PrivateKey) throws -> SyncBundleRefusal {
    try .signed(
      SyncBundleRefusalBody(requestNonce: nonce, reason: refusal.reason, message: refusal.message),
      from: localDeviceId, to: requester, with: privateKey
    )
  }

  /// The requester's reading of a refusal: `device` signed it for this device with a fresh nonce,
  /// and it answers `request`. Returns the error the receive throws; anything else is invalid.
  public static func refused(_ refusal: SyncBundleRefusal, answering request: SyncBundleRequest, from device: PairedDevice, to localDeviceId: String, nonceStore: SyncNonceStore) throws -> SyncBundleRefused {
    try refused(refusal, answering: request.nonce, from: device, to: localDeviceId, nonceStore: nonceStore)
  }

  /// The pusher's reading of a refusal of its pushed `manifest`, by the same checks.
  public static func refused(_ refusal: SyncBundleRefusal, answering manifest: BundleManifest, from device: PairedDevice, to localDeviceId: String, nonceStore: SyncNonceStore) throws -> SyncBundleRefused {
    try refused(refusal, answering: manifest.nonce, from: device, to: localDeviceId, nonceStore: nonceStore)
  }

  private static func refused(_ refusal: SyncBundleRefusal, answering nonce: Data, from device: PairedDevice, to localDeviceId: String, nonceStore: SyncNonceStore) throws -> SyncBundleRefused {
    let body = try refusal.verifiedBody(from: device, to: localDeviceId, nonceStore: nonceStore)
    guard body.requestNonce == nonce else { throw SyncProtocolError.invalidEnvelope }
    return SyncBundleRefused(reason: body.reason, message: body.message, deviceName: device.displayName)
  }
}
