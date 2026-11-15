import Foundation
import Synchronization
import PoutineCapture
@preconcurrency import PoutineSyncCore
import PoutineLanApple

/// What the per-process LAN runtime needs from an engine: `LanSyncEngine` on device, fakes in tests.
public protocol LanSyncRuntimeEngine: AnyObject, Sendable {
  func ensureStarted() async throws
  func restart() async throws
  func startDiscovery() async throws
  func stop()
  func reachablePeerIds() -> Set<String>
  func setLocalDeviceName(_ name: String)
  func setLocalWakeInfo(_ info: DeviceWakeInfo?)
  /// Publish the advertisement again now (a revoke or forget rotated the tag key).
  func refreshAdvertisement()
  /// The user's auto-sync switch: off stops every sync the engine would start by itself.
  func setAutoSyncEnabled(_ enabled: Bool)
  /// A sync the engine drives itself (connect, headsChanged, local commit) is running.
  var isBackgroundSyncInFlight: Bool { get }
  func sync(with device: PairedDevice) async throws -> (result: SyncResult, changedPaths: [SyncChangedPath]?)
  /// The user chose Join on a `vault_join` needs_consent (J4-1) for `deviceId`. Every engine
  /// implements it: a default that did nothing would look like an accepted join that never
  /// happened, so an engine without the vault join rule must refuse instead.
  func allowVaultJoin(deviceId: String)
}

extension LanSyncEngine: LanSyncRuntimeEngine {}

/// One bridge (a scene's `PoutineLanSync` plugin instance) talking to the runtime.
public typealias LanSyncClientID = UUID

/// The vault an event or result belongs to: its root and id, for the primary vault too (the
/// primary can change while a sync runs, so "untagged = the primary" would let the old vault's
/// result land on the new one). `isPrimary`: the primary engine's vault when it was built.
public struct LanSyncVaultTag: Sendable, Equatable {
  public let repoPath: String
  public let vaultId: String?
  public let isPrimary: Bool

  public init(repoPath: String, vaultId: String?, isPrimary: Bool = false) {
    self.repoPath = repoPath
    self.vaultId = vaultId
    self.isPrimary = isPrimary
  }

  func primary() -> LanSyncVaultTag { LanSyncVaultTag(repoPath: repoPath, vaultId: vaultId, isPrimary: true) }
}

/// Which vault a LAN engine may sync. Every vault on this device advertises the one protocol
/// `repoId` (a peer accepts only that id), so the repo id tells no two vaults apart: the vault
/// gate is the stamped `vaultId`. The primary may run unstamped (a new device joins the paired
/// vault by adopting its id), but a vault mounted beside it never: an unstamped mounted vault
/// would pass the repoId gate and adopt, or pull, whatever vault a peer offers.
public enum LanSyncVaultScope {
  public struct UnstampedMountedVault: Error, LocalizedError, Equatable {
    public let root: String
    public var errorDescription: String? { "\(root) has no vault id yet: open it once before it syncs." }
  }

  /// The id a mounted vault's engine syncs under, or the refusal.
  public static func mountedEngineVaultId(_ vaultId: String?, root: String) throws -> String {
    guard let vaultId, !vaultId.isEmpty else { throw UnstampedMountedVault(root: root) }
    return vaultId
  }
}

/// One finished sync with one peer: what it changed, for which vault, and who asked for it
/// (`initiator` nil = a background catch-up no bridge started).
public struct LanSyncCompletion: Sendable {
  public let deviceId: String
  public let deviceName: String
  public let result: SyncResult
  /// The paths the sync changed: [] ⇒ nothing; nil ⇒ the engine couldn't say.
  public let changedPaths: [SyncChangedPath]?
  public let vault: LanSyncVaultTag
  public let initiator: LanSyncClientID?
}

