import Foundation
import PoutineCapture

/// Where a capture goes when it is processed, without a web view (a Watch handoff, an App
/// Intent that does not open the app, a share while Poutine was not running): the Capture
/// vault setting's vault, mounted natively when this process has not mounted it yet, with
/// the same trust and validation the web layer's `PoutineVault.mountVault` uses (the mounted
/// vault registry: the app's container or a remembered folder grant, a vault root, its git
/// repository bootstrapped). A capture is never silently rerouted: a vault that can't be
/// mounted right now keeps it pending with the reason; only a vault that is gone from this
/// device falls back to the primary vault, and the capture says so.
public enum CaptureVaultLocator {
  public typealias Mount = @Sendable (String) async throws -> URL

  public enum Resolution: Equatable, Sendable {
    /// Write here (`notice`: why it is not the vault the setting names).
    case vault(URL, notice: String?)
    /// Keep the captures pending (`reason` shown on their rows).
    case waiting(reason: String)
  }

  /// - Parameters:
  ///   - wanted: the resolved Capture vault (setting, then last used); nil = the primary.
  ///   - name: the vault's name for messages.
  ///   - mounted: the vault's root when this process has it mounted, else nil.
  ///   - mount: mounts it (throws when it may not be mounted now).
  ///   - currentRoot: the folder the vault is in now (nil: gone from this device; iOS moves
  ///     the app container on reinstall, `CaptureVaultRootLocator`).
  ///   - isBootstrapped: the folder is a vault Poutine opened (`.poutine/`).
  public static func resolve(
    wanted: String?,
    name: String?,
    primary: URL,
    mounted: (String) -> URL?,
    mount: Mount,
    currentRoot: (String) -> URL?,
    isBootstrapped: (URL) -> Bool
  ) async -> Resolution {
    guard let wanted, !wanted.isEmpty, !sameRoot(wanted, primary.path) else {
      return isBootstrapped(primary) ? .vault(primary, notice: nil) : .waiting(reason: CaptureProcessingError.waitingForVault.localizedDescription)
    }
    let label = name.map { "“\($0)”" } ?? "The Capture vault"
    if let root = mounted(wanted), isBootstrapped(root) { return .vault(root, notice: nil) }
    guard let here = currentRoot(wanted) else {
      guard isBootstrapped(primary) else { return .waiting(reason: CaptureProcessingError.waitingForVault.localizedDescription) }
      return .vault(primary, notice: "\(label) is no longer on this device, so this was saved to the main vault.")
    }
    do {
      let root = try await mount(here.path)
      guard isBootstrapped(root) else { return .waiting(reason: "Waiting for \(label) to finish opening.") }
      return .vault(root, notice: nil)
    } catch {
      return .waiting(reason: "Waiting for \(label): \(error.localizedDescription)")
    }
  }

  private static func sameRoot(_ lhs: String, _ rhs: String) -> Bool {
    MountedVaultRegistry<Int>.canonicalPath(URL(fileURLWithPath: lhs, isDirectory: true))
      == MountedVaultRegistry<Int>.canonicalPath(URL(fileURLWithPath: rhs, isDirectory: true))
  }
}
