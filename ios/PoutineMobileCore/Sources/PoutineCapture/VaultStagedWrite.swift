import Foundation
import PoutineFileProtection
import PoutineSyncCore

/// The vault's atomic file write: the bytes go to a staging file under the vault's
/// `.poutine/staging/` (git-ignored, never synced, never indexed: `.poutine/` is
/// runtime-internal), are flushed, then renamed over the target. A process killed at
/// any point leaves the target either as it was or fully written, and any partial
/// write only as a staging file — never a sibling in an object folder.
///
/// Foundation's atomic file write stages next to the target
/// (`<name>.sb-<hash>-<random>`): a kill -9 between its write and rename left that
/// file in the object folder, where the commit and sync picked it up as a vault file
/// (capture.kill9 chaos, seed 3). The staging folder is swept by the folder's single
/// writer when it starts (`sweep`), so the leftovers of a killed process go with it.
public enum VaultStagedWrite {
  public static let stagingRelativePath = ".poutine/staging"

  public static func stagingDirectory(in root: URL) -> URL {
    root.appendingPathComponent(stagingRelativePath, isDirectory: true)
  }

  /// Writes `data` to `url` (inside `root`, same volume) through a staging file.
  /// `beforeRename` runs with the staged file complete and the target untouched (tests
  /// fail or kill the process there).
  public static func write(
    _ data: Data,
    to url: URL,
    root: URL,
    protection: VaultFileProtection.Item? = nil,
    beforeRename: () throws -> Void = {}
  ) throws {
    let fileManager = FileManager.default
    let staging = stagingDirectory(in: root)
    let folderAttributes = protection.flatMap { VaultFileProtection.creationAttributes($0, isDirectory: true) }
    try fileManager.createDirectory(at: staging, withIntermediateDirectories: true, attributes: folderAttributes)
    try fileManager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: folderAttributes)
    try VaultPathContainment.writeAtomically(data, to: url, stagingDirectory: staging, beforeRename: beforeRename)
    // The rename replaced the file, so the protection is applied to the new one.
    if let protection { try VaultFileProtection.apply(protection, to: url, fileManager: fileManager) }
  }

  /// Removes every staging file a killed write left behind. Only the folder's single writer
  /// calls it, before its first write (a staging file is never shared between writes).
  public static func sweep(root: URL) {
    let fileManager = FileManager.default
    let staging = stagingDirectory(in: root)
    for url in (SurfacedMobileFailure.optional("mobile.vault_staged_write.contents_of_directory", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: staging, includingPropertiesForKeys: nil) })) ?? [] {
      _ = SurfacedMobileFailure.optional("mobile.vault_staged_write.remove_item", absentIfMissing: true, { try fileManager.removeItem(at: url) })
    }
  }
}
