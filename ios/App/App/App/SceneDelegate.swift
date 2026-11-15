import UIKit
import WebKit
import Capacitor
import PoutineCapture
import PoutineMobileCore
import PoutinePlugins
import PoutineSyncCore

/// One window scene (an iPad window, or the iPhone's only one) and the Capacitor bridge it
/// owns. Scene lifecycle events (checkpoint, foreground) go to THIS scene's web view only,
/// the privacy overlay covers this scene's window, and links it receives open in it.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private static let logger = PoutineNativeLogger(category: "checkpoint")
    var window: UIWindow?
    private var privacyOverlay: UIView?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = makePoutineRootViewController()
        window.makeKeyAndVisible()
        self.window = window
        CaptureAppIntegration.shared.attach(scene: windowScene, window: window)
        // A cold launch from a poutine:// link (widget, Shortcuts) arrives here, not in openURLContexts.
        if let url = connectionOptions.urlContexts.first?.url, url.scheme == "poutine" {
            if !CaptureAppIntegration.shared.handle(url: url, in: windowScene) {
                CaptureAppIntegration.shared.openDeepLink(url.absoluteString, in: windowScene)
            }
        }
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        guard let windowScene = scene as? UIWindowScene else { return }
        CaptureAppIntegration.shared.detach(scene: windowScene)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        hidePrivacyOverlay()
        if let windowScene = scene as? UIWindowScene { CaptureAppIntegration.shared.sceneDidBecomeActive(windowScene) }
    }

    func sceneWillResignActive(_ scene: UIScene) {
        showPrivacyOverlay()
        dispatchToWebLayer("poutineAppCheckpoint", detail: ["reason": "sceneWillResignActive"])
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        holdCheckpoint("sceneDidEnterBackground")
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        // L2 "Sync when I get home": idempotent re-attach of the home geofence.
        PoutineHomeArrival.resumeInForeground()
        // The web layer refreshes vault state and consumes incoming Safari extension clips.
        dispatchToWebLayer("poutineAppForeground", detail: [:])
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        guard let url = URLContexts.first?.url, url.scheme == "poutine", let windowScene = scene as? UIWindowScene else { return }
        if CaptureAppIntegration.shared.handle(url: url, in: windowScene) { return }
        CaptureAppIntegration.shared.openDeepLink(url.absoluteString, in: windowScene)
    }

    /// Dispatch a DOM event into this scene's web view.
    func dispatchToWebLayer(_ eventName: String, detail: [String: Any]) {
        SceneWebLayer.dispatch(eventName, detail: detail, to: window)
    }

    /// Z5: the checkpoint event (the lock and the web flush listen), plus a flush request
    /// whose ack ends a background task held open meanwhile (`UnsavedDataCheckpoint`), so iOS
    /// does not suspend the app while the web layer is still writing the last edits.
    func holdCheckpoint(_ reason: String) {
        dispatchToWebLayer("poutineAppCheckpoint", detail: ["reason": reason])
        guard let webView = SceneWebLayer.bridgeViewController(in: window?.rootViewController)?.bridge?.webView else { return }
        let logger = Self.logger
        UnsavedDataCheckpoint.hold(keepAlive: UIKitCheckpointKeepAlive.shared, requestFlush: { ack in
            webView.callAsyncJavaScript(
                SceneWebLayer.flushUnsavedDataScript, arguments: ["reason": "native:\(reason)"], in: nil, in: .page
            ) { result in
                if case .success(let value) = result { ack((value as? Bool) ?? false) } else { ack(false) }
            }
        }, done: { flushed in
            // How the checkpoint ended, in the event name (details are private in the unified log):
            // the web layer acked its flush, or it did not (expiry, an unreachable page, ok false).
            logger.info(flushed ? "native.checkpoint.flushed" : "native.checkpoint.not_flushed", .safe(["reason": .string(reason)]))
        })
    }

    // MARK: - Privacy Snapshot Overlay

    /// Covers this scene's window while it is inactive, so its app-switcher snapshot shows no vault content.
    private func showPrivacyOverlay() {
        guard privacyOverlay == nil, let window else { return }

        let overlay = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterialDark))
        overlay.frame = window.bounds
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]

        let icon = UILabel()
        icon.text = "🔒"
        icon.font = .systemFont(ofSize: 44)
        icon.sizeToFit()
        icon.center = CGPoint(x: overlay.contentView.bounds.midX, y: overlay.contentView.bounds.midY - 20)
        icon.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
        overlay.contentView.addSubview(icon)

        window.addSubview(overlay)
        privacyOverlay = overlay
    }

    private func hidePrivacyOverlay() {
        privacyOverlay?.removeFromSuperview()
        privacyOverlay = nil
    }
}