public extension LanSyncCompletion {
  /// The `syncCompleted` payload (PoutineLanSync.json) for the bridge `clientId`: a completion
  /// that bridge did not ask for (another window's, or a background catch-up's) is passive.
  func eventData(for clientId: LanSyncClientID) -> [String: Any] {
    var data: [String: Any] = [
      "status": result.status.rawValue,
      "conflicts": result.conflicts.count,
      "deviceId": deviceId,
      "deviceName": deviceName,
      "message": result.message ?? "Sync complete.",
    ]
    // Scoped reindex hint: [] ⇒ nothing changed (skip), [paths] ⇒ reindex those.
    // JS treats a missing key as malformed sync completion data.
    if let changedPaths {
      data["changedPaths"] = changedPaths.map { ["path": $0.path, "status": $0.status] }
    }
    if let errorClass = result.failureClass { data["errorClass"] = errorClass.rawValue }
    if initiator != clientId { data["passive"] = true }
    if result.headsOnly { data["headsOnly"] = true }
    data["repoPath"] = vault.repoPath
    if let vaultId = vault.vaultId { data["vaultId"] = vaultId }
    return data
  }
}

/// A background catch-up (BG task, silent push, arriving home): every peer it synced.
public struct LanBackgroundCatchUpReport: Sendable {
  public let trigger: String
  public let pairedCount: Int
  public let completions: [LanSyncCompletion]
  /// Peers whose sync threw or ran past its time budget.
  public let unfinishedDeviceIds: [String]
}

/// Everything the runtime tells its bridges. Each live bridge receives every event.
public enum LanSyncRuntimeEvent: Sendable {
  /// A broadcast event of one of the engines (discovery is reported by the primary only).
  case engine(LanSyncEngineEvent, vault: LanSyncVaultTag)
  /// A command-path status line (re-arm, re-scan, pairing, wake).
  case progress(status: String, deviceId: String?)
  /// `errorClass`: the failure's class (W1), sent as the event's `errorClass`. `advertiseFailure`:
  /// advertising this device for pairing failed, which ends the pairing session it was opening.
  case transportError(message: String, errorClass: SyncErrorClass, advertiseFailure: Bool = false)
  /// An active sync finished, whether a bridge asked for it or a background catch-up ran it.
  case syncCompleted(LanSyncCompletion)
  case backgroundCatchUpFinished(LanBackgroundCatchUpReport)
}

public extension LanSyncRuntimeEvent {
  /// The `syncTransportError` payload (PoutineLanSync.json) of a `transportError`.
  static func transportErrorData(message: String, errorClass: SyncErrorClass, advertiseFailure: Bool) -> [String: Any] {
    var data: [String: Any] = ["message": message, "errorClass": errorClass.rawValue]
    if advertiseFailure { data["advertiseFailure"] = true }
    return data
  }
}

/// What a failed "show pairing code" reports (the plugin's advertisePairing catch): the
/// message the call rejects with, and the marked pairing transport error the renderer reads to
/// end its pairing session (SYNC-CLASS-2), so pairing is offered again instead of left waiting.
public struct PairingAdvertiseFailure: Sendable {
  public let rejectMessage: String
  public let event: LanSyncRuntimeEvent

  public init(error: Error) {
    let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    rejectMessage = message
    event = .transportError(message: "Show pairing code failed: \(message)", errorClass: .pairing, advertiseFailure: true)
  }
}

/// How the runtime builds engines and reads pairing trust (the iOS plugins module supplies
/// the real ones: `MobileRuntimeStore`, the Keychain trust store, `MobileMountedVaults`).
public struct LanSyncRuntimeEnvironment<Engine: LanSyncRuntimeEngine>: Sendable {
  public typealias EventSink = @Sendable (LanSyncEngineEvent) -> Void
  /// The primary vault's canonical root now (bootstrapping it when needed).
  public var primaryRepoPath: @Sendable () async throws -> String
  /// The primary engine, for the vault at `canonicalPath` (`primaryRepoPath`'s answer).
  public var makePrimaryEngine: @Sendable (_ canonicalPath: String, _ onEvent: @escaping EventSink) async throws -> Engine
  /// The engine of a vault mounted beside the primary, by canonical root.
  public var makeMountedEngine: @Sendable (_ canonicalPath: String, _ onEvent: @escaping EventSink) async throws -> Engine
  public var vaultTag: @Sendable (_ canonicalPath: String) -> LanSyncVaultTag
  /// Paired, non-revoked peers.
  public var activePairedDevices: @Sendable () throws -> [PairedDevice]
  /// The persisted auto-sync switch, read when the first engine is built — before any web
  /// view has said (a background launch has none).
  public var persistedAutoSyncEnabled: @Sendable () -> Bool
  public var sleep: @Sendable (_ seconds: TimeInterval) async -> Void

