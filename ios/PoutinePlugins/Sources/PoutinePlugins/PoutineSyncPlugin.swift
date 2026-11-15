import Foundation
import UIKit
import Capacitor
import os
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore

private typealias ErrorCode = NativePluginContracts.PoutineSync.ErrorCode

/// Capacitor plugin bridging Bluetooth sync, pairing, and conflict inbox to JS.
///
/// JS name: "PoutineSync"
// isolation: the claimant and subscription are held in a lock-protected state; the CAPPlugin base is not Sendable.
@objc(PoutineSyncPlugin)
public class PoutineSyncPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
@objc public let identifier = "PoutineSyncPlugin"
@objc public let jsName = "PoutineSync"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "getSyncHealth", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listConflicts", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "resolveConflict", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "resolveConflictGroup", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "promoteCopy", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "discardCopy", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "resolveHeldDeletion", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "resolveUnrelatedHistory", returnType: CAPPluginReturnPromise),
  ]

  private let store = MobileRuntimeStore.shared
  /// This web view's id and its conflict subscription.
  private struct State {
    var claimant = ""
    var subscription: NativeEventFanout<VaultConflictResolution>.Subscription?
  }
  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  /// Conflict resolutions of every vault (the primary and those mounted beside it), each
  /// tagged with its vault, published once and delivered to every live bridge — one per
  /// scene — so every window's conflict inbox follows a resolution made in any of them.
  static let conflictEvents = NativeEventFanout<VaultConflictResolution>()

  public override func load() {
    super.load()
    let claimant = webViewVaultClaimant()
    let subscription = Self.conflictEvents.subscribe { [weak self] resolution in self?.deliver(resolution) }
    state.withLockUnchecked { s in
      s.claimant = claimant
      s.subscription = subscription
    }
  }

  deinit {
    if let subscription = state.withLockUnchecked({ $0.subscription }) {
      Self.conflictEvents.unsubscribe(subscription)
    }
  }

  /// The vault a conflict call names (`root`): the primary vault or one mounted beside it,
  /// with that vault's own repository. Any other root is refused.
  private func conflictVault(for call: CAPPluginCall) async throws -> (root: URL, repository: GitVaultRepository) {
    let address = try ConflictVaultAddress.resolve(
      root: call.getString("root"),
      primary: await store.vaultRoot,
      registry: MobileMountedVaults.registry,
      claimant: state.withLockUnchecked { $0.claimant }
    )
    switch address {
    case .primary(let root):
      return (root, try await store.requireRuntime().repository)
    case .mounted(let root, let vault):
      return (root, vault.repository)
    }
  }

  @objc func getSyncHealth(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try ConflictVaultAddress.resolve(
          root: call.getString("root"),
          primary: await store.vaultRoot,
          registry: MobileMountedVaults.registry,
          claimant: state.withLockUnchecked { $0.claimant }
        ).root
        let journal = SyncJournalManager(repoPath: root)
        let inbox = ConflictInboxManager(repoPath: root)
        // An inbox that cannot be read is unknown, not "no conflicts" (READ-2).
        let conflicts = try await inbox.list()
        let lock = SyncLockManager(repoPath: root)
        let health = try await journal.computeHealth(
          pendingConflicts: conflicts.count,
          staleLock: await lock.isStale()
        )
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
        let data = try encoder.encode(health)
        let dict = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        call.resolve(dict)
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func listConflicts(_ call: CAPPluginCall) {
    Task {
      do {
        let (root, repository) = try await conflictVault(for: call)
        let service = ConflictResolutionService(repoPath: root, repository: repository)
        let entries = try await service.listConflicts()
        let held = try await service.listHeldDeletions()
        let unrelated = try await service.listUnrelatedHistories()
        call.resolve(["conflicts": try Self.jsonObjects(entries), "heldDeletions": try Self.jsonObjects(held), "unrelatedHistories": try Self.jsonObjects(unrelated)])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func resolveConflict(_ call: CAPPluginCall) {
    guard let id = call.getString("id"),
          let decisionStr = call.getString("decision"),
          let decision = ConflictResolutionDecision(rawValue: decisionStr) else {
      return call.reject("id and decision are required", code: ErrorCode.invalidRequest)
    }
    exclusiveConflictJob(call) { service, deviceId in
      try await service.resolve(id: id, decision: decision, deviceId: deviceId)
    } finish: { outcome, root in
      self.emit(outcome.events, root: root)
      call.resolve(["ok": true])
    }
  }

  /// Resolve all of one object's per-field conflicts at once — apply each field's
  /// keepLocal/keepRemote choice to the working tree, then commit ONCE. This is how
  /// the single per-object resolve dialog applies its Local/Remote switches (avoids
  /// N separate merge commits and keeps the object's resolution atomic).
  @objc func resolveConflictGroup(_ call: CAPPluginCall) {
    guard let raw = call.getArray("resolutions") else {
      return call.reject("resolutions are required", code: ErrorCode.invalidRequest)
    }
    let resolutions: [ConflictResolutionService.Resolution] = raw.compactMap { item in
      guard let dict = item as? [String: Any],
            let id = dict["id"] as? String,
            let decisionStr = dict["decision"] as? String,
            let decision = ConflictResolutionDecision(rawValue: decisionStr) else { return nil }
      // Optional user-edited value (from the resolve dialog's editable diff).
      return ConflictResolutionService.Resolution(id: id, decision: decision, value: dict["value"] as? String)
    }
    guard !resolutions.isEmpty else { return call.reject("no valid resolutions", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let (root, repository) = try await conflictVault(for: call)
        let deviceId = await store.deviceId
        let service = ConflictResolutionService(repoPath: root, repository: repository)
        // An exclusive job of the vault's write queue, under the repo write lock (STORE-9, SYNC-3).
        let outcome = try await VaultWriteQueue.forVault(root).exclusive(.conflictResolution) {
          try await service.resolveGroup(resolutions, deviceId: deviceId)
        }
        emit(outcome.events, root: root)
        call.resolve(["ok": true])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func promoteCopy(_ call: CAPPluginCall) {
    guard let id = call.getString("id") else { return call.reject("id is required", code: ErrorCode.invalidRequest) }
    exclusiveConflictJob(call) { service, deviceId in
      try await service.promote(id: id, deviceId: deviceId)
    } finish: { outcome, root in
      self.emit(outcome.events, root: root)
      call.resolve(["ok": true])
    }
  }

  @objc func discardCopy(_ call: CAPPluginCall) {
    guard let id = call.getString("id") else { return call.reject("id is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let (root, repository) = try await conflictVault(for: call)
        let service = ConflictResolutionService(repoPath: root, repository: repository)
        let outcome = try await VaultWriteQueue.forVault(root).exclusive(.conflictResolution) { try await service.discard(id: id) }
        emit(outcome.events, root: root)
        call.resolve(["ok": true])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// Y2: "Apply deletions" / "Keep mine" for one held mass deletion.
  @objc func resolveHeldDeletion(_ call: CAPPluginCall) {
    guard let id = call.getString("id"),
          let decision = call.getString("decision").flatMap(HeldDeletionDecision.init(rawValue:)) else {
      return call.reject("id and decision are required", code: ErrorCode.invalidRequest)
    }
    exclusiveConflictJob(call) { service, deviceId in
      try await service.resolveHeldDeletion(id: id, decision: decision, deviceId: deviceId)
    } finish: { removed, _ in
      call.resolve(["removed": removed])
    }
  }

  /// SY6: "Keep this device's" / "Use <peer>'s" for a peer's history that shares no commit
  /// with this vault's (a fresh restore on one side).
  @objc func resolveUnrelatedHistory(_ call: CAPPluginCall) {
    guard let id = call.getString("id"),
          let decision = call.getString("decision").flatMap(UnrelatedHistoryDecision.init(rawValue:)) else {
      return call.reject("id and decision are required", code: ErrorCode.invalidRequest)
    }
    exclusiveConflictJob(call) { service, deviceId in
      try await service.resolveUnrelatedHistory(id: id, decision: decision, deviceId: deviceId)
    } finish: { _, _ in
      call.resolve(["ok": true])
    }
  }

  /// Runs `body` on the call's vault as an exclusive job of its write queue, under the repo
  /// write lock (STORE-9, SYNC-3), then `finish`es the call; any error rejects it.
  private func exclusiveConflictJob<Outcome: Sendable>(
    _ call: CAPPluginCall,
    _ body: @escaping @Sendable (ConflictResolutionService, String) async throws -> Outcome,
    finish: @escaping @Sendable (Outcome, URL) -> Void
  ) {
    Task {
      do {
        let (root, repository) = try await conflictVault(for: call)
        let deviceId = await store.deviceId
        let service = ConflictResolutionService(repoPath: root, repository: repository)
        let outcome = try await VaultWriteQueue.forVault(root).exclusive(.conflictResolution) {
          try await body(service, deviceId)
        }
        finish(outcome, root)
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  private static func jsonObjects<Value: Encodable>(_ values: [Value]) throws -> [[String: Any]] {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    return (try JSONSerialization.jsonObject(with: encoder.encode(values)) as? [[String: Any]]) ?? []
  }

  /// Publish the shared service's resolution events, tagged with their vault, to every bridge.
  private func emit(_ events: [ConflictResolutionEvent], root: URL) {
    Self.conflictEvents.publish(VaultConflictResolution(root: root, events: events))
  }

  /// Turn resolution events into this bridge's Capacitor listener notifications.
  private func deliver(_ resolution: VaultConflictResolution) {
    for event in resolution.events {
      let channel = event.kind == .resolved ? "syncConflictResolved" : "syncConflictUpdated"
      notifyListeners(channel, data: syncConflictEventData(id: event.id, decision: event.decision, objectPath: event.objectPath, root: resolution.root))
    }
  }

  private func syncConflictEventData(id: String, decision: String, objectPath: String?, root: String) -> [String: Any] {
    var data: [String: Any] = ["id": id, "decision": decision, "root": root]
    if let objectPath, !objectPath.isEmpty {
      data["objectPath"] = objectPath
    }
    return data
  }
}
