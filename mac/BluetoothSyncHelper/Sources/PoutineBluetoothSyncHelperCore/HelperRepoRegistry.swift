import Foundation
import os
import PoutineSyncCore
import Synchronization

/// The services one mounted vault's sync context runs.
public struct HelperRepoServices: Sendable {
  public let service: MacSyncServing
  public let remoteService: MacRemoteGitSyncService?

  public init(service: MacSyncServing, remoteService: MacRemoteGitSyncService?) {
    self.service = service
    self.remoteService = remoteService
  }
}

/// One mounted vault's sync context in the helper (multi-vault runtime): its own LAN
/// engine (own Bonjour instance, git write lock, draft flush) and remote relay. The
/// pairing-only context (no vault mounted) has an empty `repoPath`.
public struct HelperRepoContext: Sendable {
  public let repoPath: String
  public let service: MacSyncServing
  public let remoteService: MacRemoteGitSyncService?
  /// This context's event sink: tags repo-scoped events with repoPath + vaultId.
  public let emit: @Sendable (SyncHelperEvent) -> Void

  /// The vault's durable id, read from its settings/settings.yaml (a join can stamp it
  /// mid-session, so it is read per event rather than cached).
  public var vaultId: String? {
    repoPath.isEmpty ? nil : VaultIdentity.readVaultId(vaultRoot: URL(fileURLWithPath: repoPath))
  }

  /// `event` tagged with this context's repo (device-level events stay untagged).
  public func tag(_ event: SyncHelperEvent) -> SyncHelperEvent {
    guard !repoPath.isEmpty, !HelperRepoRegistry.deviceLevelEventKinds.contains(event.kind),
          !HelperRepoRegistry.isPairingProgress(event) else { return event }
    var tagged = event
    if tagged.repoPath == nil { tagged.repoPath = repoPath }
    if tagged.vaultId == nil { tagged.vaultId = vaultId }
    return tagged
  }
}

/// A repo-scoped command named a vault the helper has not mounted.
public struct HelperRepoNotMountedError: Error, LocalizedError, CustomStringConvertible {
  public let repoPath: String
  public var errorDescription: String? { "Vault repo \(repoPath) is not mounted in the LAN sync helper." }
  public var description: String { errorDescription ?? "Vault repo is not mounted." }
}

/// The helper's mounted vault repos, one sync context each, in mount order. The first
/// repo's context also plays the device-level role (pairing, identity, discovery
/// events); with no repo mounted a pairing-only context plays it. Replaces the single
/// process-global `--repo-path`.
public final class HelperRepoRegistry: Sendable {
  public typealias ContextFactory = @Sendable (
    _ repoPath: String,
    _ bonjourInstanceScope: String?,
    _ emit: @escaping @Sendable (SyncHelperEvent) -> Void
  ) -> HelperRepoServices
  public typealias PairingOnlyFactory = @Sendable (_ emit: @escaping @Sendable (SyncHelperEvent) -> Void) -> MacSyncServing

  /// Events about this device and its peers rather than about one vault.
  static let deviceLevelEventKinds: Set<SyncHelperEventKind> = [
    .ready, .deviceFound, .deviceLost, .paired, .pairingExpired, .keyRotated, .revoked,
    .unpairNotice, .peerRenamed, .identity, .securityWarning, .pairedDevices, .pairedDevicesCleared,
    .peerWakeInfo,
  ]
  /// Pairing progress is about this device, not a vault: the first vault's context also plays the
  /// device role, and its pairing messages must reach every window, so they stay untagged. Told
  /// apart by the one typed marker, `pairingProgress` (the engine's `SyncProgressSource.pairing`
  /// and the show-pairing-code reply set it), never by other fields or the message text.
  static func isPairingProgress(_ event: SyncHelperEvent) -> Bool {
    guard event.kind == .progress else { return false }
    return event.pairingProgress == true
  }
  /// Every engine browses; only the device context reports discovery (no duplicates).
  static let discoveryEventKinds: Set<SyncHelperEventKind> = [.deviceFound, .deviceLost]

  private struct State: Sendable {
    var repos: [HelperRepoContext] = []
    var pairingOnly: HelperRepoContext?
    var transportStarted = false
    var discoveryStarted = false
    var deviceName: String?
    /// The local Ollama port shared with paired devices (decision 8); nil = off (default).
    var ollamaSharePort: UInt16?
    var autoSync: Bool?
  }

  private let state: Mutex<State>
  private let makeContext: ContextFactory?
  private let makePairingOnly: PairingOnlyFactory?
  private let emit: @Sendable (SyncHelperEvent) -> Void

