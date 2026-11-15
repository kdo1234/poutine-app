import BackgroundTasks
import Foundation
import UIKit
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore
import PoutineLanApple
import PoutineCapture

/// The iOS process's one LAN sync runtime (`LanSyncRuntime` over `LanSyncEngine`) and the
/// process-level lifecycle around it: the BG task registration, the background catch-up
/// (BG tasks, silent push, arriving home), the foreground re-arm, this device's wake info,
/// and automatic sync: every engine drives its own syncs (connect, headsChanged, local commit;
/// like the Mac helper), so automatic sync is scheduled once per process however many
/// windows are open. Web views only set the switch (`setAutoSyncEnabled`) and get the events.
///
/// Every scene (iPad window) has its own Capacitor bridge and `PoutineLanSync` plugin
/// instance; they are thin bridges that call this runtime and subscribe to its events. No
/// bridge owns an engine, so two windows never start two listeners or Bonjour adverts for
/// one vault, and a background launch with no window uses the same engines.
public enum PoutineLanSyncRuntime {
  static let shared = LanSyncRuntime<LanSyncEngine>(environment: environment())

  private static let launch = OncePerProcess()
  private static let launchObservers = ProcessObserverTokens()
  /// Wake-on-LAN for paired peers that lack our latest commit and aren't reachable.
  private static let pendingWake = LanPendingPeerWake()
  private static let backgroundTasks = LanSyncBackgroundTaskRegistration { identifier in
    BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
      handleBackgroundTask(task)
    }
  }

  /// Once per process, from `application(_:didFinishLaunchingWithOptions:)`: iOS requires
  /// every BG task identifier to be registered before launch finishes (and only once), so it
  /// can't wait for a scene's bridge to load the plugin.
  public static func installAtLaunch() {
    launch.run {
      backgroundTasks.registerOnce()
      let center = NotificationCenter.default
      // Schedule background catch-up natively whenever the app leaves the foreground, and keep
      // a background-task window open while a commit made just before leaving is pushed.
      launchObservers.keep(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
        cancelAndSubmitBackgroundSync()
        MainActor.assumeIsolated { holdBackgroundWindowForAutoSync() }
      })
      // Re-arm LAN discovery when the app returns to the foreground. While the app is
      // suspended, iOS tears down the NWListener, the Bonjour advertisement, the browser and
      // all connections, and NONE of them restart on resume. willEnterForeground fires on
      // background→foreground only (not on first launch, nor on transient inactivity).
      launchObservers.keep(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { _ in
        Task {
          await shared.rearmAfterForeground()
          // Rediscovery takes a moment; then wake the pending peers still unreachable.
          try? await Task.sleep(nanoseconds: 3_000_000_000) // best-effort: a cancelled wait ends the pause
          wakePendingPeers(pendingWake.due(reachable: reachablePrimaryPeers()))
        }
      })
      // Peers that lack our latest commit and aren't on the LAN may be Macs asleep on Ethernet.
      _ = shared.events.subscribe { event in
        guard case let .engine(.pendingPeersChanged(deviceIds), vault) = event, vault.isPrimary else { return }
        wakePendingPeers(pendingWake.pendingChanged(deviceIds, reachable: reachablePrimaryPeers()))
      }
      // Stamp this iPhone's APNs token (registered after launch, possibly after the engines
      // started) into every engine's signed heads, so paired Macs learn it on the next sync.
      LocalWakeInfo.shared.observe { info in shared.setLocalWakeInfo(info) }
    }
  }

  // MARK: Automatic sync

  /// The longest a background-task window waits for automatic syncs after the app leaves
  /// the foreground (iOS grants about 30 s).
  static let backgroundPushWindowSeconds: TimeInterval = 25

  /// Leaving the foreground: a commit made just before (the engines' local-commit watch
  /// sees it within one poll) and every automatic sync in flight finish inside a
  /// `beginBackgroundTask` window instead of being suspended mid-exchange.
  @MainActor
  private static func holdBackgroundWindowForAutoSync() {
    guard shared.isStarted, shared.isAutoSyncEnabled else { return }
    let window = ExpiringUIBackgroundTask.begin("Poutine LAN auto-sync")
    Task {
      await shared.waitForAutoSyncToSettle(
        settle: LanSyncEngine.localCommitPollIntervalSeconds * 2, timeout: backgroundPushWindowSeconds
      )
      await window.end()
    }
  }

  private static func reachablePrimaryPeers() -> Set<String> {
    shared.primaryEngine?.reachablePeerIds() ?? []
  }

  /// One Wake-on-LAN round for each peer (a paired Mac answers by connecting, and the
  /// connect drives the sync); only while auto-sync is on.
  private static func wakePendingPeers(_ deviceIds: [String]) {
    guard !deviceIds.isEmpty, shared.isAutoSyncEnabled else { return }
    Task {
      for deviceId in deviceIds { _ = await wakeSleepingMac(deviceId) }
    }
  }

  // MARK: Background sync

  /// Cancel any pending request for our identifiers, then submit one — avoids piling up
  /// duplicate requests (which can throw tooManyPendingTaskRequests).
  static func cancelAndSubmitBackgroundSync() {
    let processing = LanSyncBackgroundTaskRegistration.processingTaskIdentifier
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: processing)
    let request = BGProcessingTaskRequest(identifier: processing)
    request.requiresNetworkConnectivity = true
    _ = SurfacedMobileFailure.optional("plugin.poutine_lan_sync_runtime.call_111", { try BGTaskScheduler.shared.submit(request) })
    let appRefresh = LanSyncBackgroundTaskRegistration.appRefreshTaskIdentifier
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: appRefresh)
    let refresh = BGAppRefreshTaskRequest(identifier: appRefresh)
    refresh.earliestBeginDate = Date(timeIntervalSinceNow: 5 * 60)
    _ = SurfacedMobileFailure.optional("plugin.poutine_lan_sync_runtime.call_116", { try BGTaskScheduler.shared.submit(refresh) })
  }

  private static func handleBackgroundTask(_ task: BGTask) {
    switch task {
    case let processing as BGProcessingTask:
      handleBackgroundSync(processing, discoveryWait: 3, perPeerTimeout: 25)
    case let refresh as BGAppRefreshTask:
      handleBackgroundSync(refresh, discoveryWait: 2, perPeerTimeout: 10)
    default:
      task.setTaskCompleted(success: false)
    }
  }

  private static func handleBackgroundSync(_ task: BGTask, discoveryWait: TimeInterval, perPeerTimeout: TimeInterval) {
    // Complete EXACTLY once — either the work finishes or iOS expires us — and always re-arm
    // the next run inside the same guard. Completing late (after expiration) or twice is what
    // iOS penalizes with reduced future scheduling, and reporting an expired run as success
    // misleads the scheduler.
    let once = CompletionOnce<Bool> { success in
      cancelAndSubmitBackgroundSync() // re-arm even on the expiration path
      task.setTaskCompleted(success: success)
    }
    let wake = task is BGProcessingTask // minutes of budget: room for a Wake-on-LAN round
    let work = Task {
      let ok = await runBackgroundCatchUp(
        trigger: wake ? "bg-processing" : "bg-app-refresh",
        discoveryWait: discoveryWait, perPeerTimeout: perPeerTimeout, wakeSleepingMacs: wake
      )
      // The vault's git remote too, when this process has its config (docs/shared-vaults-design.md).
      await PoutineRemoteSyncRuntime.shared.backgroundRound()
      // What the syncs changed is indexed before the task ends (no web view needed): a window
      // opened later reads it at once, with no rebuild (READ-6).
      await PoutineDeviceIndex.owner?.idle()
      once.call(ok && !Task.isCancelled)
    }
    task.expirationHandler = {
      work.cancel()
      once.call(false)
    }
  }

  /// The shared short background sync. Every peer's result (with the paths it changed) is
  /// published to every live bridge by the runtime. Returns false when nothing could run.
  static func runBackgroundCatchUp(
    trigger: String, discoveryWait: TimeInterval, perPeerTimeout: TimeInterval, wakeSleepingMacs: Bool = false
  ) async -> Bool {
    let wakeUnreachable: (@Sendable (String) async -> Void)? = wakeSleepingMacs
      ? { @Sendable deviceId in _ = await PoutineLanSyncRuntime.wakeSleepingMac(deviceId) }
      : nil
    do {
      let report = try await shared.runBackgroundCatchUp(
        trigger: trigger, discoveryWait: discoveryWait, perPeerTimeout: perPeerTimeout, wakeUnreachable: wakeUnreachable
      )
      PoutineLanWake.logger.info("lanwake.catch_up_finished", .safe([
        "trigger": .string(trigger), "paired": .int(report.pairedCount), "synced": .int(report.completions.count),
        "unfinished": .int(report.unfinishedDeviceIds.count),
      ]))
      return true
    } catch {
      PoutineLanWake.logger.exception("lanwake.catch_up_failed", error, .safe(["trigger": .string(trigger)]))
      return false
    }
  }

  // MARK: Wake-on-LAN (L2)

  /// Wake a paired Mac that sleeps on Ethernet: magic packets to the MAC addresses it shared
  /// over the authenticated channel, then ~20 s of rediscovery until it connects.
  static func wakeSleepingMac(_ deviceId: String, claimedBy client: LanSyncClientID? = nil) async -> WakeOnLanOutcome {
    guard let key = SurfacedMobileFailure.flattened("plugin.poutine_lan_sync_runtime.load_186", { try PairingTrustKeychainStore.load().devices[deviceId] }), !key.isRevoked,
          let macs = key.wake?.ethernetMACs, !macs.isEmpty else { return .noEthernetAddress }
    let engine: LanSyncEngine
    do { engine = try await shared.ensureStarted(claimedBy: client) } catch { return .sendFailed(SyncErrorDescription.describe(error)) }
    if engine.isPeerConnected(deviceId) { return .reachable(after: 0) }
    shared.publish(.progress(status: "Waking \(key.displayName(forDeviceId: deviceId)) with Wake-on-LAN…", deviceId: deviceId))
    let sender = WakeOnLanUDPSender()
    let waker = WakeOnLanWaker(
      send: { try sender.send($0) },
      isReachable: { engine.isPeerConnected(deviceId) },
      rediscover: { engine.reconnectPeers() }
    )
    return await waker.wake(macs: macs)
  }

  // MARK: Engines

  private static func environment() -> LanSyncRuntimeEnvironment<LanSyncEngine> {
    LanSyncRuntimeEnvironment(
      primaryRepoPath: {
        // Background wakes (arriving home, silent push, BG tasks) can run before any web view
        // bootstrapped the vault runtime; bootstrap it here instead of failing.
        let runtime = try await MobileRuntimeStore.shared.bootstrappedRuntime()
        return MountedVaultRegistry<MobileMountedVault>.canonicalPath(runtime.repository.repoPath)
      },
      makePrimaryEngine: { canonicalPath, onEvent in
        let store = MobileRuntimeStore.shared
        let rid = await store.repoId
        let did = await store.deviceId
        let dn = await store.deviceName
        let runtime = try await store.bootstrappedRuntime()
        let repoPath = runtime.repository.repoPath
        // The primary switched again between asking for its root and building its engine.
        guard MountedVaultRegistry<MobileMountedVault>.canonicalPath(repoPath) == canonicalPath else { throw CancellationError() }
        let engine = makeEngine(
          deviceId: did, repoId: rid, deviceName: dn,
          // Durable vault identity from the vault's settings/settings.yaml (stamped by the TS
          // layer); nil for an unstamped vault, which never refuses on identity.
          vaultId: VaultIdentity.readVaultId(vaultRoot: repoPath),
          vaultRoot: repoPath,
          repository: runtime.repository, draftState: runtime.draftState,
          // The engine drives its own syncs (connect, headsChanged, local commit), once per
          // process; no web view initiates an automatic sync.
          drivesBackgroundSync: true,
          bonjourInstanceScope: nil,
          onEvent: onEvent
        )
        engine.setLocalWakeInfo(LocalWakeInfo.shared.current)
        return engine
      },
      makeMountedEngine: { path, onEvent in
        guard let vault = MobileMountedVaults.registry.context(for: path) else { throw MountedVaultRegistryError.notMounted(path) }
        let store = MobileRuntimeStore.shared
        let rid = await store.repoId
        let did = await store.deviceId
        let dn = await store.deviceName
        // Mounted vaults share the protocol repoId: only a stamped vault id keeps them apart.
        let localVaultId = try LanSyncVaultScope.mountedEngineVaultId(VaultIdentity.readVaultId(vaultRoot: vault.root), root: vault.root.path)
        let engine = makeEngine(
          deviceId: did, repoId: rid, deviceName: dn,
          vaultId: localVaultId,
          vaultRoot: vault.root,
          repository: vault.repository, draftState: vault.draftState,
          // A mounted vault drives its own background sync, like the primary.
          drivesBackgroundSync: true,
          // Its own Bonjour instance, distinct from the primary engine's.
          bonjourInstanceScope: localVaultId,
          onEvent: onEvent
        )
        engine.setLocalWakeInfo(LocalWakeInfo.shared.current)
        return engine
      },
      vaultTag: { path in
        let root = MobileMountedVaults.registry.context(for: path)?.root ?? URL(fileURLWithPath: path)
        return LanSyncVaultTag(repoPath: root.path, vaultId: VaultIdentity.readVaultId(vaultRoot: root))
      },
      activePairedDevices: { try PairingTrustKeychainStore.load().activePairedDevices },
      // The switch lives in the primary vault's app settings (one per device).
      persistedAutoSyncEnabled: { LanAutoSyncSetting.isEnabled(vaultRoot: MobileRuntimeStore.shared.currentVaultRoot) }
    )
  }

  /// One LAN engine for one vault (the primary or a mounted one): this device's identity and
  /// Keychain keys, the shared pairing trust store and per-pair frame encryption. The only
  /// place an iOS engine is built, so the primary and mounted vaults can't drift.
  private static func makeEngine(
    deviceId: String, repoId: String, deviceName: String,
    vaultId: String?, vaultRoot: URL,
    repository: GitVaultRepository, draftState: DraftStateProvider,
    drivesBackgroundSync: Bool, bonjourInstanceScope: String?,
    onEvent: @escaping @Sendable (LanSyncEngineEvent) -> Void
  ) -> LanSyncEngine {
    VaultIdentity.installRuntime(PoutineMobileJSRuntime.factory)
    let pairedPeersSync: @Sendable () -> [PairedDevice] = { (SurfacedMobileFailure.optional("plugin.poutine_lan_sync_runtime.load_278", { try PairingTrustKeychainStore.load() }))?.activePairedDevices ?? [] }
    return LanSyncEngine(
      localDeviceId: deviceId,
      localRepoId: repoId,
      localVaultId: vaultId,
      deviceName: deviceName,
      port: 0,
      repository: repository,
      // The app is the only process writing git here, but its sync, saves and conflict
      // resolutions still interleave across awaits: each takes the vault's write queue in
      // exclusive mode, which also holds the in-process repo write lock (STORE-9, SYNC-3).
      writeLock: VaultWriteQueueRepoLock(repoPath: vaultRoot, reason: .sync),
      draftState: draftState,
      trustStore: PairingTrustKeychainStore.manager,
      pairedPeersSync: pairedPeersSync,
      signingPrivateKeyProvider: { try PoutineSecurityPlugin.loadSigningPrivateKey() },
      keyAgreementPrivateKeyProvider: { try PoutineSecurityPlugin.loadOrCreateAgreementPrivateKey() },
      trustStoreSync: { try PairingTrustKeychainStore.load() },
      // Session encryption (LanFrameSecurity): every LAN sync frame sealed with ChaChaPoly
      // under the per-pair key derived from the pairing key-agreement keys.
      sessionSecurity: LanSessionSecurity.frameEncryptionEnabled ? LanTcpSyncTransport.SessionSecurity(
        localAgreementPrivateKey: { try PoutineSecurityPlugin.loadOrCreateAgreementPrivateKey() },
        pairedPeers: pairedPeersSync
      ) : nil,
      loadSyncState: { MobilePersistentSyncState.load(repoPath: vaultRoot, repoId: repoId, deviceId: deviceId) },
      drivesBackgroundSync: drivesBackgroundSync,
      // No automatic sync into unresolved conflicts of this vault (the user resolves first;
      // an explicit "Sync now" still runs).
      autoSyncAllowed: { ((await SurfacedMobileFailure.optional("plugin.poutine_lan_sync_runtime.call_306", { try await ConflictInboxManager(repoPath: vaultRoot).list() })) ?? []).isEmpty },
      bonjourInstanceScope: bonjourInstanceScope,
      onEvent: onEvent
    )
  }
}