  public init(
    primaryRepoPath: @escaping @Sendable () async throws -> String,
    makePrimaryEngine: @escaping @Sendable (_ canonicalPath: String, _ onEvent: @escaping EventSink) async throws -> Engine,
    makeMountedEngine: @escaping @Sendable (_ canonicalPath: String, _ onEvent: @escaping EventSink) async throws -> Engine,
    vaultTag: @escaping @Sendable (_ canonicalPath: String) -> LanSyncVaultTag,
    activePairedDevices: @escaping @Sendable () throws -> [PairedDevice],
    persistedAutoSyncEnabled: @escaping @Sendable () -> Bool = { true },
    sleep: @escaping @Sendable (_ seconds: TimeInterval) async -> Void = { seconds in
      try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
    }
  ) {
    self.primaryRepoPath = primaryRepoPath
    self.makePrimaryEngine = makePrimaryEngine
    self.makeMountedEngine = makeMountedEngine
    self.vaultTag = vaultTag
    self.activePairedDevices = activePairedDevices
    self.persistedAutoSyncEnabled = persistedAutoSyncEnabled
    self.sleep = sleep
  }
}

/// The ONE owner of this process's LAN sync engines, whatever number of scenes (each with
/// its own Capacitor bridge and `PoutineLanSync` plugin instance) is connected, and also when
/// none is (a background launch for a BG task, a silent push, arriving home).
///
/// - One primary engine (one listener, one Bonjour advertisement) and one engine per
///   mounted vault, built once and shared; concurrent starts from two bridges share one start.
/// - Every engine event and every sync result goes to `events`, which every live bridge
///   subscribes to; results are tagged with the vault and the bridge that asked.
/// - Bridges claim what they use: the transport stops only when no bridge still claims it,
///   and a mounted vault's engine stops when the last bridge that added it removes it or goes away.
/// - Automatic sync is scheduled here, once per process: every engine drives its own syncs
///   (connect, headsChanged, local commit) under one auto-sync switch, which any bridge may
///   set (`setAutoSyncEnabled`); web views never initiate an automatic sync.
public final class LanSyncRuntime<Engine: LanSyncRuntimeEngine>: Sendable {
  private struct State: Sendable {
    var primary: Engine?
    /// The vault the primary engine was built for (canonical root).
    var primaryPath: String?
    /// Bumped when the primary vault changes: a primary start begun before that is discarded.
    var primaryGeneration = 0
    var started = false
    var startingPrimary: Task<Engine, Error>?
    /// Bumped by every stop and per vault by its removal: a mounted engine whose start began
    /// before is stopped instead of kept.
    var transportEpoch = 0
    var repoEpochs: [String: Int] = [:]
    var transportClients: Set<LanSyncClientID> = []
    /// Mounted vaults with their claiming bridges, in the order they were first added.
    var repoOrder: [String] = []
    var repoClaims: [String: Set<LanSyncClientID>] = [:]
    var repoEngines: [String: Engine] = [:]
    var startingRepos: [String: Task<Engine, Error>] = [:]
    /// The auto-sync switch as a bridge last set it; nil = the persisted setting.
    var autoSync: Bool?
  }

  public let events = NativeEventFanout<LanSyncRuntimeEvent>()

  private let environment: LanSyncRuntimeEnvironment<Engine>
  private let state = Mutex(State())

  public init(environment: LanSyncRuntimeEnvironment<Engine>) {
    self.environment = environment
  }

  // MARK: State

  public var isStarted: Bool { locked { $0.started } }

  /// The running primary engine, if started.
  public var primaryEngine: Engine? { locked { $0.started ? $0.primary : nil } }

  /// Every built engine: the primary first, then the mounted vaults'.
  public var allEngines: [Engine] {
    locked { s in [s.primary].compactMap { $0 } + s.repoOrder.compactMap { s.repoEngines[$0] } + unorderedRepoEngines(s) }
  }

  public var mountedRepoPaths: [String] { locked { $0.repoOrder } }

  public func publish(_ event: LanSyncRuntimeEvent) { events.publish(event) }

  // MARK: Automatic sync

  /// The process's auto-sync switch (what the engines apply).
  public var isAutoSyncEnabled: Bool {
    if let value = locked({ $0.autoSync }) { return value }
    return environment.persistedAutoSyncEnabled()
  }

