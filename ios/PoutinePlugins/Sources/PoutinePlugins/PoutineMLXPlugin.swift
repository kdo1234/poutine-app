import Foundation
import Synchronization
import Capacitor
import UIKit
@preconcurrency import PoutineMobileCore
import PoutineSyncCore

private typealias ErrorCode = NativePluginContracts.PoutineMLX.ErrorCode

/// Capacitor plugin for on-device MLX model management and inference.
///
/// JS name: "PoutineMLX"
///
/// Model state machine: notInstalled → downloading → installed → loading → loaded → error
/// Downloads are user-initiated and must show storage size before proceeding (App Store requirement).
///
/// One instance per bridge (per iPad window). Model residency (`SingleModelResidency`) and the
/// model states are per process (`PoutineMLXModels`), so every state change reaches every
/// window (`modelStateChanged`), whichever window caused it, and a memory warning unloads once.
// isolation: the subscription is written in load and cleared in deinit; callbacks only notify.
@objc(PoutineMLXPlugin)
public class PoutineMLXPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineMLXPlugin"
  @objc public let jsName = "PoutineMLX"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "listModels", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getModelState", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "downloadModel", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "deleteModel", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "warmModel", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "unloadModel", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "runPrompt", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "cancelDownload", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getHuggingFaceSource", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setHuggingFaceSource", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "testHuggingFaceSource", returnType: CAPPluginReturnPromise),
  ]

  private let store = MobileRuntimeStore.shared
  private var modelStates: ModelStateManager { PoutineMLXModels.states }
  private var subscription: NativeEventFanout<MLXModelStateEvent>.Subscription?
  private let downloads = MLXDownloadTasks()

  public override func load() {
    super.load()
    subscription = PoutineMLXModels.events.subscribe { [weak self] event in
      var data: [String: Any] = ["modelId": event.modelId, "state": event.state]
      if let errorMessage = event.errorMessage { data["errorMessage"] = errorMessage }
      self?.notifyListeners("modelStateChanged", data: data)
    }
  }

  deinit {
    if let subscription { PoutineMLXModels.events.unsubscribe(subscription) }
  }

  // MARK: listModels

  @objc func listModels(_ call: CAPPluginCall) {
    Task {
      let states = await modelStates.allStates()
      var models: [[String: Any]] = []
      for model in MobileModelCatalog.bundledModels {
        var row: [String: Any] = [
          "id": model.id,
          "displayName": model.displayName,
          "requiresDownload": model.requiresDownload,
          "state": states[model.id] ?? "notInstalled",
        ]
        // The Components table's Size and Version columns (only what is on disk).
        if let footprint = await modelStates.footprint(for: model.id) {
          row["sizeOnDiskBytes"] = footprint.sizeOnDiskBytes
          if let version = footprint.version { row["version"] = version }
        }
        models.append(row)
      }
      call.resolve(["models": models])
    }
  }

  // MARK: Hugging Face source (Settings → Components → Download sources)

  private func sourcePayload(_ source: MobileHuggingFaceSource) -> [String: Any] {
    var data: [String: Any] = ["defaultUrl": MobileHuggingFaceSource.defaultEndpoint.absoluteString, "tokenSaved": source.token != nil]
    if let endpoint = source.endpoint { data["url"] = endpoint.absoluteString }
    if let origin = source.tokenOrigin { data["tokenOrigin"] = origin }
    return data
  }

  @objc func getHuggingFaceSource(_ call: CAPPluginCall) {
    call.resolve(sourcePayload(MobileHuggingFaceSourceStore.device.load()))
  }

  /// Download sources → Test: downloads the default model's config.json through the saved source.
  @objc func testHuggingFaceSource(_ call: CAPPluginCall) {
    Task {
      let result = await MobileHuggingFaceSourceTest.run(source: MobileHuggingFaceSourceStore.device.load())
      call.resolve(["ok": result.ok, "host": result.host, "message": result.message])
    }
  }

  /// `url` absent = Default; `token` absent = keep, "" = clear (the token never comes back).
  @objc func setHuggingFaceSource(_ call: CAPPluginCall) {
    do {
      call.resolve(sourcePayload(try MobileHuggingFaceSourceStore.device.save(url: call.getString("url"), token: call.getString("token"))))
    } catch {
      call.reject(error.localizedDescription, code: ErrorCode.failed)
    }
  }

  // MARK: getModelState

  @objc func getModelState(_ call: CAPPluginCall) {
    guard let modelId = call.getString("modelId") else { return call.reject("modelId is required", code: ErrorCode.invalidRequest) }
    Task {
      let state = await modelStates.state(for: modelId)
      call.resolve(["modelId": modelId, "state": state])
    }
  }

  // MARK: downloadModel

  @objc func downloadModel(_ call: CAPPluginCall) {
    guard let modelId = call.getString("modelId") else { return call.reject("modelId is required", code: ErrorCode.invalidRequest) }
    downloads.begin(modelId)
    let task = Task {
      do {
        await PoutineMLXModels.set("downloading", for: modelId)
        let runtime = try await store.requireRuntime()
        try Task.checkCancellation()
        try await runtime.modelRunner.downloadIfNeeded(modelId: modelId, source: MobileHuggingFaceSourceStore.device.load())
        if Task.isCancelled || downloads.isCancelled(modelId) {
          // Late success after cancel must not call markInstalled or publish over the cancel.
          let late = MLXDownloadResolution.lateSuccessAfterCancel()
          if late.markInstalled {
            try await modelStates.markInstalled(modelId: modelId)
          }
          call.reject("Cancelled.", code: ErrorCode.cancelled)
          return
        }
        let resolution = MLXDownloadResolution.resolve(.succeeded, completeInstallRemains: await completeInstallRemains(modelId))
        if resolution.markInstalled {
          try await modelStates.markInstalled(modelId: modelId)
        }
        if Task.isCancelled || downloads.isCancelled(modelId) {
          call.reject("Cancelled.", code: ErrorCode.cancelled)
          return
        }
        if let state = resolution.state {
          await PoutineMLXModels.set(state, for: modelId, errorMessage: resolution.errorMessage)
          call.resolve(["ok": true, "state": state])
        }
      } catch is CancellationError {
        await publishDownload(MLXDownloadResolution.resolve(.cancelled, completeInstallRemains: await completeInstallRemains(modelId)), modelId: modelId)
        call.reject("Cancelled.", code: ErrorCode.cancelled)
      } catch {
        // A failed first download publishes notInstalled and drops the partial Hub
        // tree. A marker or a complete snapshot stays installed.
        let resolution = MLXDownloadResolution.resolve(.failed(error.localizedDescription), completeInstallRemains: await completeInstallRemains(modelId))
        await publishDownload(resolution, modelId: modelId)
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
    downloads.store(task, for: modelId)
  }

  private func completeInstallRemains(_ modelId: String) async -> Bool {
    await modelStates.isInstalledOnDisk(modelId: modelId)
  }

  private func publishDownload(_ resolution: MLXDownloadResolution, modelId: String) async {
    if resolution.deletePartialCache {
      await modelStates.discardPartialDownload(modelId: modelId)
    }
    guard resolution.markInstalled == false else { return }
    if let state = resolution.state {
      await PoutineMLXModels.set(state, for: modelId, errorMessage: resolution.errorMessage)
    }
  }

  // MARK: deleteModel

  @objc func deleteModel(_ call: CAPPluginCall) {
    guard let modelId = call.getString("modelId") else { return call.reject("modelId is required", code: ErrorCode.invalidRequest) }
    Task {
      _ = await store.unloadLoadedModel(modelId: modelId)
      await modelStates.removeInstalledModel(modelId: modelId)
      await PoutineMLXModels.set("notInstalled", for: modelId)
      call.resolve(["ok": true])
    }
  }

  // MARK: warmModel

  @objc func warmModel(_ call: CAPPluginCall) {
    guard let modelId = call.getString("modelId") else { return call.reject("modelId is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        await PoutineMLXModels.set("loading", for: modelId)
        let runtime = try await store.requireRuntime()
        try await runtime.modelRunner.warm(modelId: modelId)
        await PoutineMLXModels.set("loaded", for: modelId)
        call.resolve(["ok": true, "state": "loaded"])
      } catch {
        await PoutineMLXModels.set("error", for: modelId)
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: unloadModel

  @objc func unloadModel(_ call: CAPPluginCall) {
    let modelId = call.getString("modelId")
    Task {
      await PoutineMLXModels.unloadModels(modelId: modelId, reason: "explicit")
      call.resolve(["ok": true])
    }
  }

  // MARK: runPrompt

  @objc func runPrompt(_ call: CAPPluginCall) {
    guard let modelId = call.getString("modelId"),
          let prompt = call.getString("prompt") else {
      return call.reject("modelId and prompt are required", code: ErrorCode.invalidRequest)
    }
    let maxNewTokens = call.getInt("maxNewTokens")
    let contextTokenLimit = call.getInt("contextTokenLimit")
    let options = MobileModelGenerationOptions(
      maxNewTokens: maxNewTokens,
      contextTokenLimit: contextTokenLimit,
      instructions: call.getString("instructions"),
      history: MobileModelGenerationOptions.history(from: call.getArray("history") as? [[String: Any]] ?? [])
    )
    Task {
      let optionDetails = generationOptionDetails(maxNewTokens: maxNewTokens, contextTokenLimit: contextTokenLimit)
      let root = await store.vaultRoot
      let started = Date()
      PoutineMLXModels.writeNativeMLXDiagnostic(
        root: root,
        event: "run_prompt_task_started",
        modelId: modelId,
        details: promptDetails(promptCharacters: prompt.count, optionDetails: optionDetails),
        memoryReason: "mlx_run_prompt_task_started"
      )
      do {
        PoutineMLXModels.writeNativeMLXDiagnostic(
          root: root,
          event: "require_runtime_start",
          modelId: modelId,
          details: promptDetails(promptCharacters: prompt.count, optionDetails: optionDetails),
          memoryReason: "mlx_require_runtime_start"
        )
        let runtime = try await store.requireRuntime()
        PoutineMLXModels.writeNativeMLXDiagnostic(
          root: root,
          event: "require_runtime_done",
          modelId: modelId,
          details: promptDetails(promptCharacters: prompt.count, optionDetails: optionDetails),
          memoryReason: "mlx_require_runtime_done"
        )
        PoutineMLXModels.writeNativeMLXDiagnostic(
          root: root,
          event: "respond_start",
          modelId: modelId,
          details: promptDetails(promptCharacters: prompt.count, optionDetails: optionDetails),
          memoryReason: "mlx_respond_start"
        )
        let sampler = Task {
          while !Task.isCancelled {
            let sampleOptionDetails = generationOptionDetails(maxNewTokens: maxNewTokens, contextTokenLimit: contextTokenLimit)
            PoutineMLXModels.writeNativeMLXDiagnostic(
              root: root,
              event: "respond_memory_sample",
              modelId: modelId,
              details: promptDetails(
                promptCharacters: prompt.count,
                optionDetails: sampleOptionDetails,
                extra: ["wallSeconds": Date().timeIntervalSince(started)]
              ),
              memoryReason: "mlx_respond_memory_sample"
            )
            try? await Task.sleep(nanoseconds: 1_000_000_000) // best-effort: a cancelled wait ends the pause
          }
        }
        defer { sampler.cancel() }
        let response = try await runtime.modelRunner.respond(modelId: modelId, prompt: prompt, options: options)
        PoutineMLXModels.writeNativeMLXDiagnostic(
          root: root,
          event: "respond_done",
          modelId: modelId,
          details: promptDetails(
            promptCharacters: prompt.count,
            optionDetails: optionDetails,
            extra: [
              "responseCharacters": response.text.count,
              "durationSeconds": response.durationSeconds,
              "wallSeconds": Date().timeIntervalSince(started),
            ]
          ),
          memoryReason: "mlx_respond_done"
        )
        call.resolve([
          "text": response.text,
          "modelId": response.modelId,
          "durationSeconds": response.durationSeconds,
        ])
      } catch {
        PoutineMLXModels.writeNativeMLXDiagnostic(
          root: root,
          event: "respond_error",
          modelId: modelId,
          details: promptDetails(
            promptCharacters: prompt.count,
            optionDetails: optionDetails,
            extra: [
              "wallSeconds": Date().timeIntervalSince(started),
              "error": error.localizedDescription,
            ]
          ),
          memoryReason: "mlx_respond_error"
        )
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  private func generationOptionDetails(maxNewTokens: Int?, contextTokenLimit: Int?) -> [String: Any] {
    var details: [String: Any] = [:]
    if let maxNewTokens { details["maxNewTokens"] = maxNewTokens }
    if let contextTokenLimit { details["contextTokenLimit"] = contextTokenLimit }
    return details
  }

  private func promptDetails(promptCharacters: Int, optionDetails: [String: Any], extra: [String: Any] = [:]) -> [String: Any] {
    var details = optionDetails
    details["promptCharacters"] = promptCharacters
    for (key, value) in extra { details[key] = value }
    return details
  }

  // MARK: cancelDownload

  @objc func cancelDownload(_ call: CAPPluginCall) {
    guard let modelId = call.getString("modelId") else { return call.reject("modelId is required", code: ErrorCode.invalidRequest) }
    downloads.cancel(modelId)
    Task {
      let resolution = MLXDownloadResolution.resolve(.cancelled, completeInstallRemains: await completeInstallRemains(modelId))
      await publishDownload(resolution, modelId: modelId)
      call.resolve(["ok": true])
    }
  }
}

private final class MLXDownloadTasks: Sendable {
  private struct State: Sendable {
    var tasks: [String: Task<Void, Never>] = [:]
    var cancelled: Set<String> = []
  }

  private let state = Mutex(State())

  func begin(_ modelId: String) {
    let previous = state.withLock { s -> Task<Void, Never>? in
      s.cancelled.remove(modelId)
      return s.tasks.removeValue(forKey: modelId)
    }
    previous?.cancel()
  }

  func store(_ task: Task<Void, Never>, for modelId: String) {
    let cancelNow = state.withLock { s -> Bool in
      if s.cancelled.contains(modelId) { return true }
      s.tasks[modelId] = task
      return false
    }
    if cancelNow { task.cancel() }
  }

  func cancel(_ modelId: String) {
    let task = state.withLock { s -> Task<Void, Never>? in
      s.cancelled.insert(modelId)
      return s.tasks.removeValue(forKey: modelId)
    }
    task?.cancel()
  }

  func isCancelled(_ modelId: String) -> Bool {
    state.withLock { $0.cancelled.contains(modelId) }
  }
}

// MARK: - Per-process model owner

/// One model state change, delivered to every window's `PoutineMLX` plugin.
struct MLXModelStateEvent: Sendable {
  let modelId: String
  let state: String
  let errorMessage: String?
}

/// The process's MLX model states and their events. Model residency is per process
/// (`SingleModelResidency` behind `MobileRuntimeStore`), so the states are too: a download
/// or warm-up started in one iPad window shows in every window, and the memory-warning
/// unload runs once (installed at launch), not once per bridge.
enum PoutineMLXModels {
  static let states = ModelStateManager(installStore: MobileModelInstallStore())

  /// The model a page editor's title and body cleanup reads (AI8); nil skips the cleanup. The
  /// simulator answers every model from the host's Ollama, so it needs no installed one.
  static func paperNormalizationModelId(selectedModelId: String? = nil) async -> String? {
    #if targetEnvironment(simulator)
    return MobileModelCatalog.defaultModelId
    #else
    return MobileModelCatalog.paperNormalizationModelId(modelStates: await states.allStates(), selectedModelId: selectedModelId)
    #endif
  }
  static let events = NativeEventFanout<MLXModelStateEvent>()
  static let logger = PoutineNativeLogger(category: "mlx")
  private static let launch = OncePerProcess()

  /// Once per process, from `application(_:didFinishLaunchingWithOptions:)`.
  static func installAtLaunch() {
    launch.run {
      NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil) { _ in
        Task { await unloadModels(modelId: nil, reason: "memory_warning") }
      }
    }
  }

  /// Record a model's state and tell every window.
  static func set(_ state: String, for modelId: String, errorMessage: String? = nil) async {
    await states.set(state: state, for: modelId)
    events.publish(MLXModelStateEvent(modelId: modelId, state: state, errorMessage: errorMessage))
  }

  static func unloadModels(modelId: String?, reason: String) async {
    let store = MobileRuntimeStore.shared
    let root = await store.vaultRoot
    let unloadedRuntime = await store.unloadLoadedModel(modelId: modelId)
    if unloadedRuntime {
      let states = await self.states.allStates()
      let ids = modelId.map { [$0] } ?? states
        .filter { entry in entry.value == "loaded" || entry.value == "loading" }
        .map { entry in entry.key }
      for id in ids {
        let previousState: String
        if let state = states[id] {
          previousState = state
        } else {
          previousState = await self.states.state(for: id)
        }
        if previousState == "loaded" || previousState == "loading" {
          await set("installed", for: id)
        }
        PoutineMLXModels.writeNativeMLXDiagnostic(
          root: root,
          event: "unload_model",
          modelId: id,
          details: ["reason": reason, "previousState": previousState],
          memoryReason: "mlx_unload_model"
        )
      }
      if ids.isEmpty {
        PoutineMLXModels.writeNativeMLXDiagnostic(
          root: root,
          event: "unload_model",
          modelId: modelId ?? "all",
          details: ["reason": reason, "previousState": "none"],
          memoryReason: "mlx_unload_model"
        )
      }
    } else {
      writeNativeMLXDiagnostic(
        root: root,
        event: "unload_model",
        modelId: modelId ?? "all",
        details: ["reason": reason, "previousState": "runtime_not_started"],
        memoryReason: "mlx_unload_model"
      )
    }
  }

  /// One line of the vault's device-local `native-mlx-debug.jsonl`, through the redacting native
  /// log writer (SEC-7): free-form details are log fields like any logger call's, so content,
  /// paths, URLs and secrets in them are redacted before they reach the disk.
  static func writeNativeMLXDiagnostic(root: URL, event: String, modelId: String, details: [String: Any] = [:], memoryReason: String? = nil) {
    var payload = details
    payload["category"] = "native-mlx"
    payload["modelId"] = modelId
    if let memoryReason {
      payload["memory"] = currentProcessMemorySnapshot(reason: memoryReason)
    }
    let name = event.lowercased().filter { $0.isLetter || $0.isNumber || $0 == "_" }
    PoutineNativeLogFile.append(root: root, name: "native-mlx-debug.jsonl", event: "native.mlx.\(name.isEmpty ? "event" : name)", details: .safe(PoutineNativeLogFile.fields(payload)))
  }
}

// MARK: - Model State Manager

/// Tracks MLX model states.
///
/// Transient states (downloading / loading / loaded / error) are in-memory.
/// The installed / notInstalled distinction is derived from a persistent install
/// marker or a complete Hub snapshot so it survives app restarts. The marker is
/// also used in the simulator because simulator inference is backed by the host
/// Mac and does not create MLX cache files inside the simulated app.
actor ModelStateManager {
  private let installStore: MobileModelInstallStore
  private var transientStates: [String: String] = [:]

  init(installStore: MobileModelInstallStore) {
    self.installStore = installStore
  }

  func state(for modelId: String) -> String {
    return transientStates[modelId] ?? (isInstalledOnDisk(modelId: modelId) ? "installed" : "notInstalled")
  }

  func set(state: String, for modelId: String) {
    switch state {
    case "notInstalled", "installed":
      // Terminal states: clear transient and let disk/marker checks decide.
      transientStates.removeValue(forKey: modelId)
    default:
      transientStates[modelId] = state
    }
  }

  func allStates() -> [String: String] {
    var result: [String: String] = [:]
    for (id, s) in transientStates { result[id] = s }
    // Promote disk-present models that have no active transient state.
    for model in MobileModelCatalog.bundledModels where result[model.id] == nil {
      if isInstalledOnDisk(modelId: model.id) { result[model.id] = "installed" }
    }
    return result
  }

  func footprint(for modelId: String) -> MobileModelFootprint? {
    installStore.footprint(modelId: modelId)
  }

  func markInstalled(modelId: String) throws {
    try installStore.markInstalled(modelId: modelId)
  }

  func removeInstalledModel(modelId: String) {
    installStore.removeCachedModel(modelId: modelId)
  }

  func discardPartialDownload(modelId: String) {
    installStore.removePartialHubTree(modelId: modelId)
  }

  // MARK: - Private

  /// True when the install marker exists or Hub snapshot metadata lists every
  /// required file. A partial `models--` directory is not installed.
  func isInstalledOnDisk(modelId: String) -> Bool {
    installStore.isInstalled(modelId: modelId)
  }
}
