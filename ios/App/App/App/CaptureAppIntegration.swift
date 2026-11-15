import Capacitor
import PoutineCapture
import PoutineMobileCore
import PoutinePlugins
import UIKit
import WebKit

/// Connects the quick-capture App Intents, deep links and the native
/// composer to the app's QuickCaptureRuntime (Q1). Installed at launch so an
/// intent that launches the app in the background (Action button) finds it.
///
/// One per process, but it tracks every attached scene (iPad window): a link goes to the
/// window that received it, and an intent's composer or confirmation to the window
/// `ScenePresentationTarget` picks (the key, active one), never to "the last scene attached".
@MainActor
final class CaptureAppIntegration: CaptureIntentHandling {
  static let shared = CaptureAppIntegration()

  private struct AttachedScene {
    weak var scene: UIWindowScene?
    weak var window: UIWindow?
    var lastActivation: Int
  }

  private var runtime: QuickCaptureRuntime { .shared }
  private var scenes: [ObjectIdentifier: AttachedScene] = [:]
  private var activations = 0
  private var pendingComposerTarget: CaptureTarget?
  private var pendingRecordingConfirmation = false
  /// Bounded by `PoutineDeepLink.maxPendingLinks` (Y14).
  private var pendingDeepLinks: [String] = []

  func install() {
    CaptureIntentActions.handler = self
    runtime.start()
    #if DEBUG
      runQuickCaptureIntentLaunchArguments()
    #endif
  }

  #if DEBUG
    /// Simulator hook for the Quick Capture intent (Siri / Shortcuts / Action button
    /// text), like the Watch app's `-PoutineWatchSaveText`: runs the intent's action
    /// with `xcrun simctl launch <device> <bundle> -PoutineCaptureIntentText "…"`
    /// (optionally `-PoutineCaptureIntentSource action_button`).
    private func runQuickCaptureIntentLaunchArguments(_ arguments: [String] = ProcessInfo.processInfo.arguments) {
      guard let index = arguments.firstIndex(of: "-PoutineCaptureIntentText"), index + 1 < arguments.count else { return }
      let sourceIndex = arguments.firstIndex(of: "-PoutineCaptureIntentSource").map { $0 + 1 }
      let source = sourceIndex.flatMap { $0 < arguments.count ? arguments[$0] : nil } ?? "shortcut"
      _ = SurfacedMobileFailure.optional("capture.intent_launch", { try CaptureIntentActions.quickCapture(text: arguments[index + 1], kind: nil, source: source) })
    }
  #endif

  // MARK: Scenes

  /// A scene's window is ready: show in it anything an intent asked for before any window existed.
  func attach(scene: UIWindowScene, window: UIWindow) {
    activations += 1
    scenes[ObjectIdentifier(scene)] = AttachedScene(scene: scene, window: window, lastActivation: activations)
    if let target = pendingComposerTarget {
      pendingComposerTarget = nil
      presentComposer(target: target, in: scene)
    }
    if pendingRecordingConfirmation {
      pendingRecordingConfirmation = false
      confirmRecordingFromLink(in: scene)
    }
    // Links that arrived before any window: queued for this window's page, which takes them
    // once it has started (`WebLayerDeepLinkInbox`), however long its boot takes.
    let links = pendingDeepLinks
    pendingDeepLinks = []
    for link in links { openDeepLink(link, in: scene) }
  }

  func sceneDidBecomeActive(_ scene: UIWindowScene) {
    activations += 1
    scenes[ObjectIdentifier(scene)]?.lastActivation = activations
  }

  func detach(scene: UIWindowScene) {
    scenes[ObjectIdentifier(scene)] = nil
  }

  /// The window a presentation goes to (`ScenePresentationTarget`): `received` when it is
  /// still attached, else the key active window, else the most recent one.
  /// `vault`: a link naming a vault prefers a window whose page has it open.
  private func targetWindow(received: UIWindowScene? = nil, vault: String? = nil) -> UIWindow? {
    scenes = scenes.filter { $0.value.scene != nil && $0.value.window != nil }
    let candidates = scenes.compactMap { id, attached -> ScenePresentationCandidate<ObjectIdentifier>? in
      guard let scene = attached.scene, let window = attached.window else { return nil }
      return ScenePresentationCandidate(
        id: id, isForegroundActive: scene.activationState == .foregroundActive,
        hasKeyWindow: window.isKeyWindow, lastActivation: attached.lastActivation,
        vaultId: Self.indexHandler(in: window).flatMap { WebLayerDeepLinkInbox.shared.openVault(for: $0.clientId) }
      )
    }
    guard let id = ScenePresentationTarget.choose(candidates, received: received.map(ObjectIdentifier.init), vault: vault) else { return nil }
    return scenes[id]?.window
  }