  /// The user flipped the auto-sync switch (in any window): every engine, now and later, follows.
  public func setAutoSyncEnabled(_ enabled: Bool) {
    locked { $0.autoSync = enabled }
    allEngines.forEach { $0.setAutoSyncEnabled(enabled) }
  }

  /// True while any engine runs a sync it drove itself.
  public var isAutoSyncInFlight: Bool { allEngines.contains { $0.isBackgroundSyncInFlight } }

  /// The app is leaving the foreground: give a commit made just before it (which an engine's
  /// local-commit watch notices within `settle` seconds) and every sync already in flight up
  /// to `timeout` seconds to finish. True when everything settled in time.
  @discardableResult
  public func waitForAutoSyncToSettle(settle: TimeInterval, timeout: TimeInterval, pollInterval: TimeInterval = 0.2) async -> Bool {
    guard isStarted else { return true }
    await environment.sleep(settle)
    var waited = settle
    while isAutoSyncInFlight {
      if waited >= timeout || Task.isCancelled { return false }
      await environment.sleep(pollInterval)
      waited += pollInterval
    }
    return true
  }

  // MARK: Transport

  /// An engine already running, or the one start every caller joins.
  private enum EngineStart {
    case running(Engine)
    case starting(Task<Engine, Error>)
  }

  /// Build (once per process) and start the primary engine, then the mounted vaults' engines.
  /// `client` claims the transport until it calls `stopTransport` or is released; background
  /// work passes nil (it never stops the transport a bridge uses).
  @discardableResult
  public func ensureStarted(claimedBy client: LanSyncClientID?) async throws -> Engine {
    let joined: EngineStart = locked { s in
      if let client { s.transportClients.insert(client) }
      if s.started, let primary = s.primary { return .running(primary) }
      if let startingPrimary = s.startingPrimary { return .starting(startingPrimary) }
      let task = Task { try await self.startPrimary() }
      s.startingPrimary = task
      return .starting(task)
    }
    switch joined {
    case let .running(running):
      publish(.progress(status: "LAN transport already running; reusing the open listener and peer browser.", deviceId: nil))
      return running
    case let .starting(task):
      return try await task.value
    }
  }

  private func startPrimary() async throws -> Engine {
    let generation = locked { $0.primaryGeneration }
    do {
      let engine: Engine
      if let existing = locked({ $0.primary }) {
        engine = existing
      } else {
        let path = try await environment.primaryRepoPath()
        let environment = environment
        // Every event is tagged with the vault this engine syncs (its id read when it is sent:
        // the web layer stamps an unstamped vault later).
        let built = try await environment.makePrimaryEngine(path) { [weak self] event in
          self?.publish(.engine(event, vault: environment.vaultTag(path).primary()))
        }
        built.setAutoSyncEnabled(isAutoSyncEnabled)
        let duplicate: Engine?? = locked { s in
          guard s.primaryGeneration == generation else { return .none }
          s.primary = built
          s.primaryPath = path
          // The new primary was mounted beside the old one: one engine per vault.
          return .some(dropRepo(path, from: &s))
        }
        guard let duplicate else {
          built.stop()
          throw CancellationError()
        }
        duplicate?.stop()
        engine = built
      }
      try await engine.ensureStarted()
      let paths = locked { s -> [String]? in
        if s.primaryGeneration == generation { s.startingPrimary = nil }
        // A stop (or a primary switch) that landed while this start was in flight dropped the
        // engine: stay stopped.
        guard s.primary === engine, s.primaryGeneration == generation else { return nil }
        s.started = true
        return s.repoOrder
      }
      guard let paths else {
        engine.stop()
        throw CancellationError()
      }
      // Bring up the engines of the vaults mounted beside the primary one.
      for path in paths { _ = await SurfacedMobileFailure.optional("mobile.lan_sync_runtime.ensure_repo_engine", { try await ensureRepoEngine(path) })}
      return engine
    } catch {
      locked { s in if s.primaryGeneration == generation { s.startingPrimary = nil } }
      throw error
    }
  }

  /// The tag of `engine`'s vault while it is still the primary engine (nil once a switch or a
  /// stop replaced it).
  private func primaryTag(of engine: Engine) -> LanSyncVaultTag? {
    locked { $0.primary === engine ? $0.primaryPath : nil }.map { environment.vaultTag($0).primary() }
  }

