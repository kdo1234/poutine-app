import PoutineJSHostJSC
@testable import PoutineSyncCore

/// The vault settings reader's runtime in this test process (SYNC-5). Idempotent.
func installVaultIdentityRuntimeForTests() {
  VaultIdentity.installRuntime(JSCBundleRuntime.factory)
}
