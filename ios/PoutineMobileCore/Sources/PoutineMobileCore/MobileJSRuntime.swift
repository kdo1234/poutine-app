import Foundation
import PoutineCapture
import PoutineGitCore
import PoutineJSHost
import PoutineJSHostJSC
import PoutineSyncCore

/// The iOS app's JavaScript runtime choice (SYNC-5): the shared engines — the merge engine
/// (PoutineGitCore), the device index (PoutineIndexCore) and the capture title reader (PoutineCapture) — take a `JSBundleRuntime` and name
/// no Apple framework; this platform edge picks JavaScriptCore for them.
public enum PoutineMobileJSRuntime {
  /// The runtime every device index context runs in.
  public static let factory: JSBundleRuntimeFactory = JSCBundleRuntime.factory

  /// Installs the merge engine's runtime for this process (idempotent: the process owners at
  /// launch, and every sync composition in `PoutineMobileRuntimeFactory`, so a test host or
  /// extension that builds a vault runtime merges in the same engine).
  public static func install() {
    MergeEngine.installRuntime(factory)
    // A native capture's title is read by the app's own quick-add parser (unit 7).
    QuickAddReader.installRuntime(factory)
    // Settings.yaml and TOML field reads are the TypeScript reader. One runtime, not a context per read.
    VaultIdentity.installRuntime(factory)
  }
}