  /// The user opened another vault as the primary (in any window): the old vault's engine stops
  /// (its listener, advert and syncs end with it) and, when the transport ran or was starting, a
  /// new primary engine starts for the new vault. Its events and results carry the new vault's
  /// tag; anything the old engine still reports carries the old one's.
  public func primaryVaultChanged() async {
    let (old, wasRunning) = locked { s -> (Engine?, Bool) in
      let old = s.primary
      let running = s.started || s.startingPrimary != nil
      s.primary = nil
      s.primaryPath = nil
      s.started = false
      s.startingPrimary = nil
      s.primaryGeneration += 1
      return (old, running)
    }
    old?.stop()
    guard wasRunning else { return }
    do {
      _ = try await ensureStarted(claimedBy: nil)
    } catch {
      publish(.transportError(message: "Starting LAN sync for the new vault failed: \(SyncErrorDescription.describe(error))", errorClass: SyncErrorDescription.errorClass(error)))
    }
  }

  /// `client` no longer needs the transport. The engines stop (and are dropped, so the next
  /// start builds clean stacks) only when no other bridge claims the transport. True when stopped.
  @discardableResult
  public func stopTransport(claimedBy client: LanSyncClientID) -> Bool {
    let engines: [Engine]? = locked { s in
      s.transportClients.remove(client)
      guard s.transportClients.isEmpty else { return nil }
      let engines = [s.primary].compactMap { $0 } + Array(s.repoEngines.values)
      s.started = false
      s.primary = nil
      s.primaryPath = nil
      s.repoEngines = [:]
      s.startingRepos = [:]
      s.transportEpoch += 1
      return engines
    }
    guard let engines else { return false }
    engines.forEach { $0.stop() }
    return true
  }

  /// A bridge went away (its scene disconnected): drop its claims. Mounted vaults no other
  /// bridge claims stop; the primary transport keeps running for background sync.
  public func release(client: LanSyncClientID) {
    let stopped: [Engine] = locked { s in
      s.transportClients.remove(client)
      var stopped: [Engine] = []
      for path in s.repoOrder where s.repoClaims[path]?.contains(client) == true {
        s.repoClaims[path]?.remove(client)
        if s.repoClaims[path]?.isEmpty == true, let engine = dropRepo(path, from: &s) { stopped.append(engine) }
      }
      return stopped
    }
    stopped.forEach { $0.stop() }
  }

  /// Rebuild every engine's transport after returning from the background, where iOS killed
  /// the listener, advertisement, browser and connections. No-op when never started.
  public func rearmAfterForeground() async {
    guard let engine = primaryEngine else { return }
    do {
      try await engine.restart()
      for repoEngine in locked({ Array($0.repoEngines.values) }) { _ = await SurfacedMobileFailure.optional("mobile.lan_sync_runtime.restart", { try await repoEngine.restart() })}
      publish(.progress(status: "Re-armed LAN discovery after returning to the foreground.", deviceId: nil))
    } catch {
      publish(.transportError(message: "Re-arm after foreground failed: \(SyncErrorDescription.describe(error))", errorClass: SyncErrorDescription.errorClass(error)))
    }
  }

  /// "Find devices": a fresh browse on every engine.
  public func restartDiscovery(claimedBy client: LanSyncClientID?) async throws {
    let engine = try await ensureStarted(claimedBy: client)
    try await engine.startDiscovery()
    for repoEngine in locked({ Array($0.repoEngines.values) }) { _ = await SurfacedMobileFailure.optional("mobile.lan_sync_runtime.start_discovery", { try await repoEngine.startDiscovery() })}
    publish(.progress(status: "Re-scanning the network for peers…", deviceId: nil))
  }

  public func setLocalDeviceName(_ name: String) {
    allEngines.forEach { $0.setLocalDeviceName(name) }
  }

  public func setLocalWakeInfo(_ info: DeviceWakeInfo?) {
    allEngines.forEach { $0.setLocalWakeInfo(info) }
  }

  /// A revoke or forget rotated this device's tag key: every engine (one advertisement per
  /// mounted vault) publishes under the new key now, so the revoked peer stops recognising it.
  public func refreshAdvertisements() {
    allEngines.forEach { $0.refreshAdvertisement() }
  }

