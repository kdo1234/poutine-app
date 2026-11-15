import Foundation
import PoutineCapture
import PoutineSyncCore

/// Bootstrap side of the Inbox project; its definition lives in PoutineCapture
/// (`InboxProject`), shared with the capture pipeline.
extension InboxProject {
  public static func ensureExists(fileSystem: MobileVaultFileSystemAdapter, now: Date = Date()) async throws {
    let projectURL = try fileSystem.openInFilesURL(for: relativePath)
    guard !FileManager.default.fileExists(atPath: projectURL.path) else { return }
    _ = try await fileSystem.writeFileAtomically(Data(toml(timestamp: UtcTimestamp.string(from: now)).utf8), to: relativePath)
  }
}