  public init(
    initialRepoPath: String?,
    makeContext: @escaping ContextFactory,
    makePairingOnly: @escaping PairingOnlyFactory,
    emit: @escaping @Sendable (SyncHelperEvent) -> Void
  ) {
    self.makeContext = makeContext
    self.makePairingOnly = makePairingOnly
    self.emit = emit
    self.state = Mutex(State())
    if let path = HelperRepoRegistry.normalizedRepoPath(initialRepoPath) {
      let context = buildContext(path, scope: nil)
      state.withLock { $0.repos = [context] }
    } else if let pairing = buildPairingOnly() {
      state.withLock { $0.pairingOnly = pairing }
    }
  }

  /// A registry around one fixed service (single-vault callers and the handler tests).
  public init(fixedService service: MacSyncServing, remoteService: MacRemoteGitSyncService?, emit: @escaping @Sendable (SyncHelperEvent) -> Void) {
    self.makeContext = nil
    self.makePairingOnly = nil
    self.emit = emit
    let context = HelperRepoContext(repoPath: "", service: service, remoteService: remoteService, emit: emit)
    self.state = Mutex(State())
    state.withLock { $0.pairingOnly = context }
  }

  /// Absolute, standardized, no trailing separator; nil for an empty or relative path.
  public static func normalizedRepoPath(_ raw: String?) -> String? {
    guard let raw, raw.hasPrefix("/") else { return nil }
    let path = URL(fileURLWithPath: raw).standardizedFileURL.path
    return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
  }

  private func locked<T: Sendable>(_ body: (inout State) -> T) -> T {
    state.withLock { state in body(&state) }
  }

  private func buildContext(_ repoPath: String, scope: String?) -> HelperRepoContext {
    let sink = emit
    // The context's emit is late-bound to itself (tag + device-role check) via a box.
    let box = ContextBox()
    let contextEmit: @Sendable (SyncHelperEvent) -> Void = { [weak self] event in
      guard let context = box.context else { return }
      if HelperRepoRegistry.discoveryEventKinds.contains(event.kind), let self, !self.isDeviceContext(context.repoPath) { return }
      sink(context.tag(event))
    }
    let services = makeContext?(repoPath, scope, contextEmit) ?? HelperRepoServices(service: UnavailableSyncService(), remoteService: nil)
    let context = HelperRepoContext(repoPath: repoPath, service: services.service, remoteService: services.remoteService, emit: contextEmit)
    box.context = context
    return context
  }

  private func buildPairingOnly() -> HelperRepoContext? {
    guard let makePairingOnly else { return nil }
    return HelperRepoContext(repoPath: "", service: makePairingOnly(emit), remoteService: nil, emit: emit)
  }

  private func isDeviceContext(_ repoPath: String) -> Bool {
    locked { state in (state.repos.first?.repoPath ?? state.pairingOnly?.repoPath) == repoPath }
  }

  /// The context playing the device-level role (pairing, identity).
  public func deviceContext() -> HelperRepoContext {
    locked { state in state.repos.first ?? state.pairingOnly } ?? HelperRepoContext(repoPath: "", service: UnavailableSyncService(), remoteService: nil, emit: emit)
  }

  /// The context a command addresses: its `repoPath`, or the first repo when absent.
  public func context(for repoPath: String?) -> HelperRepoContext? {
    guard let raw = repoPath, !raw.isEmpty else { return locked { state in state.repos.first ?? state.pairingOnly } }
    guard let path = HelperRepoRegistry.normalizedRepoPath(raw) else { return nil }
    return locked { state in state.repos.first { $0.repoPath == path } }
  }

  public func allContexts() -> [HelperRepoContext] {
    locked { state in state.repos.isEmpty ? (state.pairingOnly.map { [$0] } ?? []) : state.repos }
  }

  public var mountedRepoPaths: [String] { locked { state in state.repos.map(\.repoPath) } }

  /// Mount `repoPath` (idempotent). A context added while the transport runs is started
  /// at once and gets the device settings (name, Ollama sharing, auto-sync) replayed.
  @discardableResult
  public func add(_ rawPath: String) async throws -> HelperRepoContext {
    guard let path = HelperRepoRegistry.normalizedRepoPath(rawPath) else { throw SyncProtocolError.invalidEnvelope }
    if let existing = context(for: path) { return existing }
    let (scope, replaced) = locked { state -> (String?, HelperRepoContext?) in
      // The first repo keeps the single-vault Bonjour instance name; others are scoped
      // by vault id (or path while unstamped) so the device's instances never collide.
      let scope = state.repos.isEmpty ? nil : (VaultIdentity.readVaultId(vaultRoot: URL(fileURLWithPath: path)) ?? path)
      let replaced = state.pairingOnly
      state.pairingOnly = nil
      return (scope, replaced)
    }
    await replaced?.service.cancel()
    let context = buildContext(path, scope: scope)
    let (started, discovering, name, sharePort, auto) = locked { state -> (Bool, Bool, String?, UInt16?, Bool?) in
      state.repos.append(context)
      return (state.transportStarted, state.discoveryStarted, state.deviceName, state.ollamaSharePort, state.autoSync)
    }
    if let name { await context.service.setLocalDeviceName(name) }
    if let sharePort { try await context.service.setOllamaSharing(port: sharePort) }
    if let auto { try await context.service.setAutoSyncEnabled(auto) }
    if started { try await context.service.startTransport() }
    if discovering {
      do { try await context.service.startDiscovery() } catch { SurfacedSyncFailure.log("helper.repo.start_discovery", error) }
    }
    return context
  }