  // MARK: Mounted vaults

  /// `client` mounted the vault at `canonicalPath`: it syncs through its own engine while
  /// any bridge claims it (started now when the transport runs, else with the transport).
  public func addRepo(_ canonicalPath: String, claimedBy client: LanSyncClientID) async throws {
    let isStarted = locked { s -> Bool in
      s.repoClaims[canonicalPath, default: []].insert(client)
      if !s.repoOrder.contains(canonicalPath) { s.repoOrder.append(canonicalPath) }
      return s.started
    }
    if isStarted { _ = try await ensureRepoEngine(canonicalPath) }
  }

  /// `client` unmounted the vault; its engine stops when no other bridge still claims it.
  /// True when the engine stopped.
  @discardableResult
  public func removeRepo(_ canonicalPath: String, claimedBy client: LanSyncClientID) -> Bool {
    let removed: Engine?? = locked { s in
      s.repoClaims[canonicalPath]?.remove(client)
      guard s.repoClaims[canonicalPath]?.isEmpty ?? true else { return .none }
      return .some(dropRepo(canonicalPath, from: &s))
    }
    guard let removed else { return false }
    removed?.stop()
    return true
  }

  /// The user removed the vault from this device's list: `client` unmounts it like `removeRepo`, then its
  /// device-local `vault-id.yaml` goes (`VaultIdentity.forget`), so the next handshake reads no id.
  public func forgetRepo(_ canonicalPath: String, claimedBy client: LanSyncClientID) throws {
    removeRepo(canonicalPath, claimedBy: client)
    try VaultIdentity.forget(vaultRoot: URL(fileURLWithPath: canonicalPath))
  }

  /// Build (once) and start a mounted vault's engine. The primary vault syncs through the
  /// primary engine. A start the vault's removal or a transport stop overtook is stopped, never
  /// kept (it would run with no bridge claiming it).
  public func ensureRepoEngine(_ canonicalPath: String) async throws -> Engine {
    let joined: EngineStart = locked { s in
      if canonicalPath == s.primaryPath, let primary = s.primary { return .running(primary) }
      if let engine = s.repoEngines[canonicalPath] { return .running(engine) }
      if let starting = s.startingRepos[canonicalPath] { return .starting(starting) }
      let onEvent: @Sendable (LanSyncEngineEvent) -> Void = { [weak self] event in
        self?.publishMountedEngineEvent(event, canonicalPath: canonicalPath)
      }
      let epoch = (s.transportEpoch, s.repoEpochs[canonicalPath, default: 0])
      let task = Task { () throws -> Engine in
        let stillCurrent = { (s: State) in s.transportEpoch == epoch.0 && s.repoEpochs[canonicalPath, default: 0] == epoch.1 }
        do {
          let engine = try await self.environment.makeMountedEngine(canonicalPath, onEvent)
          engine.setAutoSyncEnabled(self.isAutoSyncEnabled)
          try await engine.ensureStarted()
          let kept = self.locked { s -> Bool in
            guard stillCurrent(s) else { return false }
            s.startingRepos[canonicalPath] = nil
            s.repoEngines[canonicalPath] = engine
            return true
          }
          guard kept else {
            engine.stop()
            throw CancellationError()
          }
          return engine
        } catch {
          self.locked { s in if stillCurrent(s) { s.startingRepos[canonicalPath] = nil } }
          throw error
        }
      }
      s.startingRepos[canonicalPath] = task
      return .starting(task)
    }
    switch joined {
    case let .running(existing): return existing
    case let .starting(task): return try await task.value
    }
  }

  /// A mounted vault's engine events, tagged with its vault. Discovery is reported once, by
  /// the primary engine.
  private func publishMountedEngineEvent(_ event: LanSyncEngineEvent, canonicalPath: String) {
    switch event {
    case .deviceFound, .deviceLost: return
    default: publish(.engine(event, vault: environment.vaultTag(canonicalPath)))
    }
  }

  // MARK: Sync

