import Foundation
import PoutineCapture

public enum CaptureVaultPublishError: Error, Equatable, LocalizedError {
  case vaultMissing(String)

  public var errorDescription: String? {
    switch self {
    case .vaultMissing: "The vault this capture was saved to is not on this device any more."
    }
  }
}

/// Where a vault a capture was saved to lives now. iOS moves the app's data
/// container on reinstall (and may on update), so a stored absolute root under
/// `…/<old container>/Documents/` is re-anchored on the current Documents folder.
public enum CaptureVaultRootLocator {
  public static func currentRoot(
    savedRoot: String,
    documentsDirectory: URL,
    isVault: (URL) -> Bool = { FileManager.default.fileExists(atPath: $0.appendingPathComponent(".poutine").path) }
  ) -> URL? {
    let saved = URL(fileURLWithPath: savedRoot, isDirectory: true)
    if isVault(saved) { return saved }
    guard let range = savedRoot.range(of: "/Documents/", options: .backwards) else { return nil }
    let relative = savedRoot[range.upperBound...].trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !relative.isEmpty else { return nil }
    let moved = documentsDirectory.appendingPathComponent(relative, isDirectory: true)
    return isVault(moved) ? moved : nil
  }
}

/// The app's capture hand-off: commit the capture like an in-app save (the vault's commit
/// path, one commit per capture). Its files were written through the vault's write queue
/// (`QueuedCaptureVaultWriter`), so the device index already took them from the queue's change
/// events, with or without a web view (READ-6, STORE-11). A failed commit throws, so the
/// processor retries it.
public struct CaptureVaultCommitPublisher: CaptureVaultPublishing {
  public typealias Commit = @Sendable (URL) async throws -> Void
  public typealias ResolveRoot = @Sendable (String) -> URL?

  private let commit: Commit
  private let resolveRoot: ResolveRoot

  public init(commit: @escaping Commit, resolveRoot: @escaping ResolveRoot = { URL(fileURLWithPath: $0, isDirectory: true) }) {
    self.commit = commit
    self.resolveRoot = resolveRoot
  }

  public func publish(_ publication: CaptureVaultPublication) async throws {
    guard let root = resolveRoot(publication.vaultRoot) else {
      throw CaptureVaultPublishError.vaultMissing(publication.vaultRoot)
    }
    try await commit(root)
  }
}
