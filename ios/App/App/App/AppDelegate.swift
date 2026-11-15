import UIKit
import Capacitor
import PoutineCapture
import PoutinePlugins
import UserNotifications

/// Process-level setup and app-wide events. Scene lifecycle (checkpoint, foreground, the
/// privacy overlay, deep links) belongs to each scene's `SceneDelegate` — UIKit does not send
/// the application-level resign/background/foreground/open-URL callbacks to a scene-based
/// app — so nothing here reaches a web view through "the key window" except key commands,
/// which arrive in that window.
@main
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // L2 "Sync when I get home": re-open the home geofence monitor first thing so a
        // (background) relaunch for a region event receives it.
        PoutineHomeArrival.resumeAtLaunch(launchedForLocation: launchOptions?[.location] != nil)
        #if DEBUG
            // UI-test switches, before any scene, web view or keyboard exists.
            UITestLaunchOptions.applyAtLaunch()
        #endif
        // The per-process owners (APP-5): LAN sync's BG tasks must be registered once, before
        // launch finishes (a background launch for a BG task has no scene, so no bridge would
        // ever load the plugin), and the vault write drain, the restore gate and the MLX
        // memory-warning unload exist once per process, not once per window.
        PoutineProcessOwners.installAtLaunch()
        UNUserNotificationCenter.current().delegate = self
        PoutineWatchQuickCaptureBridge.shared.start()
        // Q1: quick-capture intents (Action button, Controls, Siri) and the outbox processor.
        CaptureAppIntegration.shared.install()
        // L2: silent background pushes from a paired Mac need no user permission; the
        // token goes to paired Macs over the authenticated LAN channel only.
        application.registerForRemoteNotifications()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PoutineLanWake.didRegisterForRemoteNotifications(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PoutineLanWake.didFailToRegisterForRemoteNotifications(error)
    }

    /// A Mac has commits this device lacks: run a short LAN catch-up in the ~30 s
    /// background window and report the result exactly once.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        PoutineLanWake.handleSilentPush { result in completionHandler(result) }
    }

    /// UIKit's background-fetch launch (the "fetch" background mode). The iOS simulator
    /// also delivers `simctl push` content-available payloads this way (as a fetch
    /// action without the payload), so it runs the same short catch-up.
    func application(_ application: UIApplication, performFetchWithCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        PoutineLanWake.handleSilentPush { result in completionHandler(result) }
    }

    /// UIKit builds the iPadOS menu bar here (the web view's `buildMenu` is never asked for `.main`).
    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        if builder.system == .main { HardwareKeyMainMenu.build(with: builder) }
    }

    /// App-wide: every scene's web view gets one final checkpoint, its flush held open (Z5).
    func applicationWillTerminate(_ application: UIApplication) {
        SceneWebLayer.holdCheckpointInAllScenes("willTerminate")
    }
}

extension AppDelegate: @MainActor UNUserNotificationCenterDelegate {
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound, .badge])
    }
}

func makePoutineRootViewController() -> UIViewController {
    let bridgeViewController = PoutineBridgeViewController()
    if UIDevice.current.userInterfaceIdiom == .phone {
        return PoutineRootNavigationController(contentViewController: bridgeViewController)
    }
    return bridgeViewController
}

#if DEBUG
    /// Process-wide switches a UI test passes as launch arguments, applied first thing at launch. DEBUG only: a
    /// release build has no code for them, whatever its arguments.
    enum UITestLaunchOptions {
        /// `--poutine-ui-test-no-animations` (IPadUsabilityTourUITests): UIKit animations off for the whole process.
        static let noAnimationsArgument = "--poutine-ui-test-no-animations"

        @MainActor
        static func applyAtLaunch(arguments: [String] = ProcessInfo.processInfo.arguments) {
            if arguments.contains(noAnimationsArgument) { UIView.setAnimationsEnabled(false) }
        }
    }

    /// `--poutine-ui-test-key-log` (HardwareKeyCommandsUITests): a tiny accessibility-visible label
    /// ("key-command-log") that counts every key command the app dispatches, as `id=count;...`.
    @MainActor
    enum KeyCommandUITestLog {
        private static var counts: [String: Int] = [:]
        private static var label: UILabel?

        static func record(_ command: String) {
            guard ProcessInfo.processInfo.arguments.contains("--poutine-ui-test-key-log") else { return }
            counts[command, default: 0] += 1
            guard let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .flatMap(\.windows).first(where: { $0.isKeyWindow }) ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows).first else { return }
            let label = Self.label ?? makeLabel()
            if label.superview !== window { window.addSubview(label) }
            label.text = counts.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ";")
            label.sizeToFit()
            label.frame.origin = CGPoint(x: 4, y: window.bounds.height - label.frame.height - 4)
        }

        private static func makeLabel() -> UILabel {
            let made = UILabel()
            made.font = .systemFont(ofSize: 9)
            made.numberOfLines = 0
            made.isUserInteractionEnabled = false
            made.isAccessibilityElement = true
            made.accessibilityIdentifier = "key-command-log"
            label = made
            return made
        }
    }
#endif