  /// One active sync with `device` (primary vault, or the mounted vault at `canonicalRepoPath`).
  /// The result goes to every bridge, tagged with the vault and `initiator`.
  public func sync(
    with device: PairedDevice, canonicalRepoPath: String?, initiator: LanSyncClientID?, joinVault: Bool = false
  ) async throws -> LanSyncCompletion {
    let primary = try await ensureStarted(claimedBy: initiator)
    var engine = primary
    // The vault this sync runs for, read before it starts (a primary switch mid-sync must not
    // retag the old vault's result as the new one's).
    guard var vault = primaryTag(of: primary) else { throw CancellationError() }
    if let canonicalRepoPath {
      engine = try await ensureRepoEngine(canonicalRepoPath)
      if engine !== primary { vault = environment.vaultTag(canonicalRepoPath) }
    }
    if joinVault { engine.allowVaultJoin(deviceId: device.id) }
    let outcome = try await engine.sync(with: device)
    let completion = LanSyncCompletion(
      deviceId: device.id, deviceName: device.name, result: outcome.result, changedPaths: outcome.changedPaths,
      vault: vault, initiator: initiator
    )
    publish(.syncCompleted(completion))
    return completion
  }

  /// The short background sync (BG tasks, a silent push from a Mac, arriving home): start the
  /// engines, give discovery a moment, then sync every paired peer on the LAN — for the
  /// primary vault and every mounted vault. `wakeUnreachable` (when set) runs first for each
  /// paired peer the primary can't reach. Each peer's result is published as it finishes
  /// (`syncCompleted`, no initiator) and the whole report at the end; none is dropped: a sync
  /// that outlives its `perPeerTimeout` (listed as unfinished) or the catch-up's cancellation
  /// is cancelled, and if it completes anyway its result is published when it does.
  @discardableResult
  public func runBackgroundCatchUp(
    trigger: String, discoveryWait: TimeInterval, perPeerTimeout: TimeInterval,
    wakeUnreachable: (@Sendable (_ deviceId: String) async -> Void)? = nil
  ) async throws -> LanBackgroundCatchUpReport {
    let devices = try environment.activePairedDevices()
    guard !devices.isEmpty, !Task.isCancelled else {
      return LanBackgroundCatchUpReport(trigger: trigger, pairedCount: 0, completions: [], unfinishedDeviceIds: [])
    }
    let primary = try await ensureStarted(claimedBy: nil)
    // Give discovery a brief moment to resolve endpoints, then sync ONLY peers actually on the LAN.
    await environment.sleep(discoveryWait)
    if let wakeUnreachable {
      for device in devices where !primary.reachablePeerIds().contains(device.id) && !Task.isCancelled {
        await wakeUnreachable(device.id)
      }
    }
    var completions: [LanSyncCompletion] = []
    var unfinished: [String] = []
    guard let primaryVault = primaryTag(of: primary) else { throw CancellationError() }
    let targets: [(Engine, String?)] = [(primary, nil)] + locked { s in s.repoOrder.compactMap { path in s.repoEngines[path].map { ($0, path) } } }
    for (engine, path) in targets {
      let reachable = engine.reachablePeerIds()
      for device in devices where reachable.contains(device.id) {
        if Task.isCancelled { break }
        let vault = path.map { environment.vaultTag($0) } ?? primaryVault
        let complete = { @Sendable (outcome: PeerSyncOutcome) -> LanSyncCompletion in
          LanSyncCompletion(
            deviceId: device.id, deviceName: device.name, result: outcome.result, changedPaths: outcome.changedPaths,
            vault: vault, initiator: nil
          )
        }
        // Bound each peer so a stalled sync can't starve the rest of the window.
        let outcome = await Self.withTimeout(seconds: perPeerTimeout, { () async -> PeerSyncOutcome? in
          guard let synced = await SurfacedMobileFailure.optional("mobile.lan_sync_runtime.sync", { try await engine.sync(with: device) }) else { return nil }
          return PeerSyncOutcome(result: synced.result, changedPaths: synced.changedPaths)
        }, onLateValue: { [weak self] late in
          // It changed the vault after all: the index and every window must hear of it.
          self?.publish(.syncCompleted(complete(late)))
        })
        guard let outcome else {
          unfinished.append(device.id)
          continue
        }
        let completion = complete(outcome)
        completions.append(completion)
        publish(.syncCompleted(completion))
      }
    }
    let report = LanBackgroundCatchUpReport(
      trigger: trigger, pairedCount: devices.count, completions: completions, unfinishedDeviceIds: unfinished
    )
    publish(.backgroundCatchUpFinished(report))
    return report
  }

