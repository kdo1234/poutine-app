#if canImport(PoutineJSHostJSC)
import PoutineJSHostJSC
#else
import PoutineSyncTestSupport
#endif
import PoutineJSHost

/// The JavaScript runtime the tests inject: JavaScriptCore on Apple systems, Node elsewhere.
#if canImport(PoutineJSHostJSC)
let testIndexRuntime: JSBundleRuntimeFactory = JSCBundleRuntime.factory
#else
let testIndexRuntime: JSBundleRuntimeFactory = NodeJSBundleRuntime.factory
#endif
