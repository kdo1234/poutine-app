import Capacitor
import Foundation
import os
import PoutineCapture
import PoutineMobileCore

private typealias ErrorCode = NativePluginContracts.PoutineCapture.ErrorCode

/// Capacitor plugin for quick capture (Q1): typed and recorded captures go
/// through the zero-loss outbox; the pending list, "Make note", discard and
/// the Capture vault setting live here. Contract:
/// shared/contracts/native/plugins/PoutineCapture.json.
// isolation: the listener and web view key are held in a lock-protected state; the CAPPlugin base is not Sendable.
@objc(PoutineCapturePlugin)
public final class PoutineCapturePlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineCapturePlugin"
  @objc public let jsName = "PoutineCapture"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "captureText", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "startRecording", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "stopRecording", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "cancelRecording", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getRecordingState", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listCaptures", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "processCaptures", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "makeNote", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "discardCapture", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getCaptureSettings", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setCaptureSettings", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setCaptureContext", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "takeDeepLinks", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setOpenVault", returnType: CAPPluginReturnPromise),
  ]

  private var runtime: QuickCaptureRuntime { .shared }
  /// This web view's key in the process's capture context (one plugin instance per web view).
  private let windowKey = UUID().uuidString
  /// This web view's listener and its id in the process's deep link inbox.
  private struct State {
    var listenerId: UUID?
    var webViewKey = ""
  }
  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  override public func load() {
    let key = webViewVaultClaimant()
    let id = runtime.addListener { [weak self] event in
      guard let self else { return }
      switch event {
      case .recording(let snapshot):
        self.notifyListeners("recordingState", data: Self.recordingPayload(snapshot))
      case .capturesChanged:
        self.notifyListeners("capturesChanged", data: [:])
      }
    }
    state.withLockUnchecked { s in
      s.webViewKey = key
      s.listenerId = id
    }
  }

  deinit {
    let (listenerId, webViewKey) = state.withLockUnchecked { ($0.listenerId, $0.webViewKey) }
    if let listenerId { QuickCaptureRuntime.shared.removeListener(listenerId) }
    QuickCaptureRuntime.shared.withdrawContext(window: windowKey)
    WebLayerDeepLinkInbox.shared.drop(webViewKey)
  }

  /// The `poutine://` links queued for this web view (`WebLayerDeepLinkInbox`): the page takes
  /// them when it starts and when native signals one arrived, so none is lost to a page that
  /// was not listening yet (a cold launch from a link).
  @objc func takeDeepLinks(_ call: CAPPluginCall) {
    let links = WebLayerDeepLinkInbox.shared.take(for: state.withLockUnchecked { $0.webViewKey })
    call.resolve(["links": links.map { ["url": $0.url, "path": $0.path, "query": $0.query] }])
  }

  /// Contract doc: shared/contracts/native/plugins/PoutineCapture.json setOpenVault.
  @objc func setOpenVault(_ call: CAPPluginCall) {
    WebLayerDeepLinkInbox.shared.setOpenVault(call.getString("vaultId") ?? "", for: state.withLockUnchecked { $0.webViewKey })
    call.resolve(["ok": true])
  }

  @objc func captureText(_ call: CAPPluginCall) {
    let text = call.getString("text") ?? ""
    let target = call.getString("target").flatMap(CaptureTarget.init(rawValue:))
    let projectId = call.getString("projectId")
    do {
      let item = try runtime.captureText(text, target: target, projectId: projectId, source: "in_app")
      var response: [String: Any] = ["id": item.id]
      if item.target == .task { response["taskId"] = CaptureObjectIds(captureId: item.id).task }
      call.resolve(response)
    } catch {
      call.reject(CaptureOutboxError.userMessage(for: error), code: ErrorCode.failed)
    }
  }

  @objc func startRecording(_ call: CAPPluginCall) {
    let target = call.getString("target").flatMap(CaptureTarget.init(rawValue:))
    Task {
      do {
        let id = try await runtime.startRecording(source: "in_app", target: target)
        call.resolve(["id": id])
      } catch {
        call.reject(CaptureOutboxError.userMessage(for: error), code: ErrorCode.deniedPermission(error) ?? ErrorCode.failed)
      }
    }
  }

  @objc func stopRecording(_ call: CAPPluginCall) {
    Task {
      if let id = await runtime.stopRecording() {
        call.resolve(["id": id])
      } else {
        call.resolve([:])
      }
    }
  }

  @objc func cancelRecording(_ call: CAPPluginCall) {
    Task {
      await runtime.cancelRecording()
      call.resolve(["ok": true])
    }
  }

  @objc func getRecordingState(_ call: CAPPluginCall) {
    call.resolve(Self.recordingPayload(runtime.recordingSnapshot))
  }

  @objc func listCaptures(_ call: CAPPluginCall) {
    let rows = runtime.outbox.allItems().reversed().map(Self.row)
    call.resolve(["captures": rows])
  }

  @objc func processCaptures(_ call: CAPPluginCall) {
    Task {
      let report = await runtime.processNow()
      call.resolve([
        "saved": report.saved,
        "failed": report.failed.count,
        "waitingForUnlock": report.waitingForUnlock,
        "waitingForVault": report.waitingForVault,
      ])
    }
  }

  @objc func makeNote(_ call: CAPPluginCall) {
    guard let id = call.getString("id") else { return call.reject("id is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        try await runtime.makeNote(id: id)
        call.resolve(["ok": true])
      } catch {
        call.reject(CaptureOutboxError.userMessage(for: error), code: ErrorCode.failed)
      }
    }
  }

  @objc func discardCapture(_ call: CAPPluginCall) {
    guard let id = call.getString("id") else { return call.reject("id is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        try await runtime.discard(id: id)
        call.resolve(["ok": true])
      } catch {
        call.reject(CaptureOutboxError.userMessage(for: error), code: ErrorCode.failed)
      }
    }
  }

  @objc func getCaptureSettings(_ call: CAPPluginCall) {
    let settings = runtime.settings
    var payload: [String: Any] = [
      "vaults": settings.context.vaults.map { ["root": $0.root, "name": $0.name] },
    ]
    if let root = settings.captureVaultRoot { payload["captureVaultRoot"] = root }
    if let root = settings.lastUsedVaultRoot { payload["lastUsedVaultRoot"] = root }
    if let root = settings.resolvedVaultRoot { payload["resolvedVaultRoot"] = root }
    call.resolve(payload)
  }

  @objc func setCaptureSettings(_ call: CAPPluginCall) {
    let root = call.getString("captureVaultRoot") ?? ""
    runtime.settings.captureVaultRoot = root.isEmpty ? nil : root
    runtime.processSoon()
    call.resolve(["ok": true])
  }

  /// This web view's vaults, published under its own key: the process's one context owner
  /// merges every window's (APP-5), and the Share sheet's projects come from the device index
  /// per vault, never from a window.
  @objc func setCaptureContext(_ call: CAPPluginCall) {
    let vaults = (call.getArray("vaults") as? [[String: Any]] ?? []).compactMap { entry -> CaptureVaultOption? in
      guard let root = entry["root"] as? String, !root.isEmpty else { return nil }
      let currentUserId = (entry["currentUserId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      return CaptureVaultOption(root: root, name: entry["name"] as? String ?? root, currentUserId: currentUserId)
    }
    runtime.publishContext(window: windowKey, vaults: vaults, lastUsedVaultRoot: call.getString("lastUsedVaultRoot"))
    call.resolve(["ok": true])
  }

  private static func recordingPayload(_ snapshot: QuickCaptureRecordingSnapshot) -> [String: Any] {
    var payload: [String: Any] = ["state": snapshot.state, "elapsed": snapshot.elapsed, "level": snapshot.level]
    if let id = snapshot.id { payload["id"] = id }
    if let message = snapshot.message { payload["message"] = message }
    return payload
  }

  private static func row(_ item: CaptureItem) -> [String: Any] {
    let title = item.target == .source
      ? (item.title ?? item.url ?? "Link")
      : (CaptureTitle.firstSentence(of: item.text).isEmpty ? (item.audio != nil ? "Voice capture" : "Capture") : CaptureTitle.firstSentence(of: item.text))
    var row: [String: Any] = [
      "id": item.id,
      "createdAt": item.createdAt.timeIntervalSince1970 * 1_000,
      "source": item.source,
      "target": item.target.rawValue,
      "state": item.state.rawValue,
      "title": title,
      "text": item.text,
      "hasAudio": item.audio != nil,
      "attachmentCount": item.attachments.count,
      "attempts": item.attempts,
    ]
    if let url = item.url { row["url"] = url }
    if let error = item.lastError { row["lastError"] = error }
    if let code = item.lastErrorCode { row["lastErrorCode"] = code }
    if let notice = item.notice { row["notice"] = notice }
    if let saved = item.saved {
      row["objectId"] = saved.objectId
      row["vaultRoot"] = saved.vaultRoot
    }
    return row
  }
}
