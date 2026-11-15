import PoutineJSHostJSC
import PoutineSyncCore

/// Field reads and TOML strings use the vault-identity runtime (RULE-1). Idempotent.
func installTomlFieldRuntimeForTests() {
  VaultIdentity.installRuntime(JSCBundleRuntime.factory)
}
