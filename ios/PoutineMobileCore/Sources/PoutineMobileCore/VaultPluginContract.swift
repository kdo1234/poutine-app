import Foundation

/// How a PoutineVault file method reaches the vault (STORE-9). The Capacitor
/// plugin target has no test target, so the route lives here and the plugin asks it.
public enum VaultPluginWriteRoute: Equatable {
  case queue(VaultWriteJobKind)
  case runtimeAppend
}

public enum VaultPluginWrites {
  public static let webViewSource = VaultWriteSource.localNative
  /// Bootstrap settles an interrupted restore as this exclusive job.
  public static let interruptedRestoreReason = VaultExclusiveJobReason.restore

  public static func route(method: String, relativePath: String) -> VaultPluginWriteRoute? {
    switch method {
    case "writeFile":
      return .queue(.write)
    case "writeBinaryFile":
      return .queue(.writeBinary)
    case "appendFile":
      if MobileRuntimeInternalPaths.isRuntimeInternal(relativePath) { return .runtimeAppend }
      return .queue(.append)
    case "deleteFile":
      return .queue(.delete)
    case "moveFile":
      return .queue(.move)
    default:
      return nil
    }
  }
}

/// Names the web view already listens for. Old names stay gone.
public enum VaultPluginEvents {
  public static let filesChanged = "vaultFilesChanged"
  public static let indexChanged = "indexChanged"
}

/// `ios_` plus the scene id, with anything outside `[A-Za-z0-9_-]` replaced by `_`.
public enum MobileWindowId {
  public static let platform = "ios"

  public static func fromSceneId(_ sceneId: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_-"))
    let sanitized = sceneId.unicodeScalars.map { allowed.contains($0) ? Character($0) : Character("_") }
    let suffix = String(sanitized).trimmingCharacters(in: CharacterSet(charactersIn: "_"))
    return "ios_\(suffix.isEmpty ? "scene_unknown" : suffix)"
  }
}
