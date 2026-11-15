import Foundation
import PoutineSyncCore
import PoutineLanApple

public struct EmptyMobileDraftStateProvider: DraftStateProvider {
  public init() {}
  public func ensureNoUnsavedDraftsOrCommitThem() async throws {}
}

public enum MobilePersistentSyncState {
  // Persistence is shared with macOS in PoutineGitCore.
  public static func load(repoPath: URL, repoId: String, deviceId: String) -> PersistentSyncState {
    PoutineSyncStatePersistence.load(repoPath: repoPath, repoId: repoId, deviceId: deviceId)
  }
}

public actor RecordingMobileStatusSink: SyncStatusSink {
  public private(set) var statuses: [SyncStatus] = []

  public init() {}

  public func emit(_ status: SyncStatus) async {
    statuses.append(status)
  }
}

private struct PassivePeerStatusSink: SyncStatusSink {
  var base: SyncStatusSink
  var remoteDevice: PairedDevice
  var callback: (@Sendable (SyncStatus, PairedDevice) async -> Void)?

  func emit(_ status: SyncStatus) async {
    await base.emit(status)
    await callback?(status, remoteDevice)
  }
}

public struct PoutineMobileRuntime: Sendable {
  public var repository: GitVaultRepository
  public var transport: SyncTransport
  public var modelRunner: MobileModelRuntimeAdapter
  public var draftState: DraftStateProvider
  public var statusSink: SyncStatusSink
  public var bootstrapper: MobileVaultBootstrapper

  public init(
    repository: GitVaultRepository,
    transport: SyncTransport,
    modelRunner: MobileModelRuntimeAdapter,
    draftState: DraftStateProvider,
    statusSink: SyncStatusSink,
    bootstrapper: MobileVaultBootstrapper
  ) {
    self.repository = repository
    self.transport = transport
    self.modelRunner = modelRunner
    self.draftState = draftState
    self.statusSink = statusSink
    self.bootstrapper = bootstrapper
  }
}

/// One vault mounted beside the primary vault on iOS (see PoutineMobileRuntimeFactory.makeMountedVault).
public struct MobileMountedVault: Sendable {
  public var root: URL
  public var repository: GitVaultRepository
  public var draftState: DraftStateProvider
  public var bootstrapper: MobileVaultBootstrapper

  public init(root: URL, repository: GitVaultRepository, draftState: DraftStateProvider, bootstrapper: MobileVaultBootstrapper) {
    self.root = root
    self.repository = repository
    self.draftState = draftState
    self.bootstrapper = bootstrapper
  }
}

public enum PoutineMobileRuntimeFactory {

