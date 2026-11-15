import Foundation
import WebKit
import PoutineCapture
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore

/// The app's side of the iOS device index (READ-6, APP-5): the process's one
/// `DeviceIndexOwner`, installed at launch, and what tells it about changes that do not go
/// through a write queue's file jobs — the LAN syncs (foreground and background, with or
/// without a web view) and conflict resolutions (STORE-11). The queues' own change events and
/// commits reach the owner directly (`DeviceIndexOwner.observeWriteQueues`).
public enum PoutineDeviceIndex {
  private static let launch = OncePerProcess()
  private static let logger = PoutineNativeLogger(category: "device-index")

  /// The owner (installed by `installAtLaunch`; a test host or extension without it has none).
  public static var owner: DeviceIndexOwner? { DeviceIndexOwner.shared }

  /// Once per process, from `application(_:didFinishLaunchingWithOptions:)`.
  public static func installAtLaunch() {
    launch.run {
      let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      let owner = DeviceIndexOwner.install(DeviceIndexOwnerEnvironment(
        engine: .init(folder: folder, runtime: PoutineMobileJSRuntime.factory),
        isVaultRoot: { root in isIndexedVaultRoot(root) },
        // SEC-1 per web view: the primary and the vaults that web view mounted, never a vault
        // only another window mounted.
        isClientVaultRoot: { client, root in
          MobileMountedVaults.webViewHasVault(client, root: root, primary: MobileRuntimeStore.shared.currentVaultRoot)
        }
      ))
      _ = PoutineLanSyncRuntime.shared.events.subscribe { event in
        guard let (root, changes) = syncReport(event) else { return }
        Task { await owner.syncChanged(root: root, changes: changes) }
      }
      // A resolution's objects are re-read in the vault it happened in (primary or mounted).
      _ = PoutineSyncPlugin.conflictEvents.subscribe { resolution in
        guard let (root, changes) = resolution.indexChanges else { return }
        Task { await owner.syncChanged(root: root, changes: changes) }
      }
      logger.info("native.device_index.installed")
    }
  }

  /// The primary vault or a vault mounted beside it (canonical roots).
  static func isIndexedVaultRoot(_ root: String) -> Bool {
    if root == DeviceIndexOwner.canonical(MobileRuntimeStore.shared.currentVaultRoot.path) { return true }
    return MobileMountedVaults.registry.context(for: root) != nil
  }

  /// A finished sync's vault and changed paths (nil paths: the engine couldn't say).
  /// The vault is the one the sync ran for (its tag), never whatever vault is primary when the
  /// result arrives.
  static func syncReport(_ event: LanSyncRuntimeEvent) -> (root: String, changes: [VaultIndexChange]?)? {
    switch event {
    case .syncCompleted(let completion):
      return (completion.vault.repoPath, completion.changedPaths?.map { VaultIndexChange(path: $0.path, status: $0.status) })
    case .engine(.syncCompleted(_, _, let changedPaths, _), let vault):
      return (vault.repoPath, changedPaths?.map { VaultIndexChange(path: $0.path, status: $0.status) })
    default:
      return nil
    }
  }

  /// HEAD of the vault at `root` (a commit job reports the commit it made, `reportingCommit`).
  static func head(_ root: URL) async -> String? {
    await SurfacedMobileFailure.flattened("plugin.poutine_device_index.refs_66", { try await BundledLibGit2RepositoryDriver().refs(repoPath: root, names: ["main"])["main"] })
  }
}

/// The `poutine-index:` scheme on one web view (READ-7): the web view's read-model transport
/// (src/services/readModel/client/schemeFetchTransport.ts) answers every read with one fetch,
/// `POST poutine-index://index/read?id=…&op=…&scope=…[&supersedes=…]` with the operation's
/// arguments as the body (plain text: no preflight), and gets the outcome JSON back (the wire
/// format of src/services/readModel/client/wireValues.ts). `POST …/store` carries an app-local
/// store write. An aborted fetch (`webView(_:stop:)`) cancels its read; a web view that goes
/// away cancels all of its reads. One handler per web view configuration: its client id.
public final class PoutineIndexSchemeHandler: NSObject, WKURLSchemeHandler {
  public static let scheme = "poutine-index"

  private let client = UUID().uuidString
  /// This web view's id: its index reads and the vaults it mounts (`MobileMountedVaults` claims).
  public var clientId: String { client }
  private let lock = NSLock()
  private var tasks: [ObjectIdentifier: Int] = [:]
  /// The app's own origins (Capacitor's `localURL`, and the dev live-reload server): the only
  /// ones answered (SEC-1, `WebViewNavigationPolicy.indexSchemeAllowedOrigin`).
  private let appOrigins: [URL]

