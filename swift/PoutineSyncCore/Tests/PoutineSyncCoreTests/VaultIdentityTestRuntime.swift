import PoutineJSHost
#if canImport(PoutineJSHostJSC)
import PoutineJSHostJSC
#else
import PoutineSyncTestSupport
#endif
@testable import PoutineSyncCore

/// This platform's bundle runtime: JavaScriptCore on Apple, node on Linux.
#if canImport(PoutineJSHostJSC)
let testBundleRuntimeFactory: JSBundleRuntimeFactory = JSCBundleRuntime.factory
#else
let testBundleRuntimeFactory: JSBundleRuntimeFactory = NodeJSBundleRuntime.factory
#endif

/// The vault settings reader's runtime in this test process (SYNC-5). Idempotent.
func installVaultIdentityRuntimeForTests() {
  VaultIdentity.installRuntime(testBundleRuntimeFactory)
}