  public static func makeRuntime(
    repoPath: URL,
    repoId: String,
    deviceId: String,
    deviceName: String = "",
    libgit2Driver: LibGit2RepositoryDriver = BundledLibGit2RepositoryDriver(),
    modelRunner: MobileModelRuntimeAdapter = MLXRuntimeAdapter(),
    statusSink: SyncStatusSink = RecordingMobileStatusSink(),
    passiveStatusSink: (@Sendable (SyncStatus, PairedDevice) async -> Void)? = nil,
    passiveResultSink: (@Sendable (SyncResult, PairedDevice) async -> Void)? = nil,
    unpairNoticeHandler: SyncUnpairNoticeHandler? = nil,
    /// Told (claimed sender id, why) when a signed Bluetooth unpair notice was refused and the pairing stands.
    unpairNoticeRefusedSink: (@Sendable (String, String) -> Void)? = nil,
    pairedPeerProvider: SyncPairedPeerProvider? = nil,
    signingPrivateKeyProvider: @escaping @Sendable () throws -> P256.Signing.PrivateKey = {
      throw SyncProtocolError.unavailable
    },
    keyAgreementPrivateKeyProvider: @escaping @Sendable () throws -> P256.KeyAgreement.PrivateKey = {
      throw SyncProtocolError.unavailable
    }
  ) -> PoutineMobileRuntime {
    PoutineMobileJSRuntime.install()
    let repository = LibGit2VaultRepository(
      repoPath: repoPath,
      repoId: repoId,
      deviceId: deviceId,
      deviceName: deviceName,
      driver: libgit2Driver,
      conflictResolver: StructuredPoutineGitConflictResolver(),
      deletionHold: MobileVaultDeletionHold.appHold(repoPath: repoPath)
    )
    let draftState = EmptyMobileDraftStateProvider()
    // Jobs of the vault's write queue (STORE-9), which hold the in-process repo write lock
    // like every iOS git writer (SYNC-3).
    let writeQueue = VaultWriteQueue.forVault(repoPath)
    let passiveLocalChangePreflight: SyncPassiveLocalChangePreflight = {
      try await draftState.ensureNoUnsavedDraftsOrCommitThem()
      try await writeQueue.commit { try await repository.commitLocalChanges(deviceId: deviceId) }
    }
    let passiveBundleHandler: SyncPassiveBundleHandler = { bundleURL, manifest, remoteDevice in
      let peerStatusSink = PassivePeerStatusSink(base: statusSink, remoteDevice: remoteDevice, callback: passiveStatusSink)
      let coordinator = SyncCoordinator(
        repository: repository,
        transport: UnavailableSyncTransport(reason: "Passive sync apply does not initiate Bluetooth transport operations."),
        draftState: draftState,
        statusSink: peerStatusSink,
        state: MobilePersistentSyncState.load(repoPath: repoPath, repoId: repoId, deviceId: deviceId),
        writeSection: NoopRepoWriteLock()
      )
      let result = await writeQueue.exclusive(.sync) { await coordinator.applyReceivedBundle(bundleURL, manifest: manifest, from: remoteDevice) }
      await passiveResultSink?(result, remoteDevice)
      return result
    }
    let bundleDirectory = repoPath
      .appendingPathComponent(".poutine", isDirectory: true)
      .appendingPathComponent("sync", isDirectory: true)
      .appendingPathComponent("incoming-bundles", isDirectory: true)
#if targetEnvironment(simulator)
    let transport = UnavailableSyncTransport(reason: "Bluetooth sync is unavailable in the iOS Simulator. Test Bluetooth sync on a real device.")
#else
    let transport = CoreBluetoothSyncTransport(
      bundleDirectory: bundleDirectory,
      // .poutine/sync/nonces.json, beside the incoming bundles.
      nonceStore: SyncNonceStore(fileURL: bundleDirectory.deletingLastPathComponent().appendingPathComponent("nonces.json")),
      localRepoId: repoId,
      localDeviceId: deviceId,
      headProvider: repository,
      bundleProvider: repository,
      pairedPeerProvider: pairedPeerProvider,
      passiveLocalChangePreflight: passiveLocalChangePreflight,
      // The serve reads heads and plans a pull as an exclusive job of the write queue, so never
      // a head a save, sync or roll back on this device is still moving (SYNC-3, BT-PULL-LOCK).
      writeLock: writeQueue.repoWriteLock(.sync),
      passiveBundleHandler: passiveBundleHandler,
      unpairNoticeHandler: unpairNoticeHandler,
      signingPrivateKeyProvider: signingPrivateKeyProvider,
      keyAgreementPrivateKeyProvider: keyAgreementPrivateKeyProvider
    )
    if let unpairNoticeRefusedSink {
      transport.eventSink = { kind, claimedSender, message in
        if kind == .unpairNoticeRefused { unpairNoticeRefusedSink(claimedSender ?? "", message ?? "") }
      }
    }
#endif
    return PoutineMobileRuntime(
      repository: repository,
      transport: transport,
      modelRunner: modelRunner,
      draftState: draftState,
      statusSink: statusSink,
      bootstrapper: MobileVaultBootstrapper(
        fileSystem: SandboxedMobileVaultFileSystemAdapter(vaultRoot: repoPath),
        gitDriver: libgit2Driver
      )
    )
  }

  /// A vault mounted beside the primary one (multi-vault runtime): its own git
  /// repository and bootstrapper — no Bluetooth transport, no model runner. Its LAN
  /// engine is built by PoutineLanSyncPlugin.addRepo from these.
  public static func makeMountedVault(
    repoPath: URL,
    repoId: String,
    deviceId: String,
    deviceName: String = "",
    libgit2Driver: LibGit2RepositoryDriver = BundledLibGit2RepositoryDriver()
  ) -> MobileMountedVault {
    PoutineMobileJSRuntime.install()
    let repository = LibGit2VaultRepository(
      repoPath: repoPath,
      repoId: repoId,
      deviceId: deviceId,
      deviceName: deviceName,
      driver: libgit2Driver,
      conflictResolver: StructuredPoutineGitConflictResolver(),
      deletionHold: MobileVaultDeletionHold.appHold(repoPath: repoPath)
    )
    return MobileMountedVault(
      root: repoPath,
      repository: repository,
      draftState: EmptyMobileDraftStateProvider(),
      bootstrapper: MobileVaultBootstrapper(
        fileSystem: SandboxedMobileVaultFileSystemAdapter(vaultRoot: repoPath),
        gitDriver: libgit2Driver
      )
    )
  }
}