/// Native → web DOM events, addressed to a scene's own bridge. Each scene (iPad window) has
/// its own web view: an event for one scene goes to that scene's bridge, an app-wide event
/// goes to every connected scene's bridge exactly once, and nothing is addressed through
/// "the key window" except input that arrived there (key commands).
@MainActor
enum SceneWebLayer {
    static func dispatch(_ eventName: String, detail: [String: Any], to window: UIWindow?) {
        guard
            let bridge = bridgeViewController(in: window?.rootViewController)?.bridge,
            let json = SurfacedSyncFailure.optional("scene.web_event_json", { try JSONSerialization.data(withJSONObject: detail) }),
            let jsonString = String(data: json, encoding: .utf8)
        else { return }
        let js = "window.dispatchEvent(new CustomEvent('\(eventName)', { detail: \(jsonString) }))"
        bridge.webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    /// Sends `poutineFlushUnsavedData` and resolves with the `ok` of its `poutineUnsavedDataFlushed`
    /// ack (src/app/useAppShellSideEffects.ts answers it; the request/ack Electron uses).
    /// The id matches that ack, so it is `crypto.randomUUID`, never `Math.random` (CH2).
    static let flushUnsavedDataScript = """
        const requestId = `ios-${crypto.randomUUID()}`
        return await new Promise((resolve) => {
          const onFlushed = (event) => {
            if (event.detail?.requestId !== requestId) return
            window.removeEventListener('poutineUnsavedDataFlushed', onFlushed)
            resolve(event.detail.ok === true)
          }
          window.addEventListener('poutineUnsavedDataFlushed', onFlushed)
          window.dispatchEvent(new CustomEvent('poutineFlushUnsavedData', { detail: { requestId, reason } }))
        })
        """

    /// Termination: every connected scene holds its checkpoint (`SceneDelegate.holdCheckpoint`).
    static func holdCheckpointInAllScenes(_ reason: String) {
        for scene in UIApplication.shared.connectedScenes {
            (scene.delegate as? SceneDelegate)?.holdCheckpoint(reason)
        }
    }

    /// The scene whose window is the app's key window: where keyboard input arrives
    /// (`ScenePresentationTarget.keyInput`). In Split View both scenes are foreground-active
    /// and each has a key window of its own, so "has a key window" picked whichever came first.
    static func keyScene() -> SceneDelegate? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let candidates = scenes.map { scene in
            ScenePresentationCandidate(
                id: ObjectIdentifier(scene), isForegroundActive: scene.activationState == .foregroundActive,
                hasKeyWindow: scene.windows.contains { $0.isKeyWindow }, lastActivation: 0
            )
        }
        guard let key = ScenePresentationTarget.keyInput(candidates) else { return nil }
        return scenes.first { ObjectIdentifier($0) == key }?.delegate as? SceneDelegate
    }

    /// The bridge view controller is not necessarily the window root (on iPhone it is nested
    /// inside a navigation controller), so search the controller hierarchy for it.
    static func bridgeViewController(in root: UIViewController?) -> CAPBridgeViewController? {
        guard let root else { return nil }
        if let bridge = root as? CAPBridgeViewController { return bridge }
        if let tab = root as? UITabBarController {
            for child in tab.viewControllers ?? [] {
                if let found = bridgeViewController(in: child) { return found }
            }
        }
        if let nav = root as? UINavigationController {
            for child in nav.viewControllers {
                if let found = bridgeViewController(in: child) { return found }
            }
        }
        for child in root.children {
            if let found = bridgeViewController(in: child) { return found }
        }
        if let presented = root.presentedViewController {
            if let found = bridgeViewController(in: presented) { return found }
        }
        return nil
    }
}

/// UIKit's background task as the checkpoint's keep-alive. Scene callbacks, the expiry
/// handler and the web view's completion all run on the main thread.
final class UIKitCheckpointKeepAlive: CheckpointKeepAlive, Sendable {
    static let shared = UIKitCheckpointKeepAlive()

    func begin(name: String, expired: @escaping () -> Void) -> Int {
        // isolation: UIKit runs this expiry handler on the main thread, which is where the task begins.
        struct Handler: @unchecked Sendable { let expired: () -> Void }
        let handler = Handler(expired: expired)
        return MainActor.assumeIsolated {
            UIApplication.shared.beginBackgroundTask(withName: name) { handler.expired() }.rawValue
        }
    }

    func end(_ token: Int) {
        MainActor.assumeIsolated {
            UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: token))
        }
    }
}