  /// Run `op`, returning its value as soon as it finishes, or nil after `seconds` or when the
  /// calling task is cancelled. Either way `op` is cancelled (best effort: its own network-op
  /// timeouts make it end and release the repo lock), and a value it still produces later
  /// goes to `onLateValue` instead of being dropped. The timer ends with `op`.
  public static func withTimeout<Value: Sendable>(
    seconds: TimeInterval,
    _ op: @escaping @Sendable () async -> Value?,
    onLateValue: (@Sendable (Value) -> Void)? = nil
  ) async -> Value? {
    // isolation: must not inherit task-locals such as a held repo write lock.
    let work = Task.detached { await op() }
    let race = TimeoutRace<Value>()
    return await withTaskCancellationHandler {
      await withCheckedContinuation { (continuation: CheckedContinuation<Value?, Never>) in
        race.arm(continuation)
        // isolation: the timeout must not inherit the caller's task locals or a held repo lock.
        race.setTimer(Task.detached {
          try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
          guard !Task.isCancelled else { return }
          work.cancel()
          race.finish(nil)
        })
        // isolation: waiting on the detached work must not inherit the caller's task locals.
        Task.detached {
          let value = await work.value
          race.cancelTimer()
          if !race.finish(value), let value { onLateValue?(value) }
        }
      }
    } onCancel: {
      work.cancel()
      race.cancelTimer()
      race.finish(nil)
    }
  }

  // MARK: Helpers

  /// Caller holds `state`.
  private func dropRepo(_ path: String, from state: inout State) -> Engine? {
    state.repoClaims[path] = nil
    state.repoOrder.removeAll { $0 == path }
    state.repoEpochs[path, default: 0] += 1
    state.startingRepos[path] = nil
    return state.repoEngines.removeValue(forKey: path)
  }

  /// Engines built for a sync of a vault no bridge added (caller holds `state`).
  private func unorderedRepoEngines(_ state: State) -> [Engine] {
    state.repoEngines.filter { !state.repoOrder.contains($0.key) }.sorted { $0.key < $1.key }.map(\.value)
  }

  private func locked<T>(_ body: (inout State) throws -> T) rethrows -> T {
    try state.withLock { try body(&$0) }
  }
}

private struct PeerSyncOutcome: Sendable {
  let result: SyncResult
  let changedPaths: [SyncChangedPath]?
}

/// `withTimeout`'s outcome, decided once: the work's value, the time limit or the caller's
/// cancellation, whichever comes first (a cancellation can come before the continuation is
/// armed). Also holds the timer so the work's end can stop it.
private final class TimeoutRace<Value: Sendable>: Sendable {
  private struct State: Sendable {
    var continuation: CheckedContinuation<Value?, Never>?
    var outcome: Value??
    var timer: Task<Void, Never>?
    var timerCancelled = false
  }

  private let state = Mutex(State())

  func arm(_ continuation: CheckedContinuation<Value?, Never>) {
    let decided = state.withLock { s -> Value?? in
      if s.outcome == nil {
        s.continuation = continuation
        return nil
      }
      return s.outcome
    }
    if let decided {
      continuation.resume(returning: decided)
    }
  }

  /// Decide with `value`; false when it was already decided.
  @discardableResult
  func finish(_ value: Value?) -> Bool {
    let pending = state.withLock { s -> (Bool, CheckedContinuation<Value?, Never>?) in
      guard s.outcome == nil else { return (false, nil) }
      s.outcome = .some(value)
      let pending = s.continuation
      s.continuation = nil
      return (true, pending)
    }
    guard pending.0 else { return false }
    pending.1?.resume(returning: value)
    return true
  }

  func setTimer(_ task: Task<Void, Never>) {
    let cancelNow = state.withLock { s -> Bool in
      let cancelNow = s.timerCancelled
      if !cancelNow { s.timer = task }
      return cancelNow
    }
    if cancelNow { task.cancel() }
  }

  func cancelTimer() {
    let pending = state.withLock { s -> Task<Void, Never>? in
      s.timerCancelled = true
      let pending = s.timer
      s.timer = nil
      return pending
    }
    pending?.cancel()
  }
}
