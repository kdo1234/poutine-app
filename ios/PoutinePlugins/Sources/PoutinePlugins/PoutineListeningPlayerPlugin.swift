import Capacitor
import Foundation
import os
import PoutineListeningCore
import PoutineMobileCore
import PoutineCapture

private typealias ErrorCode = NativePluginContracts.PoutineListeningPlayer.ErrorCode

/// Capacitor plugin for the Learn listening player (slice D of
/// docs/learn/listening-mode-design.md). The web layer hands it a
/// `ListeningProgram`; native code plays it (so it keeps going with the
/// phone locked), and JS drains the persisted event log when it comes back.
/// Contract: shared/contracts/native/plugins/PoutineListeningPlayer.json;
/// TS wrapper: src/learn/listening/listeningPlayerNative.ts.
///
/// One instance per bridge (iPad window) over the process's one player and its one audio
/// session (APP-5, `AudioSessionOwner`): `load` and `command` act for this window's claim, and
/// reject with `AUDIO_SESSION_BUSY` when they would play while a recording holds the session.
/// `stateChange` and `audioSessionState` go to every window. A window that closes leaves the
/// walk playing (the headphones, lock screen and Watch still drive it).
// isolation: the listener and subscription are held in a lock-protected state; the CAPPlugin base is not Sendable.
@objc(PoutineListeningPlayerPlugin)
public final class PoutineListeningPlayerPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineListeningPlayerPlugin"
  @objc public let jsName = "PoutineListeningPlayer"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "command", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setSpeed", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "drainEvents", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "unload", returnType: CAPPluginReturnPromise),
  ]

  /// This window's claim on the process's audio session.
  private let claimant = UUID()
  private struct State {
    var listenerId: UUID?
    var sessionSubscription: NativeEventFanout<AudioSessionClaim?>.Subscription?
  }
  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  override public func load() {
    let webRoot = bridge?.config.appLocation
    let claimant = claimant
    let subscription = AudioSessionOwner.shared.events.subscribe { [weak self] holder in
      var data: [String: Any] = ["state": holder == nil ? "free" : holder?.owner == claimant ? "this-window" : "elsewhere"]
      if let kind = holder?.kind { data["kind"] = kind.rawValue }
      self?.notifyListeners("audioSessionState", data: data)
    }
    state.withLockUnchecked { $0.sessionSubscription = subscription }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        let runtime = ListeningPlayerRuntime.shared
        if let webRoot { runtime.webRoot = webRoot }
        let id = runtime.addListener { [weak self] snapshot in
          self?.notifyListeners("stateChange", data: Self.payload(snapshot))
        }
        self?.state.withLockUnchecked { $0.listenerId = id }
      }
    }
  }

  deinit {
    let (sessionSubscription, listenerId) = state.withLockUnchecked { ($0.sessionSubscription, $0.listenerId) }
    if let sessionSubscription { AudioSessionOwner.shared.events.unsubscribe(sessionSubscription) }
    if let listenerId {
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          ListeningPlayerRuntime.shared.removeListener(listenerId)
        }
      }
    }
  }

  @objc func load(_ call: CAPPluginCall) {
    guard let raw = call.getObject("program") else {
      call.reject("program is required", code: ErrorCode.invalidRequest)
      return
    }
    let program: ListeningProgram
    do {
      program = try ListeningProgram.decode(JSONSerialization.data(withJSONObject: raw))
    } catch {
      call.reject("Invalid listening program: \(error.localizedDescription)", code: ErrorCode.invalidRequest)
      return
    }
    let audioBaseUrl = call.getString("audioBaseUrl")
    let autoplay = call.getBool("autoplay") ?? true
    let resume = call.getObject("resume").flatMap(Self.position)
    let claimant = claimant
    onMain(call) { runtime in
      try runtime.load(program, audioBaseUrl: audioBaseUrl, autoplay: autoplay, resume: resume, claimant: claimant)
    }
  }

  @objc func command(_ call: CAPPluginCall) {
    let name = call.getString("name") ?? ""
    guard let command = ListeningCommand(rawValue: name) else {
      call.reject("Unknown listening command: \(name)", code: ErrorCode.invalidRequest)
      return
    }
    let claimant = claimant
    onMain(call) { runtime in try runtime.command(command, claimant: claimant) }
  }

  @objc func setSpeed(_ call: CAPPluginCall) {
    guard let rate = call.getDouble("rate") else {
      call.reject("rate is required", code: ErrorCode.invalidRequest)
      return
    }
    onMain(call) { runtime in runtime.setSpeed(rate) }
  }

  @objc func state(_ call: CAPPluginCall) {
    onMain(call) { runtime in runtime.snapshot }
  }

  @objc func unload(_ call: CAPPluginCall) {
    onMain(call) { runtime in runtime.unload() }
  }

  @objc func drainEvents(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        let events = ListeningPlayerRuntime.shared.drainEvents()
        call.resolve(["events": events.compactMap(Self.jsonObject)])
      }
    }
  }

  // MARK: Helpers

  /// Runs `body` on the player; a start refused while a recording holds the audio session
  /// rejects with `AUDIO_SESSION_BUSY` (the web layer shows why it is not playing).
  private func onMain(_ call: CAPPluginCall, _ body: @escaping @MainActor (ListeningPlayerRuntime) throws -> ListeningPlayerSnapshot) {
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        do {
          let snapshot = try body(ListeningPlayerRuntime.shared)
          call.resolve(Self.payload(snapshot))
        } catch let busy as AudioSessionBusyError {
          call.reject(busy.localizedDescription, code: ErrorCode.audioSessionBusy)
        } catch {
          call.reject(error.localizedDescription, code: ErrorCode.failed)
        }
      }
    }
  }

  static func payload(_ snapshot: ListeningPlayerSnapshot) -> [String: Any] {
    jsonObject(snapshot) ?? [:]
  }

  private static func jsonObject(_ value: some Encodable) -> [String: Any]? {
    guard let data = SurfacedMobileFailure.optional("plugin.poutine_listening_player_plugin.encode_148", { try JSONEncoder().encode(value) })else { return nil }
    return (SurfacedMobileFailure.optional("plugin.poutine_listening_player_plugin.decode_149", { try JSONSerialization.jsonObject(with: data) })) as? [String: Any]
  }

  private static func position(_ object: JSObject) -> ListeningPosition? {
    guard let data = SurfacedMobileFailure.optional("plugin.poutine_listening_player_plugin.encode_153", { try JSONSerialization.data(withJSONObject: object) })else { return nil }
    return SurfacedMobileFailure.optional("plugin.poutine_listening_player_plugin.decode_154", { try JSONDecoder().decode(ListeningPosition.self, from: data) })
  }
}
