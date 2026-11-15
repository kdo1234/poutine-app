import Foundation
import UIKit
import PencilKit
import Capacitor
import WebKit
@preconcurrency import PoutineMobileCore
import PoutineCapture
import PoutineSyncCore

private typealias ErrorCode = NativePluginContracts.PoutinePaperEditor.ErrorCode

/// Shared surface for the two native page editors (grid + freeform) so the
/// plugin can route callbacks without caring which layout is open.
@MainActor
protocol NativePaperEditing: UIViewController {
  var paperId: String { get }
  func markRowCreated(rowId: String, objectId: String, savedObjectFields: [String: String]?)
  func markRowCreateFailed(rowId: String, errorMessage: String?)
}

extension PaperEditorViewController: NativePaperEditing {}
extension FreeformPaperEditorViewController: NativePaperEditing {}

/// Capacitor plugin for the native PencilKit page editor.
///
/// JS name: "PoutinePaperEditor"
///
/// iPads open a full-screen native editor. iPhones receive `canEdit: false`.
/// Strokes never cross the JS bridge; native owns the live ink session and
/// persists page sidecar JSON.
// isolation: identifier, jsName and pluginMethods are written once; claimant is set in load. Editor callbacks only notify.
@objc(PoutinePaperEditorPlugin)
public class PoutinePaperEditorPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
@objc public let identifier = "PoutinePaperEditorPlugin"
@objc public let jsName = PaperEditorBridgeContract.jsName
  /// Registered from the shared contract (shared/contracts/paper-editor) so
  /// every method JS may call exists here; each name needs an `@objc func`.
