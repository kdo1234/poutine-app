import BackgroundTasks
import Foundation
import os
import Synchronization
import UIKit
import Capacitor
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore
import PoutineLanApple
import PoutinePairingQRApple
import PoutineCapture

private typealias ErrorCode = NativePluginContracts.PoutineLanSync.ErrorCode

/// Capacitor plugin bridging LAN (Wi-Fi / hotspot) sync to JS.
///
/// JS name: "PoutineLanSync". One instance per bridge, i.e. per scene (iPad window). It owns
/// no engine: the process's one `LanSyncRuntime` (`PoutineLanSyncRuntime.shared`, over the
/// shared `LanSyncEngine` the macOS helper also drives) does, together with the BG tasks and
/// the foreground re-arm. This instance forwards calls to it, claims the transport and the
/// mounted vaults its web view uses, and maps the runtime's events — which every live
/// bridge receives — to `notifyListeners`. Automatic sync is the runtime's (once per
/// process): a web view only sets the switch. Pairing trust and the conflict inbox are
/// persisted in the keychain trust store.
// isolation: the subscription and continued task are held in a lock-protected state; the CAPPlugin base is not Sendable.
@objc(PoutineLanSyncPlugin)
public final class PoutineLanSyncPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineLanSyncPlugin"
  @objc public let jsName = "PoutineLanSync"
  /// The pairing invitation's QR matrix (SYNC-5: CoreImage at this Apple edge).
  private let qrRenderer: any PairingQrRendering = CoreImagePairingQr()
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "getLanState", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "startSyncTransport", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "restartDiscovery", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "syncWithPeer", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "stopSyncTransport", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setAutoSyncEnabled", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "remoteTokenStatus", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setRemoteToken", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "deleteRemoteToken", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setRemoteSyncConfig", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "remoteSyncNow", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "remoteSyncVerify", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "eraseRemoteNoteHistory", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "scheduleBackgroundSync", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "advertisePairing", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pair", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "scanPairingCode", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "notifyUnpair", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setLocalDeviceName", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "addRepo", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "removeRepo", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "forgetRepo", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "wakePeer", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "ollamaRequest", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "cancelOllamaRequest", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getHomeArrival", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setHomeArrivalEnabled", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setHomeToCurrentLocation", returnType: CAPPluginReturnPromise),
  ]

  private let store = MobileRuntimeStore.shared
  private var runtime: LanSyncRuntime<LanSyncEngine> { PoutineLanSyncRuntime.shared }
  /// This bridge towards the per-process runtime: its claims on the transport and the
  /// mounted vaults, and whether a sync result is one it asked for.
  private let clientId = LanSyncClientID()
  private struct BridgeState {
    var subscription: NativeEventFanout<LanSyncRuntimeEvent>.Subscription?
    /// The observer that turns a refused Bluetooth unpair notice into the `unpairNoticeRefused` event.
    var unpairRefusedObserver: NSObjectProtocol?
    /// This bridge's listener for a cleared, unreadable trust store (the `trust_store_cleared` warning).
    var trustStoreCleared: TrustStoreClearedRelay.Token?
    /// The running continued-processing "Sync now" (a BGContinuedProcessingTask on iOS 26)
    /// this bridge started, whose system progress follows the sync phases.
    var continuedTask: AnyObject?
  }
  private let bridgeState = OSAllocatedUnfairLock(uncheckedState: BridgeState())
  /// Relayed Ollama calls in flight, by the web side's request id. Cancelling one ends its
  /// reply body, which tells the serving Mac to stop generating.
  private let ollamaCalls = LanOllamaRelayCalls()

  public override func load() {
    super.load()
    let subscription = runtime.events.subscribe { [weak self] event in self?.deliver(event) }
    let unpairRefusedObserver = NotificationCenter.default.addObserver(forName: MobileRuntimeSyncNotifications.unpairNoticeRefused, object: nil, queue: nil) { [weak self] note in
      self?.notifyListeners("unpairNoticeRefused", data: [
        "deviceId": note.userInfo?["deviceId"] as? String ?? "",
        "message": note.userInfo?["message"] as? String ?? "",
      ])
    }
    // A trust store cleared because it failed its MAC or did not decode: the Sync panel and the
    // notice owner ask to pair again. Retained, so a clear before the web side listens still shows.
    let trustStoreCleared = PairingTrustKeychainStore.cleared.listen { [weak self] in
      self?.notifyListeners("lanSyncEvent", data: CanonicalSyncEvent.trustStoreCleared.asJSONObject(), retainUntilConsumed: true)
    }
    bridgeState.withLockUnchecked {
      $0.subscription = subscription; $0.unpairRefusedObserver = unpairRefusedObserver; $0.trustStoreCleared = trustStoreCleared
    }
    // Remote Sync rounds this bridge didn't start (the periodic loop, background refresh).
    Task { await PoutineRemoteSyncRuntime.shared.setEventSink { [weak self] event in self?.notifyListeners("lanSyncEvent", data: event) } }
  }

  deinit {
    if let observer = bridgeState.withLockUnchecked({ $0.unpairRefusedObserver }) { NotificationCenter.default.removeObserver(observer) }
    if let token = bridgeState.withLockUnchecked({ $0.trustStoreCleared }) { PairingTrustKeychainStore.cleared.remove(token) }
    if let subscription = bridgeState.withLockUnchecked({ $0.subscription }) { PoutineLanSyncRuntime.shared.events.unsubscribe(subscription) }
    PoutineLanSyncRuntime.shared.release(client: clientId)
  }

  @objc func getLanState(_ call: CAPPluginCall) {
    call.resolve(["available": true, "started": runtime.isStarted])
  }

  /// Submit an opportunistic background-processing request (the app also does this
  /// natively whenever it backgrounds; iOS decides when to run it).
  @objc func scheduleBackgroundSync(_ call: CAPPluginCall) {
    PoutineLanSyncRuntime.cancelAndSubmitBackgroundSync()
    call.resolve(["ok": true])
  }

  @objc func startSyncTransport(_ call: CAPPluginCall) {
    Task {
      do {
        try await runtime.ensureStarted(claimedBy: clientId)
        call.resolve(["ok": true])
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func restartDiscovery(_ call: CAPPluginCall) {
    Task {
      do {
        try await runtime.restartDiscovery(claimedBy: clientId)
        call.resolve(["ok": true])
      } catch {
        let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        runtime.publish(.transportError(message: "Find device on network failed: \(message)", errorClass: SyncErrorDescription.errorClass(error)))
        call.reject(message, code: ErrorCode.failed)
      }
    }
  }

  @objc func syncWithPeer(_ call: CAPPluginCall) {
    guard let deviceId = call.getString("deviceId") else { return call.reject("deviceId is required", code: ErrorCode.invalidRequest) }
    let repoPath = call.getString("repoPath")
    // L2: a manual "Sync now" continues when the user leaves the app (iOS 26
    // BGContinuedProcessingTask: system progress UI, cancellable). If iOS won't run one
    // right now, it syncs as before.
    if call.getBool("continueInBackground") == true, #available(iOS 26.0, *) {
      let name = (SurfacedMobileFailure.flattened("plugin.poutine_lan_sync_plugin.load_126", { try PairingTrustKeychainStore.load().devices[deviceId] })).map { $0.displayName(forDeviceId: deviceId) } ?? deviceId
      let started = LanContinuedSync.start(title: "Syncing with \(name)", subtitle: "Starting…") { [weak self] task in
        guard let self else { task.setTaskCompleted(success: false); return }
        self.runContinuedSync(task, call: call, deviceId: deviceId, repoPath: repoPath, peerName: name)
      }
      if started { return }
    }
    Task {
      // A sync still running when the app backgrounds (e.g. the push of an edit made
      // just before leaving) gets iOS's background-task window to finish.
      // Expiry ends that window before the handler returns and cancels this sync.
      let window = await ExpiringUIBackgroundTask.begin("Poutine LAN sync")
      await window.run { [self] in
        _ = await self.performSync(call: call, deviceId: deviceId, repoPath: repoPath)
      }
    }
  }

  /// Run one continued-processing sync: progress follows the sync phases, the system's
  /// Cancel (expiration) cancels the work, and the task completes exactly once.
  @available(iOS 26.0, *)
  private func runContinuedSync(_ task: BGContinuedProcessingTask, call: CAPPluginCall, deviceId: String, repoPath: String?, peerName: String) {
    // isolation: the system task is updated from the sync task and completed exactly once.
    struct ContinuedTask: @unchecked Sendable {
      let task: BGContinuedProcessingTask
    }
    let continued = ContinuedTask(task: task)
    task.progress.totalUnitCount = 100
    bridgeState.withLockUnchecked { $0.continuedTask = task }
    let once = CompletionOnce<Bool> { [weak self] success in
      self?.bridgeState.withLockUnchecked { $0.continuedTask = nil }
      continued.task.setTaskCompleted(success: success)
    }
    let work = Task { [weak self] in
      guard let plugin = self else {
        once.call(false)
        return
      }
      let ok = await plugin.performSync(call: call, deviceId: deviceId, repoPath: repoPath)
      if ok { continued.task.progress.completedUnitCount = 100 }
      continued.task.updateTitle(ok ? "Synced with \(peerName)" : "Sync with \(peerName) didn't finish", subtitle: ok ? "Done" : "Try again when both devices are on the same network")
      once.call(ok && !Task.isCancelled)
    }
    task.expirationHandler = {
      work.cancel()
      once.call(false)
    }
  }

  /// The sync itself (primary or mounted vault); resolves or rejects `call`. The runtime
  /// reports the result to every bridge (`syncCompleted`), this one included.
  private func performSync(call: CAPPluginCall, deviceId: String, repoPath: String?) async -> Bool {
    do {
      // A vault mounted beside the primary syncs through its own engine.
      let mounted = try await mountedVaultForCall(repoPath)
      guard let pairedDevice = try PairingTrustKeychainStore.load().activePairedDevice(deviceId) else {
        call.reject("Device \(deviceId) is not a paired peer", code: ErrorCode.notFound)
        return false
      }
      // The engine runs over the persistent-connection topology (own it → reuse the leased
      // socket; peer owns it → push heads; none → dial) and reports the paths it changed.
      let completion = try await runtime.sync(
        with: pairedDevice,
        canonicalRepoPath: mounted.map { MountedVaultRegistry<MobileMountedVault>.canonicalPath($0.root) },
        initiator: clientId,
        joinVault: call.getBool("joinVault") == true
      )
      let result = completion.result
      call.resolve([
        "status": result.status.rawValue,
        "conflicts": result.conflicts.map { ["id": $0.id, "path": $0.path, "objectType": $0.objectType] as [String: Any] },
        "message": result.message as Any,
      ])
      return result.status == .complete
    } catch {
      call.reject(SyncErrorDescription.describe(error), code: ErrorCode.failed)
      return false
    }
  }

  /// Advertiser side: show a pairing code (QR + typed). Starts the transport, opens a
  /// single-use pairing session with a natively generated code, re-advertises over
  /// Bonjour with the public pairing identity, and returns the invitation the pairing
  /// screen shows. The code is never advertised.
  @objc func advertisePairing(_ call: CAPPluginCall) {
    guard let pairingSessionId = call.getString("pairingSessionId"),
          let nonce = call.getString("nonce") else {
      return call.reject("pairingSessionId and nonce are required.", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        runtime.publish(.progress(status: "Show pairing code: opening pairing session and advertising over Bonjour…", deviceId: nil))
        let engine = try await runtime.ensureStarted(claimedBy: clientId)
        let invitation = try await engine.advertisePairing(pairingSessionId: pairingSessionId, nonce: nonce).invitation
        runtime.publish(.progress(status: "Showing pairing code; waiting for the other device…", deviceId: nil))
        let uri = invitation.uri
        call.resolve(["ok": true, "invitation": [
          "pairingSessionId": invitation.pairingSessionId,
          "uri": uri,
          "code": invitation.groupedCode,
          "qrModules": qrRenderer.modules(for: uri) ?? [],
        ] as [String: Any]])
      } catch {
        let failure = PairingAdvertiseFailure(error: error)
        runtime.publish(failure.event)
        call.reject(failure.rejectMessage, code: ErrorCode.failed)
      }
    }
  }

  /// Responder side: pair from a scanned QR payload (pins its key fingerprint) or a typed
  /// code. The code alone finds the advertiser through the engine's own Bonjour discovery.
  @objc func pair(_ call: CAPPluginCall) {
    guard let pairingCode = call.getString("pairingCode") else {
      return call.reject("Scan the other device's pairing QR code or type its pairing code.", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        let engine = try await runtime.ensureStarted(claimedBy: clientId)
        let peer = try await engine.pair(pairingCode: pairingCode)
        call.resolve(["accepted": true, "deviceId": peer.id, "message": "Paired with \(peer.name)"])
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// Scan another device's pairing QR code with the camera, presented over THIS bridge's
  /// window. Resolves the raw payload, or cancelled when the user closes the scanner.
  @objc func scanPairingCode(_ call: CAPPluginCall) {
    Task { @MainActor in
      guard let presenter = UIViewController.topmost(from: bridge?.viewController) else {
        return call.reject("The QR scanner can't be shown right now. Type the code instead.", code: ErrorCode.unavailable)
      }
      let scanner = PairingQrScanner()
      do {
        if let payload = try await scanner.scan(from: presenter) {
          call.resolve(["cancelled": false, "payload": payload])
        } else {
          call.resolve(["cancelled": true])
        }
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? error.localizedDescription, code: ErrorCode.deniedPermission(error) ?? ErrorCode.failed)
      }
    }
  }

  /// The user's auto-sync switch, from any window: the runtime's engines (shared by every
  /// window) start or stop syncing on their own.
  @objc func setAutoSyncEnabled(_ call: CAPPluginCall) {
    guard let enabled = call.getBool("enabled") else { return call.reject("enabled is required", code: ErrorCode.invalidRequest) }
    runtime.setAutoSyncEnabled(enabled)
    call.resolve(["ok": true, "enabled": enabled])
  }

  // MARK: - Remote Sync (docs/shared-vaults-design.md, decision 5)

  @objc func remoteTokenStatus(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), PoutineRemoteSyncRuntime.keychainKey(vaultKey) != nil else {
      return call.reject("vaultKey is required", code: ErrorCode.invalidRequest)
    }
    call.resolve(["saved": PoutineRemoteSyncRuntime.storedToken(vaultKey) != nil])
  }

  @objc func setRemoteToken(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), let token = call.getString("token") else {
      return call.reject("vaultKey and token are required", code: ErrorCode.invalidRequest)
    }
    do {
      try PoutineRemoteSyncRuntime.saveToken(token, vaultKey: vaultKey)
      call.resolve(["ok": true])
    } catch {
      call.reject((error as? LocalizedError)?.errorDescription ?? "Unable to save the token in the Keychain.", code: ErrorCode.failed)
    }
  }

  @objc func deleteRemoteToken(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey") else { return call.reject("vaultKey is required", code: ErrorCode.invalidRequest) }
    PoutineRemoteSyncRuntime.deleteToken(vaultKey: vaultKey)
    call.resolve(["ok": true])
  }

  @objc func setRemoteSyncConfig(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), let remoteUrl = call.getString("remoteUrl") else {
      return call.reject("vaultKey and remoteUrl are required", code: ErrorCode.invalidRequest)
    }
    let username = call.getString("username") ?? ""
    Task {
      await PoutineRemoteSyncRuntime.shared.configure(vaultKey: vaultKey, remoteUrl: remoteUrl, username: username)
      call.resolve(["ok": true])
    }
  }

  @objc func remoteSyncNow(_ call: CAPPluginCall) {
    let pushOnly = call.getBool("pushOnly") ?? false
    Task {
      do {
        let summary = try await PoutineRemoteSyncRuntime.shared.round(pushOnly: pushOnly)
        var result: [String: Any] = ["status": summary.status.rawValue, "message": summary.message, "readOnly": summary.readOnly]
        if let head = summary.pushedHead { result["pushedHead"] = head }
        call.resolve(result)
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? "Remote Sync failed.", code: ErrorCode.failed)
      }
    }
  }

  @objc func remoteSyncVerify(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), let remoteUrl = call.getString("remoteUrl") else {
      return call.reject("vaultKey and remoteUrl are required", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        let status = try await PoutineRemoteSyncRuntime.shared.verify(vaultKey: vaultKey, remoteUrl: remoteUrl, username: call.getString("username") ?? "", token: call.getString("token"))
        switch status {
        case .empty: call.resolve(["status": "empty", "message": "The remote is empty and will be initialized by the first sync."])
        case .matched: call.resolve(["status": "matched", "message": "The remote already syncs this vault."])
        }
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? "The remote was refused.", code: ErrorCode.failed)
      }
    }
  }

  @objc func eraseRemoteNoteHistory(_ call: CAPPluginCall) {
    guard let objectPath = call.getString("objectPath") else { return call.reject("objectPath is required", code: ErrorCode.invalidRequest) }
    let previewOnly = call.getBool("previewOnly") ?? false
    Task {
      do {
        let summary = try await PoutineRemoteSyncRuntime.shared.erase(objectPath: objectPath, previewOnly: previewOnly)
        var result: [String: Any] = ["status": summary.status.rawValue, "message": summary.message]
        if let count = summary.rewrittenCommits { result["rewrittenCommits"] = count }
        call.resolve(result)
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? "The history erase failed.", code: ErrorCode.failed)
      }
    }
  }

  /// This bridge no longer needs the transport; it stops once no other window uses it
  /// (the next start then builds clean stacks).
  @objc func stopSyncTransport(_ call: CAPPluginCall) {
    let stopped = runtime.stopTransport(claimedBy: clientId)
    call.resolve(["ok": true, "stopped": stopped])
  }

  /// Best-effort: tell a still-paired peer to unpair us too, by opening a connection and
  /// sending a signed unpair notice. Must run BEFORE the local revoke so the connection
  /// can still authenticate as a paired peer. Resolves noticeSent=false (never rejects)
  /// when the peer is offline/unreachable so the caller's local revoke proceeds.
  @objc func notifyUnpair(_ call: CAPPluginCall) {
    guard let deviceId = call.getString("deviceId") else { return call.reject("deviceId is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        guard let peer = try PairingTrustKeychainStore.load().activePairedDevice(deviceId) else {
          return call.resolve(["ok": true, "noticeSent": false])
        }
        let engine = try await runtime.ensureStarted(claimedBy: clientId)
        do {
          try await engine.sendUnpairNotice(to: peer, reason: "revoked")
          runtime.publish(.progress(status: "Sent unpair notice to \(peer.name).", deviceId: deviceId))
          call.resolve(["ok": true, "noticeSent": true])
        } catch {
          runtime.publish(.progress(status: "Couldn't reach \(peer.name) to send an unpair notice; it will need to unpair manually.", deviceId: deviceId))
          call.resolve(["ok": true, "noticeSent": false])
        }
      } catch {
        call.resolve(["ok": true, "noticeSent": false])
      }
    }
  }

  /// Set the user's typed device name (Device Name input). Persisted so the
  /// advertise/pairing/heads name uses it instead of the auto "iPhone (iOS …)"; blank
  /// clears it back to the auto name. Re-advertises live if running.
  @objc func setLocalDeviceName(_ call: CAPPluginCall) {
    MobileRuntimeStore.setCustomDeviceName(call.getString("name") ?? "")
    Task {
      let deviceName = await store.deviceName
      runtime.setLocalDeviceName(deviceName)
      call.resolve(["ok": true, "name": deviceName])
    }
  }

  // MARK: - Sync when I get home (L2)

  @objc func getHomeArrival(_ call: CAPPluginCall) {
    Task { call.resolve(Self.homeArrivalPayload(await PoutineHomeArrival.controller.reconcileAuthorization())) }
  }

  @objc func setHomeArrivalEnabled(_ call: CAPPluginCall) {
    guard let enabled = call.getBool("enabled") else { return call.reject("enabled is required", code: ErrorCode.invalidRequest) }
    Task { call.resolve(Self.homeArrivalPayload(await PoutineHomeArrival.controller.setEnabled(enabled))) }
  }

  @objc func setHomeToCurrentLocation(_ call: CAPPluginCall) {
    Task {
      do {
        call.resolve(Self.homeArrivalPayload(try await PoutineHomeArrival.controller.setHomeToCurrentLocation()))
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  private static func homeArrivalPayload(_ state: HomeArrivalState) -> [String: Any] {
    ["enabled": state.enabled, "homeSet": state.homeSet, "authorization": state.authorization.rawValue, "locationRevoked": state.locationRevoked]
  }

  // MARK: - Wake-on-LAN (L2)

  /// Wake a paired Mac that sleeps on Ethernet (see `PoutineLanSyncRuntime.wakeSleepingMac`).
  @objc func wakePeer(_ call: CAPPluginCall) {
    guard let deviceId = call.getString("deviceId") else { return call.reject("deviceId is required", code: ErrorCode.invalidRequest) }
    Task {
      switch await PoutineLanSyncRuntime.wakeSleepingMac(deviceId, claimedBy: clientId) {
      case .reachable:
        call.resolve(["woke": true])
      case .noEthernetAddress:
        call.resolve(["woke": false, "reason": "no-ethernet"])
      case .sendFailed(let message):
        call.resolve(["woke": false, "reason": "send-failed: \(message)"])
      case .timedOut:
        call.resolve(["woke": false, "reason": "timed-out"])
      }
    }
  }

  // MARK: - Secured LAN Ollama (decision 8)

  /// One Ollama API call to a PAIRED device's local Ollama over the encrypted LAN
  /// sync link (`LanSyncEngine.ollamaRequest`); never a plain-HTTP Ollama port. The reply
  /// streams as `ollamaReply` events (`LanOllamaRelayCall.drive`: status, then numbered
  /// base64 pieces); the call resolves with the status and the piece count once it ended.
  @objc func ollamaRequest(_ call: CAPPluginCall) {
    guard let requestId = call.getString("requestId"), let deviceId = call.getString("deviceId"),
          let method = call.getString("method"), let path = call.getString("path") else {
      return call.reject("requestId, deviceId, method and path are required", code: ErrorCode.invalidRequest)
    }
    let body = Data((call.getString("body") ?? "").utf8)
    ollamaCalls.start(requestId) { [weak self] in
      guard let self else { return }
      do {
        let engine = try await self.runtime.ensureStarted(claimedBy: self.clientId)
        let reply = try await engine.ollamaRequest(method: method, path: path, body: body, to: deviceId)
        let outcome = try await LanOllamaRelayCall.drive(reply) { event in
          self.notifyListeners("ollamaReply", data: event.listenerData(requestId: requestId))
        }
        call.resolve(["status": outcome.status, "pieces": outcome.pieces])
      } catch {
        call.reject(LanOllamaRelayCall.failureReason(for: error), code: ErrorCode.failed)
      }
    }
  }

  /// Stop a relayed Ollama call: cancelling its task ends the reply's iteration, which sends
  /// the serving device a cancel (it stops its local request).
  @objc func cancelOllamaRequest(_ call: CAPPluginCall) {
    guard let requestId = call.getString("requestId") else { return call.reject("requestId is required", code: ErrorCode.invalidRequest) }
    ollamaCalls.cancel(requestId)
    call.resolve(["ok": true])
  }

  // MARK: - Vaults mounted beside the primary (multi-vault runtime)

  /// Give a vault mounted with PoutineVault.mountVault its own LAN engine (shared by every
  /// window that mounts it).
  @objc func addRepo(_ call: CAPPluginCall) {
    guard let repoPath = call.getString("repoPath"), !repoPath.isEmpty else { return call.reject("repoPath is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        guard let vault = try await mountedVaultForCall(repoPath) else {
          // The primary vault already syncs through the primary engine.
          return call.resolve(["ok": true, "repoPath": repoPath])
        }
        try await runtime.addRepo(MountedVaultRegistry<MobileMountedVault>.canonicalPath(vault.root), claimedBy: clientId)
        var result: [String: Any] = ["ok": true, "repoPath": vault.root.path]
        if let vaultId = VaultIdentity.readVaultId(vaultRoot: vault.root) { result["vaultId"] = vaultId }
        call.resolve(result)
      } catch {
        call.reject(SyncErrorDescription.describe(error), code: ErrorCode.failed)
      }
    }
  }

  /// This window no longer uses a mounted vault; its engine stops once no window does.
  @objc func removeRepo(_ call: CAPPluginCall) {
    guard let repoPath = call.getString("repoPath"), !repoPath.isEmpty else { return call.reject("repoPath is required", code: ErrorCode.invalidRequest) }
    runtime.removeRepo(MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: repoPath)), claimedBy: clientId)
    call.resolve(["ok": true])
  }

  /// The user removed this vault from the device's list: it is unmounted and its `vault-id.yaml` goes.
  @objc func forgetRepo(_ call: CAPPluginCall) {
    guard let repoPath = call.getString("repoPath"), !repoPath.isEmpty else { return call.reject("repoPath is required", code: ErrorCode.invalidRequest) }
    do {
      try runtime.forgetRepo(MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: repoPath)), claimedBy: clientId)
      call.resolve(["ok": true])
    } catch {
      call.reject(SyncErrorDescription.describe(error), code: ErrorCode.failed)
    }
  }

  /// The mounted vault a call names (nil = the primary vault); refuses an unmounted root.
  private func mountedVaultForCall(_ repoPath: String?) async throws -> MobileMountedVault? {
    guard let repoPath, !repoPath.isEmpty else { return nil }
    let primary = await store.vaultRoot
    if MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: repoPath))
      == MountedVaultRegistry<MobileMountedVault>.canonicalPath(primary) { return nil }
    guard let vault = MobileMountedVaults.registry.context(for: repoPath) else {
      throw MountedVaultRegistryError.notMounted(repoPath)
    }
    return vault
  }

  // MARK: - Runtime events → this bridge's listeners

  /// Map the runtime's events onto the JS event names/shapes. Engine events go out in the
  /// CANONICAL renderer shape (one `lanSyncEvent`, via the shared LanSyncEventCanonical
  /// encoder, tagged for a mounted vault); the rest are command-path messages. A sync this
  /// bridge didn't ask for (another window's, or a background catch-up's) is `passive`.
  private func deliver(_ event: LanSyncRuntimeEvent) {
    switch event {
    case let .engine(engineEvent, vault):
      if vault.isPrimary { followContinuedSync(engineEvent) }
      guard let canonical = LanSyncEventCanonical.encode(engineEvent) else { return }
      // Every event names its vault, the primary's too: the renderer routes it by id and root,
      // so an event of the vault that just stopped being the primary never lands on the new one.
      notifyListeners("lanSyncEvent", data: canonical.tagged(repoPath: vault.repoPath, vaultId: vault.vaultId).asJSONObject())
    case let .progress(status, deviceId):
      var data: [String: Any] = ["status": status]
      if let deviceId { data["deviceId"] = deviceId }
      notifyListeners("syncProgress", data: data)
    case let .transportError(message, errorClass, advertiseFailure):
      notifyListeners("syncTransportError", data: LanSyncRuntimeEvent.transportErrorData(message: message, errorClass: errorClass, advertiseFailure: advertiseFailure))
    case let .syncCompleted(completion):
      notifyListeners("syncCompleted", data: completion.eventData(for: clientId))
    case let .backgroundCatchUpFinished(report):
      notifyListeners("syncProgress", data: ["status": "Background sync (\(report.trigger)) finished."])
    }
  }

  /// The system progress of this bridge's continued "Sync now" follows the sync phases.
  private func followContinuedSync(_ event: LanSyncEngineEvent) {
    guard case let .progress(status?, _, _, _, _) = event, #available(iOS 26.0, *),
          let task = bridgeState.withLockUnchecked({ $0.continuedTask }) as? BGContinuedProcessingTask,
          let units = LanContinuedSync.progressUnits(for: status) else { return }
    task.progress.completedUnitCount = max(task.progress.completedUnitCount, units)
    task.updateTitle(task.title, subtitle: status.rawValue.replacingOccurrences(of: "_", with: " ").capitalized)
  }

}

