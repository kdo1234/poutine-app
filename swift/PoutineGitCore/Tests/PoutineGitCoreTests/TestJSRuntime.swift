import PoutineGitCore
import PoutineJSHost
#if canImport(PoutineJSHostJSC)
import PoutineJSHostJSC
#else
import PoutineSyncTestSupport
#endif
import PoutineSyncCore

/// The merge engine's, the vault settings reader's and the backup-tar path rules' JavaScript
/// runtime in this test process (SYNC-5: the shared engines take their runtime from the platform
/// edge, and a test target is one). Idempotent: every suite or helper that merges, reads a vault
/// id or unpacks a backup tar installs it first.
enum TestJSRuntime {
  /// This platform's bundle runtime: JavaScriptCore on Apple, node on Linux.
  #if canImport(PoutineJSHostJSC)
  static let factory: JSBundleRuntimeFactory = JSCBundleRuntime.factory
  #else
  static let factory: JSBundleRuntimeFactory = NodeJSBundleRuntime.factory
  #endif

  static func install() {
    MergeEngine.installRuntime(factory)
    VaultIdentity.installRuntime(factory)
    GitBackupTar.installRuntime(factory)
  }
}