@objc public let pluginMethods: [CAPPluginMethod] = PaperEditorBridgeContract.methodNames.map {
    CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
  }

  private let store = MobileRuntimeStore.shared
  /// This web view's id: only the primary and the vaults it mounted resolve (SEC-1).
  private var claimant = ""
  private static let logger = PoutineNativeLogger(category: "page")

  /// `Data(contentsOf:)` when the ink sidecar was never written. Anything else is unreadable.
  static func isMissingInkFile(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain, nsError.code == NSFileReadNoSuchFileError { return true }
    if nsError.domain == NSPOSIXErrorDomain, nsError.code == Int(ENOENT) { return true }
    return false
  }
  private var activePaperEditor: (any NativePaperEditing)?

  /// The content controller this window's web view routes paper-editor messages through.
  private weak var scriptContentController: WKUserContentController?

  public override func load() {
    super.load()
    claimant = webViewVaultClaimant()
    // Through the frame-checked weak proxy: only the app's main frame reaches this handler
    // (SC2), and the content controller, which retains its handlers and outlives the web view,
    // does not keep this plugin (and its window's state) alive after the window closed (APP-5).
    let controller = bridge?.webView?.configuration.userContentController
    controller?.add(FrameCheckedScriptMessageHandler(self, appOrigins: bridge?.poutineAppOrigins ?? []), name: PaperEditorBridgeContract.webKitHandlerName)
    scriptContentController = controller
  }

  deinit {
    guard let controller = scriptContentController else { return }
    let name = PaperEditorBridgeContract.webKitHandlerName
    if Thread.isMainThread {
      controller.removeScriptMessageHandler(forName: name)
    } else {
      DispatchQueue.main.async { controller.removeScriptMessageHandler(forName: name) }
    }
  }

  // MARK: - getCapabilities

  @objc func getCapabilities(_ call: CAPPluginCall) {
    let isIPad = UIDevice.current.userInterfaceIdiom == .pad
    call.resolve([
      "canEdit": isIPad,
      "canRecognize": true,
      "editOnIPadHint": isIPad ? "" : "Open this page on an iPad to edit with Apple Pencil.",
    ])
  }

  // MARK: - createPage

  /// The vault a call names. An empty root is refused here: `resolveRoot` would treat that as
  /// the primary, and a named root that this web view has not mounted is an error, not a fallback.
  private func resolvedVaultRoot(_ named: String?) throws -> URL {
    guard let named, !named.isEmpty else { throw VaultCallError.rootRequired }
    return try MobileMountedVaults.resolveRoot(named, primary: store.currentVaultRoot, claimant: claimant)
  }

  @objc func createPage(_ call: CAPPluginCall) {
    guard !PaperEditorBridgeContract.hasUnsafePaperId(in: { call.options?[$0] }) else {
      return call.reject("paperId is not a valid id", code: ErrorCode.invalidRequest)
    }
    let request = PaperEditorBridgeContract.CreatePageRequest(lookup: { call.options?[$0] }) ?? .init()
    let root: URL
    do {
      root = try resolvedVaultRoot(request.root)
    } catch {
      return call.reject(error.localizedDescription, code: ErrorCode.failed)
    }
    Task {
      do {
        let fileStore = DigitalPaperFileStore(repoPath: root, appVersion: Self.appVersion)
        let now = Date()
        let paperId = request.paperId ?? PaperPageId.minted(at: now)
        let page = DigitalPaperPage(
          id: paperId,
          date: request.date ?? Self.todayString(),
          name: request.name ?? "",
          layout: request.layout,
          createdAt: now,
          updatedAt: now
        )
        let document = page.inkDocument()
        try await Self.writePageTomlIfNeeded(page: page, root: root)
        // The sidecar is a second queue job. Skip it when one already exists so this empty
        // document cannot replace strokes saved after the TOML write.
        _ = try await fileStore.saveInitialInkDocument(document)
        call.resolve(PaperEditorBridgeContract.createPageResult(paperId: paperId, updatedAt: document.updatedAt))
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: - open/openPage

  @objc func open(_ call: CAPPluginCall) {
    openNativeEditor(call)
  }

  @objc func openPage(_ call: CAPPluginCall) {
    openNativeEditor(call)
  }

  /// The method name JS calls since the page -> paper rename.
  @objc func openPaper(_ call: CAPPluginCall) {
    openNativeEditor(call)
  }

  private func openNativeEditor(_ call: CAPPluginCall) {
    guard let request = PaperEditorBridgeContract.OpenRequest(lookup: { call.options?[$0] }) else {
      return call.reject("paperId is required", code: ErrorCode.invalidRequest)
    }
    let root: URL
    do {
      root = try resolvedVaultRoot(request.root)
    } catch {
      return call.reject(error.localizedDescription, code: ErrorCode.failed)
    }
    let paperId = request.paperId
    let isIPad = UIDevice.current.userInterfaceIdiom == .pad
    guard isIPad else {
      call.resolve(PaperEditorBridgeContract.openResult(paperId: paperId, canEdit: false))
      return
    }
    // Resolve as soon as the call reaches native. Presentation (file I/O +
    // the full-screen UIKit animation) runs asynchronously and must never hold
    // the bridge promise open — otherwise a slow present would look like a hung
    // bridge to JS and leave the button stuck on "Opening…".
    call.resolve(PaperEditorBridgeContract.openResult(paperId: paperId, canEdit: true))
    presentNativeEditor(paperId: paperId, title: request.title, mode: request.mode, currentUserId: request.currentUserId, requestedLayout: request.layout, selectedModelId: request.modelId, root: root)
  }

  private func presentNativeEditor(
    paperId: String,
    title: String?,
    mode: String,
    currentUserId: String = "",
    requestedLayout: DigitalPaperLayout? = nil,
    selectedModelId: String? = nil,
    root: URL
  ) {
    guard UIDevice.current.userInterfaceIdiom == .pad else { return }
    Task<Void, Never> { @MainActor in
      // `root` was resolved by the caller from the vault the message named, through the
      // nonisolated primary accessor. Awaiting `store.vaultRoot` queued this presentation
      // behind sync and git and the editor never appeared.
      let fileStore = DigitalPaperFileStore(repoPath: root, appVersion: Self.appVersion)

      // A vault stamped by a newer build (settings/vault-format.json) must not
      // be written by this one: warn and refuse to edit.
      if mode != "view" {
        do {
          try fileStore.checkVaultAllowsWrites()
        } catch {
          Self.logger.warn("native.page.vault_requires_newer_app", .safe([
            "paperId": .string(paperId),
          ]))
          self.presentUpgradeAlert(message: error.localizedDescription)
          return
        }
      }

      // Load existing ink, then overlay the current page object metadata.
      var page: DigitalPaperPage
      var sidecar: DigitalPaperInkDocument?
      do {
        let existing = try fileStore.loadInkDocument(paperId: paperId)
        sidecar = existing
        page = existing.page()
      } catch let error as DigitalPaperInkDocumentError {
        // Sidecar written by a newer build (e.g. paperInk.v3): refuse to edit
        // instead of opening an empty editor that would overwrite its data.
        if case .unsupportedFormat(let format) = error {
          Self.logger.warn("native.page.unsupported_ink_format", .safe([
            "paperId": .string(paperId),
            "format": .string(format),
          ]))
          self.presentUpgradeAlert(message: error.localizedDescription)
        }
        return
      } catch {
        // A page with no sidecar yet is a blank paper. Any other failure (unreadable,
        // not a file) must not open an empty editor that would overwrite the ink (READ-2).
        guard Self.isMissingInkFile(error) else {
          Self.logger.warn("native.page.ink_unreadable", .safe([
            "paperId": .string(paperId),
          ]))
          return
        }
        page = DigitalPaperPage(id: paperId, date: Self.todayString(), name: "")
      }
      let metadata = SurfacedMobileFailure.optional("plugin.poutine_paper_plugin.call_268", { try Self.loadPaperObjectMetadata(paperId: paperId, root: root) })
      if let metadata {
        page = page.applyingObjectMetadata(
          date: metadata.date,
          name: metadata.name,
          projectId: metadata.projectId,
          taskId: metadata.taskId,
          participants: metadata.participants
        )
      }
      // Pick the editor from the paper's current layout (the panel's value,
      // then the TOML read now), never from a stale or wrong-editor sidecar;
      // only an inked sidecar fixes the layout.
      page.layout = digitalPaperEditorLayout(requestedLayout: requestedLayout, metadataLayout: metadata?.layout, sidecar: sidecar)

      guard let rootVC = self.bridge?.viewController else {
        Self.logger.warn("native.page.root_controller_missing", .safe([
          "paperId": .string(paperId),
        ]))
        return
      }

      // One window edits a page at a time (iPad multi-window): while another window edits it,
      // it opens here read-only, follows that window's saves, and says so.
      var editorMode: PaperEditorMode = mode == "view" ? .view : .edit
      var session: DigitalPaperEditorSessionClaim?
      if editorMode == .edit {
        session = DigitalPaperEditorSessionClaim(root: root, paperId: paperId)
        if session == nil { editorMode = .view }
      }
      let openElsewhere = mode != "view" && session == nil
      let editorVC: any NativePaperEditing
      if page.layout == .freeform {
        let freeform = FreeformPaperEditorViewController(page: page, displayTitle: title, fileStore: fileStore, mode: editorMode, currentUserId: currentUserId, selectedModelId: selectedModelId, delegate: self)
        freeform.editorSession = session
        editorVC = freeform
      } else {
        let grid = PaperEditorViewController(page: page, displayTitle: title, fileStore: fileStore, mode: editorMode, currentUserId: currentUserId, selectedModelId: selectedModelId, delegate: self)
        grid.editorSession = session
        editorVC = grid
      }
      let nav = UINavigationController(rootViewController: editorVC)
      nav.modalPresentationStyle = .fullScreen
      self.activePaperEditor = editorVC
      topMostViewController(from: rootVC).present(nav, animated: true) {
        guard openElsewhere else { return }
        let alert = UIAlertController(
          title: "Open in another window",
          message: "This page is being edited in another Poutine window. It opens here read-only and shows that window's changes as they are saved.",
          preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        nav.present(alert, animated: true)
      }
    }
  }

  /// In-app upgrade warning shown instead of opening an editor that would
  /// overwrite data saved by a newer build.
  @MainActor
  private func presentUpgradeAlert(message: String) {
    guard let rootVC = bridge?.viewController else { return }
    let alert = UIAlertController(title: "Update Poutine", message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default))
    topMostViewController(from: rootVC).present(alert, animated: true)
  }

  private static var appVersion: String? {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
  }

  // MARK: - exportThumbnail

  @objc func markRowCreated(_ call: CAPPluginCall) {
    guard let ack = PaperEditorBridgeContract.RowCreatedAck(lookup: { call.options?[$0] }) else {
      return call.reject("paperId, rowId, and objectId are required", code: ErrorCode.invalidRequest)
    }
    let paperId = ack.paperId, rowId = ack.rowId, objectId = ack.objectId
    Task { @MainActor in
      guard let editor = activePaperEditor else {
        call.resolve(["ok": true, "updated": false])
        return
      }
      guard editor.paperId == paperId else {
        call.resolve(["ok": true, "updated": false, PaperEditorBridgeContract.idKey: paperId, "rowId": rowId, "reason": "No active editor for page"])
        return
      }
      editor.markRowCreated(rowId: rowId, objectId: objectId, savedObjectFields: ack.fields)
      call.resolve(["ok": true, "updated": true, PaperEditorBridgeContract.idKey: paperId, "rowId": rowId, "objectId": objectId])
    }
  }

  @objc func markRowCreateFailed(_ call: CAPPluginCall) {
    guard let ack = PaperEditorBridgeContract.RowCreateFailedAck(lookup: { call.options?[$0] }) else {
      return call.reject("paperId and rowId are required", code: ErrorCode.invalidRequest)
    }
    let paperId = ack.paperId, rowId = ack.rowId
    Task { @MainActor in
      guard let editor = activePaperEditor else {
        call.resolve(["ok": true, "updated": false])
        return
      }
      guard editor.paperId == paperId else {
        call.resolve(["ok": true, "updated": false, PaperEditorBridgeContract.idKey: paperId, "rowId": rowId, "reason": "No active editor for page"])
        return
      }
      editor.markRowCreateFailed(rowId: rowId, errorMessage: ack.errorMessage)
      call.resolve(["ok": true, "updated": true, PaperEditorBridgeContract.idKey: paperId, "rowId": rowId])
    }
  }

  @objc func exportThumbnail(_ call: CAPPluginCall) {
    guard let paperId = PaperEditorBridgeContract.paperId(in: { call.options?[$0] }) else {
      return call.reject("paperId is required", code: ErrorCode.invalidRequest)
    }
    let root: URL
    do {
      root = try resolvedVaultRoot(call.getString("root"))
    } catch {
      return call.reject(error.localizedDescription, code: ErrorCode.failed)
    }
    Task {
      do {
        let pkdURL = root.appendingPathComponent(VaultObjectDirectories.paper).appendingPathComponent("\(paperId).pkdrawing")
        guard FileManager.default.fileExists(atPath: pkdURL.path),
              let data = SurfacedMobileFailure.optional("plugin.poutine_paper_plugin.read_407", absentIfMissing: true, { try Data(contentsOf: pkdURL) }),
              let drawing = SurfacedMobileFailure.optional("plugin.poutine_paper_plugin.call_408", { try PKDrawing(data: data) })else {
          return call.reject("No ink data found for page \(paperId)", code: ErrorCode.notFound)
        }

        let bounds = drawing.bounds.isEmpty
          ? CGRect(x: 0, y: 0, width: 200, height: 200)
          : drawing.bounds.insetBy(dx: -8, dy: -8)
        let image = await MainActor.run { drawing.image(from: bounds, scale: 1.0) }
        guard let webpData = image.jpegData(compressionQuality: 0.85) else {
          return call.reject("Unable to render thumbnail", code: ErrorCode.failed)
        }

        try await DigitalPaperFileStore(repoPath: root).saveThumbnail(webpData, paperId: paperId)
        call.resolve(["thumbnailPath": DigitalPaperInkDocument.thumbnailPath(paperId: paperId)])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: - close

  @objc func close(_ call: CAPPluginCall) {
    Task { @MainActor in
      guard let editor = activePaperEditor else {
        call.resolve(["ok": true])
        return
      }
      editor.dismiss(animated: true) { [weak self] in
        self?.activePaperEditor = nil
        call.resolve(["ok": true])
      }
    }
  }

  private static func todayString() -> String {
    LocalDateKey.string(from: Date())
  }

  /// The paper's TOML, created only when missing, as a create-only job of the vault's write queue (STORE-9).
  private static func writePageTomlIfNeeded(page: DigitalPaperPage, root: URL) async throws {
    // ISO-8601 with milliseconds, as TS writes timestamps; `date` and `name` come from JS,
    // so every string goes through the one TOML escaper.
    let text = ([
      "format = \"\(CaptureRecordSchemas.Paper.format)\"",
      "id = \(TomlString.basic(page.id))",
      "date = \(TomlString.basic(page.date))",
      "name = \(TomlString.basic(page.name))",
      "participants = []",
    ] + (page.layout == .freeform ? ["layout = \"freeform\""] : []) + [
      "rows = []",
      "pinned = false",
      "createdAt = \(TomlString.basic(UtcTimestamp.string(from: page.createdAt)))",
      "updatedAt = \(TomlString.basic(UtcTimestamp.string(from: page.updatedAt)))",
      "",
    ]).joined(separator: "\n")
    // An existing TOML (the panel saved it first) is left alone: `.exists` is not an error.
    _ = try await VaultWriteQueue.forVault(root).write(
      "\(VaultObjectDirectories.paper)/\(page.id).toml",
      text: text,
      precondition: .createOnly,
      source: .external
    )
  }

  private struct PaperObjectMetadata {
    var date: String?
    var name: String?
    var projectId: String?
    var taskId: String?
    var participants: [String]?
    var layout: String?
  }

  private static func loadPaperObjectMetadata(paperId: String, root: URL) throws -> PaperObjectMetadata {
    let url = try VaultPathContainment.resolve("\(VaultObjectDirectories.paper)/\(paperId).toml", in: root)
    let text = try String(contentsOf: url, encoding: .utf8)
    let fields = TomlFields.read(text)
    return PaperObjectMetadata(
      date: fields[CaptureRecordSchemas.Paper.Field.date]?.text,
      name: fields[CaptureRecordSchemas.Paper.Field.name]?.text,
      projectId: fields[CaptureRecordSchemas.Paper.Field.projectId]?.text,
      taskId: fields[CaptureRecordSchemas.Paper.Field.taskId]?.text,
      participants: fields[CaptureRecordSchemas.Paper.Field.participants]?.list,
      layout: fields[CaptureRecordSchemas.Paper.Field.layout]?.text
    )
  }
}

// MARK: - PaperEditorDelegate

extension PoutinePaperEditorPlugin: PaperEditorDelegate {
  nonisolated func paperEditorDidSave(
    paperId: String,
    updatedAt: Date,
    inkDocument: DigitalPaperInkDocument,
    sizeWarning: DigitalPaperSizeWarning?,
    relatedTaskIds: [String],
    relatedNoteIds: [String]
  ) {
    let data = PaperEditorBridgeContract.paperSavedEvent(
      paperId: paperId,
      updatedAt: updatedAt,
      relatedTaskIds: relatedTaskIds,
      relatedNoteIds: relatedNoteIds,
      sizeWarning: sizeWarning,
      inkDocument: inkDocument
    )
    notifyListeners("paperSaved", data: data)
  }

  nonisolated func paperEditorDidUpdateRecognition(
    paperId: String,
    rowId: String?,
    cellKey: String,
    status: HandwritingRecognitionStatus,
    phase: HandwritingRecognitionPhase?,
    text: String,
    errorMessage: String?
  ) {
    let data = PaperEditorBridgeContract.recognitionUpdatedEvent(
      paperId: paperId,
      rowId: rowId,
      cellKey: cellKey,
      status: status,
      phase: phase,
      text: text,
      errorMessage: errorMessage
    )
    notifyListeners("recognitionUpdated", data: data)
  }

  nonisolated func paperEditorDidRequestCreate(
    paperId: String,
    rowId: String,
    rowType: DigitalPaperRowType,
    objectId: String?,
    fields: [String: String]
  ) {
    let data = PaperEditorBridgeContract.rowCreateRequestedEvent(paperId: paperId, rowId: rowId, rowType: rowType, objectId: objectId, fields: fields)
    notifyListeners("paperRowCreateRequested", data: data)
    Task { @MainActor [weak self] in
      self?.dispatchPaperEditorEvent("paperRowCreateRequested", detail: data)
    }
  }

  nonisolated func paperEditorDidCreatePerson(paperId: String, rowId: String, personId: String, firstName: String, lastName: String) {
    let data = PaperEditorBridgeContract.personCreatedEvent(paperId: paperId, rowId: rowId, personId: personId, firstName: firstName, lastName: lastName)
    notifyListeners("paperPersonCreated", data: data)
    Task { @MainActor [weak self] in
      self?.dispatchPaperEditorEvent("paperPersonCreated", detail: data)
    }
  }

  nonisolated func paperEditorDidClose(paperId: String) {
    notifyListeners("paperClosed", data: PaperEditorBridgeContract.paperClosedEvent(paperId: paperId))
    Task { @MainActor [weak self] in
      self?.activePaperEditor = nil
    }
  }
}

#if DEBUG
  public enum PoutinePaperEditorRuntime {
    @MainActor
    public static func presentUITestEditor(from rootViewController: UIViewController) {
      guard UIDevice.current.userInterfaceIdiom == .pad else { return }
      let root = MobileRuntimeStore.shared.currentVaultRoot
      let fileStore = DigitalPaperFileStore(repoPath: root)
      let page = DigitalPaperPage(
        id: "paper_power_dim_ui_test",
        date: todayString(),
        name: "Power Dim UI Test"
      )
      let editorVC = PaperEditorViewController(
        page: page,
        displayTitle: "Power Dim UI Test",
        fileStore: fileStore,
        mode: .edit,
        delegate: nil
      )
      let nav = UINavigationController(rootViewController: editorVC)
      nav.modalPresentationStyle = .fullScreen
      topMostViewController(from: rootViewController).present(nav, animated: false)
    }

    private static func todayString() -> String {
      LocalDateKey.string(from: Date())
    }
  }
#endif

private extension PoutinePaperEditorPlugin {
  @MainActor
  func activeEditor(matching paperId: String) -> (any NativePaperEditing)? {
    guard let editor = activePaperEditor, editor.paperId == paperId else { return nil }
    return editor
  }

  @MainActor
  func dispatchPaperEditorEvent(_ eventName: String, detail: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(detail),
          let jsonData = SurfacedMobileFailure.optional("plugin.poutine_paper_plugin.encode_624", { try JSONSerialization.data(withJSONObject: detail) }),
          let json = String(data: jsonData, encoding: .utf8) else { return }
    bridge?.webView?.evaluateJavaScript("""
      window.dispatchEvent(new CustomEvent('\(PaperEditorBridgeContract.windowEventPrefix)\(eventName)', { detail: \(json) }));
    """)
  }
}

// WKScriptMessageHandler is main-actor isolated. The conformance stays here so CAPBridgedPlugin stays nonisolated.
extension PoutinePaperEditorPlugin: WKScriptMessageHandler {
  public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == PaperEditorBridgeContract.webKitHandlerName else { return }
    guard let parsed = PaperEditorBridgeContract.WebKitMessage(body: message.body) else {
      Self.logger.warn("native.page.webkit_message_rejected")
      return
    }
    switch parsed {
    case .rowCreated(let ack):
      Task { @MainActor [weak self] in
        self?.activeEditor(matching: ack.paperId)?.markRowCreated(rowId: ack.rowId, objectId: ack.objectId, savedObjectFields: ack.fields)
      }
    case .rowCreateFailed(let ack):
      Task { @MainActor [weak self] in
        self?.activeEditor(matching: ack.paperId)?.markRowCreateFailed(rowId: ack.rowId, errorMessage: ack.errorMessage)
      }
    case .personCreated(let ack):
      Task { @MainActor [weak self] in
        (self?.activeEditor(matching: ack.paperId) as? PaperEditorViewController)?.markPersonCreated(rowId: ack.rowId, personId: ack.personId)
      }
    case .personCreateFailed(let ack):
      Task { @MainActor [weak self] in
        (self?.activeEditor(matching: ack.paperId) as? PaperEditorViewController)?.markPersonCreateFailed(rowId: ack.rowId, personId: ack.personId, errorMessage: ack.errorMessage)
      }
    case .open(let request):
      do {
        let root = try resolvedVaultRoot(request.root)
        presentNativeEditor(paperId: request.paperId, title: request.title, mode: request.mode, currentUserId: request.currentUserId, requestedLayout: request.layout, selectedModelId: request.modelId, root: root)
      } catch {
        Self.logger.warn("native.page.open_vault_unresolved", .safe([
          "paperId": .string(request.paperId),
        ]))
      }
    }
  }
}

/// The view controller on top of the presented, navigation and tab stacks, where an alert or editor goes.
@MainActor
private func topMostViewController(from viewController: UIViewController) -> UIViewController {
  if let presented = viewController.presentedViewController {
    return topMostViewController(from: presented)
  }
  if let navigation = viewController as? UINavigationController, let visible = navigation.visibleViewController {
    return topMostViewController(from: visible)
  }
  if let tab = viewController as? UITabBarController, let selected = tab.selectedViewController {
    return topMostViewController(from: selected)
  }
  return viewController
}