/// A `beginBackgroundTask` window, ended exactly once (when `run` finishes, `end` is called, or iOS expires it).
/// Expiry cancels the work and ends the assertion before the handler returns.
@MainActor
final class ExpiringUIBackgroundTask {
  private let holder: DrainLikeAssertion
  private let work: ExpiringBackgroundWork

  static func begin(_ name: String) -> ExpiringUIBackgroundTask {
    let window = ExpiringUIBackgroundTask()
    window.holder.store(UIApplication.shared.beginBackgroundTask(withName: name) { [work = window.work] in
      work.expire()
    })
    return window
  }

  private init() {
    let holder = DrainLikeAssertion()
    self.holder = holder
    work = ExpiringBackgroundWork {
      let raw = holder.take()
      guard raw != UIBackgroundTaskIdentifier.invalid.rawValue else { return }
      if Thread.isMainThread {
        MainActor.assumeIsolated {
          UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: raw))
        }
      } else {
        DispatchQueue.main.sync {
          MainActor.assumeIsolated {
            UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: raw))
          }
        }
      }
    }
  }

  func run(_ body: @escaping @Sendable () async -> Void) async {
    await work.run(body)
  }

  /// The sync settled. Ends the assertion; expiry may already have ended it.
  func end() {
    work.finish()
  }
}

private final class DrainLikeAssertion: Sendable {
  private let raw = Mutex(UIBackgroundTaskIdentifier.invalid.rawValue)

  func store(_ identifier: UIBackgroundTaskIdentifier) {
    raw.withLock { $0 = identifier.rawValue }
  }

  func take() -> Int {
    raw.withLock { raw in
      let value = raw
      raw = UIBackgroundTaskIdentifier.invalid.rawValue
      return value
    }
  }
}