  /// Unmount `repoPath`: stop its engine and remote loop. The first remaining repo takes
  /// over the device-level role; with none left a pairing-only context does.
  public func remove(_ rawPath: String) async {
    guard let path = HelperRepoRegistry.normalizedRepoPath(rawPath) else { return }
    let removed = locked { state -> HelperRepoContext? in
      guard let index = state.repos.firstIndex(where: { $0.repoPath == path }) else { return nil }
      return state.repos.remove(at: index)
    }
    guard let removed else { return }
    await removed.service.cancel()
    await removed.remoteService?.setConfig(nil)
    let needsPairingOnly = locked { state in state.repos.isEmpty && state.pairingOnly == nil }
    guard needsPairingOnly, let fallback = buildPairingOnly() else { return }
    let (started, name) = locked { state -> (Bool, String?) in
      state.pairingOnly = fallback
      return (state.transportStarted, state.deviceName)
    }
    if let name { await fallback.service.setLocalDeviceName(name) }
    if started {
      do { try await fallback.service.startTransport() } catch { SurfacedSyncFailure.log("helper.repo.fallback_transport", error) }
    }
  }

  // MARK: - Device-level fan-out (remembered for contexts mounted later)

  public func startTransport() async throws {
    locked { state in state.transportStarted = true }
    for context in allContexts() { try await context.service.startTransport() }
  }

  public func startDiscovery() async throws {
    locked { state in state.discoveryStarted = true }
    for context in allContexts() { try await context.service.startDiscovery() }
  }

  public func setLocalDeviceName(_ name: String) async {
    locked { state in state.deviceName = name }
    for context in allContexts() { await context.service.setLocalDeviceName(name) }
  }

  public func setOllamaSharing(port: UInt16?) async throws {
    locked { state in state.ollamaSharePort = port }
    for context in allContexts() { try await context.service.setOllamaSharing(port: port) }
  }

  public func setAutoSyncEnabled(_ enabled: Bool) async throws {
    locked { state in state.autoSync = enabled }
    for context in allContexts() { try await context.service.setAutoSyncEnabled(enabled) }
  }
}

private final class ContextBox: Sendable {
  private let slot = OSAllocatedUnfairLock<HelperRepoContext?>(initialState: nil)
  var context: HelperRepoContext? {
    get { slot.withLock { $0 } }
    set { slot.withLock { $0 = newValue } }
  }
}

/// Stands in when no factory is configured; every operation is unavailable.
private struct UnavailableSyncService: MacSyncServing {
  func setLocalDeviceName(_ name: String) async {}
  func startTransport() async throws { throw SyncProtocolError.unavailable }
  func startDiscovery() async throws { throw SyncProtocolError.unavailable }
  func advertisePairing(pairingSessionId: String, nonce: String) async throws -> PairingInvitation { throw SyncProtocolError.unavailable }
  func stopPairing() async {}
  func pair(pairingCode: String) async throws -> PairedDevice { throw SyncProtocolError.unavailable }
  func sync(with device: PairedDevice) async throws -> MacSyncOutcome { throw SyncProtocolError.unavailable }
  func publicIdentity() async throws -> PairedDevice { throw SyncProtocolError.unavailable }
  func sendUnpairNotice(to device: PairedDevice, reason: String) async throws { throw SyncProtocolError.unavailable }
  func completeDraftFlush(requestId: String) async {}
  func cancel() async {}
  func listConflicts() async throws -> [EnrichedConflictEntry] { throw SyncProtocolError.unavailable }
  func resolveConflict(id: String, decision: String) async throws -> [ConflictResolutionEvent] { throw SyncProtocolError.unavailable }
  func resolveConflictGroup(_ inputs: [ConflictResolutionInput]) async throws -> [ConflictResolutionEvent] { throw SyncProtocolError.unavailable }
  func promoteConflictCopy(id: String) async throws -> [ConflictResolutionEvent] { throw SyncProtocolError.unavailable }
  func discardConflictCopy(id: String) async throws -> [ConflictResolutionEvent] { throw SyncProtocolError.unavailable }
  func listHeldDeletions() async throws -> [HeldDeletion] { throw SyncProtocolError.unavailable }
  func resolveHeldDeletion(id: String, decision: String) async throws -> [String] { throw SyncProtocolError.unavailable }
  func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion] { throw SyncProtocolError.unavailable }
  func resolveUnrelatedHistory(id: String, decision: String) async throws { throw SyncProtocolError.unavailable }
}
