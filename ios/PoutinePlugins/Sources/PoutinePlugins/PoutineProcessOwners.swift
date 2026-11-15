import Foundation
import PoutineLanApple
import PoutineLoggingOSLog
import PoutineVaultPathApple
@preconcurrency import PoutineMobileCore

/// The per-process owners behind the plugins (APP-5), installed once from
/// `application(_:didFinishLaunchingWithOptions:)`.
///
/// Every scene (iPad window) has its own Capacitor bridge and plugin instances, and a
/// plugin's `load()` runs once per bridge and only after a scene connects. What exists once
/// per process — BG task registration, app-lifecycle observers that act on process-wide state
/// — is installed here instead, before any scene, so it runs exactly once and also in a
/// background launch with no window.
public enum PoutineProcessOwners {
  public static func installAtLaunch() {
    // Apple edges of the shared packages (SYNC-5), before any log line or vault path.
    PoutineOSLog.install()
    DarwinVaultPathPosix.install()
    // The JavaScript runtime of the shared merge engine (SYNC-5), before anything can sync.
    PoutineMobileJSRuntime.install()
    // LAN sync: BG task registration, background submit, foreground re-arm, wake info,
    // pending-peer wake, the background push window.
    PoutineLanSyncRuntime.installAtLaunch()
    // Vault write queues: commit what they hold when the app leaves the foreground.
    PoutineVaultWriteDrain.installAtLaunch()
    // MLX: a memory warning unloads the resident model once.
    PoutineMLXModels.installAtLaunch()
    // The device index: one owner that indexes every vault from the queues, syncs and the
    // vault-open catch-up, with or without a web view (READ-6).
    PoutineDeviceIndex.installAtLaunch()
    // Quick capture: the BG processing task that finishes captures with no foreground.
    QuickCaptureRuntime.installAtLaunch()
  }
}
