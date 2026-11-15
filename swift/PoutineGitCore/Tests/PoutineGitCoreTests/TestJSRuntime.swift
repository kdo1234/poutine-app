import PoutineGitCore
import PoutineJSHostJSC
import PoutineSyncCore

/// The merge engine's, the vault settings reader's and the backup-tar path rules' JavaScript
/// runtime in this test process (SYNC-5: the shared engines take their runtime from the platform
/// edge, and a test target is one). Idempotent: every suite or helper that merges, reads a vault
/// id or unpacks a backup tar installs it first.
enum TestJSRuntime {
  static func install() {
    MergeEngine.installRuntime(JSCBundleRuntime.factory)
    VaultIdentity.installRuntime(JSCBundleRuntime.factory)
    GitBackupTar.installRuntime(JSCBundleRuntime.factory)
  }
}