  /// The window's web view's `poutine-index:` handler: its id keys the window's link queue and open vault.
  private static func indexHandler(in window: UIWindow) -> PoutineIndexSchemeHandler? {
    SceneWebLayer.bridgeViewController(in: window.rootViewController)?.bridge?.webView?
      .configuration.urlSchemeHandler(forURLScheme: PoutineIndexSchemeHandler.scheme) as? PoutineIndexSchemeHandler
  }

  private func topViewController(received: UIWindowScene? = nil) -> UIViewController? {
    var top = targetWindow(received: received)?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }

  // MARK: Links

  /// Native handling for capture deep links (in the window that opened them); false for
  /// links the web layer owns.
  func handle(url: URL, in scene: UIWindowScene?) -> Bool {
    guard url.scheme == "poutine", url.host == "capture" else { return false }
    switch url.path {
    case "/type":
      presentComposer(target: url.query?.contains("target=note") == true ? .note : .captureDefault, in: scene)
      return true
    case "/record":
      // Any app or web page can open a poutine:// URL, so a link never turns the microphone
      // on by itself: stopping is immediate, starting needs the user's tap in our own alert.
      // (App Intents / Shortcuts / the Action button call CaptureIntentActions directly.)
      if runtime.isRecording {
        Task { _ = await runtime.stopRecording() }
      } else {
        confirmRecordingFromLink(in: scene)
      }
      return true
    default:
      return false
    }
  }

  /// Hand a `poutine://` link to one scene's web layer: the scene that received it, or the
  /// one `ScenePresentationTarget` picks. Kept pending until a scene attaches, then queued for
  /// that window's page (`WebLayerDeepLinkInbox`): the page takes it when it starts, or at the
  /// `poutineDeepLinkPending` signal if it is already listening. A cold launch's page has not
  /// loaded yet when the link arrives, so pushing it into the web view lost it.
  func openDeepLink(_ url: String, in scene: UIWindowScene? = nil) {
    guard let parsed = URL(string: url) else { return }
    guard let window = targetWindow(received: scene, vault: PoutineDeepLink.linkVaultId(for: parsed)),
          let handler = Self.indexHandler(in: window) else {
      PoutineDeepLink.queuePending(url, in: &pendingDeepLinks)
      return
    }
    WebLayerDeepLinkInbox.shared.queue(PoutineDeepLink.webLayerPayload(for: parsed), for: handler.clientId)
    SceneWebLayer.dispatch("poutineDeepLinkPending", detail: [:], to: window)
  }

  /// Ask before a `poutine://capture/record` link starts recording (visible, in-app,
  /// user-initiated). Deferred until a window exists.
  private func confirmRecordingFromLink(in scene: UIWindowScene?) {
    guard let host = topViewController(received: scene) else {
      pendingRecordingConfirmation = true
      return
    }
    if host is UIAlertController { return } // already asking
    let alert = UIAlertController(
      title: "Start recording?",
      message: "A link asked Poutine to record a voice capture with the microphone.",
      preferredStyle: .alert
    )
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Record", style: .default) { [weak self] _ in
      guard let self else { return }
      Task<Void, Never> { _ = await SurfacedMobileFailure.optional("capture.deep_link_record", { try await self.runtime.startRecording(source: "deep_link") }) }
    })
    host.present(alert, animated: true)
  }

  // MARK: CaptureIntentHandling

  var isRecording: Bool { runtime.isRecording }

  func startRecording(source: String) async throws {
    try await runtime.startRecording(source: source)
  }

  func stopRecording() async {
    await runtime.stopRecording()
  }

  func presentComposer(target: CaptureTarget) {
    presentComposer(target: target, in: nil)
  }

  private func presentComposer(target: CaptureTarget, in scene: UIWindowScene?) {
    guard let host = topViewController(received: scene) else {
      pendingComposerTarget = target
      return
    }
    if let existing = host as? CaptureComposerViewController ?? (host as? UINavigationController)?.viewControllers.first as? CaptureComposerViewController {
      existing.focus()
      return
    }
    let composer = CaptureComposerViewController(target: target) { [weak self] text, chosen in
      try self?.runtime.captureText(text, target: chosen, source: "type_intent")
    }
    let navigation = UINavigationController(rootViewController: composer)
    navigation.modalPresentationStyle = .formSheet
    host.present(navigation, animated: false)
  }

  func presentPending() {
    openDeepLink("poutine://capture/pending")
  }

  func captureText(_ text: String, target: CaptureTarget, source: String) throws -> CaptureItem {
    try runtime.captureText(text, target: target, source: source)
  }

  /// A pass (inside its own keep-alive window) the intent waits for, at most `seconds`; the
  /// window and the BG fallback finish what is left once the intent returns.
  func finishCaptures(waitingAtMost seconds: Double) async {
    let runtime = runtime
    await withTaskGroup(of: Void.self) { group in
      group.addTask { _ = await runtime.processNow() }
      group.addTask { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) } // best-effort: the wait ends when the group is cancelled
      await group.next()
      group.cancelAll()
    }
  }
}
