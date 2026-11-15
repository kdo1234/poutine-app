#if DEBUG
  import Foundation
  @preconcurrency import PoutineMobileCore

  /// Launch-argument seeds of the primary vault for UI tests (debug builds only).
  public enum UITestVaultSeeds {
    /// `--poutine-ui-test-mature-vault` (UITestMatureVaultSeed): run before the page boots and reads the settings.
    public static func applyIfRequested(arguments: [String] = ProcessInfo.processInfo.arguments) {
      guard UITestMatureVaultSeed.isRequested(arguments: arguments) else { return }
      UITestMatureVaultSeed.apply(vaultRoot: MobileRuntimeStore.shared.currentVaultRoot)
    }
  }
#endif
