import Foundation
import PoutineCapture
import PoutineShareStagingApple

/// Staging for the iOS "Import file" Files picker.
///
/// The picked file is copied into the vault's git-ignored `.poutine/picked/`
/// area; JS then moves it to `assets/<id>/<fileName>` with the
/// vault's moveFile, so the bytes never cross the Capacitor bridge as base64.
/// The source file is copied, never moved or modified.
public enum SourcePickStaging {
  public static let stagingDirectory = ".poutine/picked"

  public struct StagedFile: Equatable, Sendable {
    public let relativePath: String
    public let fileName: String
    public let byteSize: Int
  }

  public static func stage(pickedFile: URL, vaultRoot: URL, token: String, fileManager: FileManager = .default) throws -> StagedFile {
    let accessing = pickedFile.startAccessingSecurityScopedResource()
    defer { if accessing { pickedFile.stopAccessingSecurityScopedResource() } }
    let fileName = SourceFileName.sanitized(pickedFile.lastPathComponent)
    let folderRelativePath = "\(stagingDirectory)/\(SourceFileName.sanitized(token))"
    let folder = vaultRoot.appendingPathComponent(folderRelativePath, isDirectory: true)
    try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
    let destination = folder.appendingPathComponent(fileName)
    if fileManager.fileExists(atPath: destination.path) { try fileManager.removeItem(at: destination) }
    try fileManager.copyItem(at: pickedFile, to: destination)
    let size = (try fileManager.attributesOfItem(atPath: destination.path)[.size] as? NSNumber)?.intValue ?? 0
    return StagedFile(relativePath: "\(folderRelativePath)/\(fileName)", fileName: fileName, byteSize: size)
  }

  /// Staging copies are moved into place right away; anything older than
  /// `olderThan` seconds was abandoned (the app quit mid-pick) and is removed.
  public static func removeStaleStagingCopies(vaultRoot: URL, olderThan: TimeInterval = 86_400, fileManager: FileManager = .default) {
    let staging = vaultRoot.appendingPathComponent(stagingDirectory, isDirectory: true)
    guard let folders = SurfacedMobileFailure.optional("mobile.source_pick_staging.contents_of_directory", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: staging, includingPropertiesForKeys: [.contentModificationDateKey]) }) else { return }
    let cutoff = Date(timeIntervalSinceNow: -olderThan)
    for folder in folders {
      let modified = (SurfacedMobileFailure.flattened("mobile.source_pick_staging.resource_values", absentIfMissing: true, { try folder.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate })) ?? .distantPast
      if modified < cutoff { _ = SurfacedMobileFailure.optional("mobile.source_pick_staging.remove_item", absentIfMissing: true, { try fileManager.removeItem(at: folder) })}
    }
  }
}