  public init(appOrigins: [URL]) {
    self.appOrigins = appOrigins
    super.init()
  }

  deinit {
    DeviceIndexOwner.shared?.cancelClient(client)
  }

  public func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url, let owner = DeviceIndexOwner.shared else {
      return respond(urlSchemeTask, status: 503, body: DeviceIndexService.failureOutcome(reason: "unavailable"), origin: nil)
    }
    // SEC-1: only the app's own origin reads the index; any other Origin (or none) is refused.
    guard let origin = WebViewNavigationPolicy.indexSchemeAllowedOrigin(urlSchemeTask.request.value(forHTTPHeaderField: "Origin"), appOrigins: appOrigins) else {
      return respond(urlSchemeTask, status: 403, body: DeviceIndexService.failureOutcome(reason: "scope"), origin: nil)
    }
    if urlSchemeTask.request.httpMethod == "OPTIONS" { return respond(urlSchemeTask, status: 204, body: "", origin: origin) }
    let query = Dictionary(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.map { ($0.name, $0.value ?? "") } ?? [], uniquingKeysWith: { _, last in last })
    let body = Self.body(of: urlSchemeTask.request)
    let task = ObjectIdentifier(urlSchemeTask)
    switch url.path {
    case "/read":
      guard let id = query["id"].flatMap(Int.init), let op = query["op"], let scope = query["scope"] else {
        return respond(urlSchemeTask, status: 400, body: DeviceIndexService.failureOutcome(reason: "scope"), origin: origin)
      }
      lock.withLock { tasks[task] = id }
      let client = client
      Task {
        let outcome = await owner.read(client: client, id: id, op: op, argsJson: body.isEmpty ? "null" : body, scopeJson: scope, supersedes: query["supersedes"])
        await MainActor.run { self.finish(urlSchemeTask, body: outcome, origin: origin) }
      }
    case "/store":
      lock.withLock { tasks[task] = -1 }
      let client = client
      Task {
        let outcome: String
        do {
          try await owner.store(client: client, commandJson: body)
          outcome = "{\"ok\":true,\"value\":null}"
        } catch is DeviceIndexOwner.DeviceIndexStoreRefused {
          outcome = DeviceIndexService.failureOutcome(reason: "scope")
        } catch {
          outcome = DeviceIndexService.failureOutcome(reason: "read-failed")
        }
        await MainActor.run { self.finish(urlSchemeTask, body: outcome, origin: origin) }
      }
    default:
      respond(urlSchemeTask, status: 404, body: DeviceIndexService.failureOutcome(reason: "unknown-op"), origin: origin)
    }
  }

  public func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    // The fetch was aborted (a superseded or abandoned query) or the page went away.
    guard let id = lock.withLock({ tasks.removeValue(forKey: ObjectIdentifier(urlSchemeTask)) }), id >= 0 else { return }
    DeviceIndexOwner.shared?.cancel(client: client, id: id)
  }

  /// Answers a task unless it was stopped meanwhile (a stopped task must not be answered).
  @MainActor
  private func finish(_ urlSchemeTask: WKURLSchemeTask, body: String, origin: String) {
    guard lock.withLock({ tasks.removeValue(forKey: ObjectIdentifier(urlSchemeTask)) != nil }) else { return }
    respond(urlSchemeTask, status: 200, body: body, origin: origin)
  }

  /// `origin`: the app origin the request came from (its CORS answer); nil answers no CORS header.
  private func respond(_ urlSchemeTask: WKURLSchemeTask, status: Int, body: String, origin: String?) {
    guard let url = urlSchemeTask.request.url else { return }
    let data = Data(body.utf8)
    var headers = [
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(data.count),
      "Cache-Control": "no-store",
    ]
    if let origin {
      headers["Access-Control-Allow-Origin"] = origin
      headers["Access-Control-Allow-Methods"] = "POST, OPTIONS"
      headers["Access-Control-Allow-Headers"] = "Content-Type"
      headers["Vary"] = "Origin"
    }
    guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else { return }
    urlSchemeTask.didReceive(response)
    if !data.isEmpty { urlSchemeTask.didReceive(data) }
    urlSchemeTask.didFinish()
  }

  private static func body(of request: URLRequest) -> String {
    if let data = request.httpBody { return String(decoding: data, as: UTF8.self) }
    guard let stream = request.httpBodyStream else { return "" }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 16_384)
    while stream.hasBytesAvailable {
      let count = stream.read(&buffer, maxLength: buffer.count)
      if count <= 0 { break }
      data.append(buffer, count: count)
    }
    return String(decoding: data, as: UTF8.self)
  }
}
