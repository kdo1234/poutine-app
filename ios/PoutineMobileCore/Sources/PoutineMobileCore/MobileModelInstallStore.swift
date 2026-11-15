import Foundation
import PoutineSyncCore
import PoutineFileProtection
import PoutineCapture

public struct MobileModelInstallStore: Sendable {
  public let markerDirectory: URL
  public let cacheDirectory: URL

  public init(
    markerDirectory: URL = MobileModelInstallStore.defaultMarkerDirectory(),
    cacheDirectory: URL = MobileModelInstallStore.defaultCacheDirectory()
  ) {
    self.markerDirectory = markerDirectory
    self.cacheDirectory = cacheDirectory
  }

  public static func defaultMarkerDirectory() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    return base
      .appendingPathComponent("Poutine", isDirectory: true)
      .appendingPathComponent("Models", isDirectory: true)
      .appendingPathComponent("Installed", isDirectory: true)
  }

  public static func defaultCacheDirectory() -> URL {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
  }

  public static func storageKey(for modelId: String) -> String {
    modelId
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "/", with: "--")
  }

  public func markInstalled(modelId: String) throws {
    try FileManager.default.createDirectory(at: markerDirectory, withIntermediateDirectories: true)
    let payload = "\(modelId)\n\(UtcTimestamp.string(from: Date()))\n"
    try VaultFileAccess.replace(Data(payload.utf8), at: markerURL(modelId: modelId))
  }

  public func markNotInstalled(modelId: String) {
    _ = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.remove_item", absentIfMissing: true, { try FileManager.default.removeItem(at: markerURL(modelId: modelId)) })
  }

  /// A model is installed when this store has marked it, or when a Hub snapshot
  /// is complete. A `models--` directory alone is a partial download.
  public func isInstalled(modelId: String) -> Bool {
    FileManager.default.fileExists(atPath: markerURL(modelId: modelId).path) || hasCompleteSnapshot(modelId: modelId)
  }

  public func removeCachedModel(modelId: String) {
    markNotInstalled(modelId: modelId)
    for directory in huggingFaceCacheDirectories(modelId: modelId) {
      _ = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.remove_item_2", absentIfMissing: true, { try FileManager.default.removeItem(at: directory) })
    }
    _ = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.remove_item_3", absentIfMissing: true, { try FileManager.default.removeItem(at: snapshotMetadataDirectory(modelId: modelId)) })
  }

  /// Deletes the Hub repo directory and its snapshot metadata when no complete
  /// install remains. A marker or a complete snapshot is left on disk.
  public func removePartialHubTree(modelId: String) {
    guard !isInstalled(modelId: modelId) else { return }
    for directory in huggingFaceCacheDirectories(modelId: modelId) {
      _ = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.remove_item_4", absentIfMissing: true, { try FileManager.default.removeItem(at: directory) })
    }
    _ = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.remove_item_5", absentIfMissing: true, { try FileManager.default.removeItem(at: snapshotMetadataDirectory(modelId: modelId)) })
  }

  /// A snapshot is complete when metadata lists every required file and those
  /// files are on disk, or when `refs/main` names a commit whose snapshot holds
  /// the MLX files (`*.safetensors`, `*.json`, `*.jinja`) with at least one
  /// safetensors file and one json file. swift-huggingface 0.9 writes
  /// `.metadata/.../<commit>.json` only for a 40-hex revision, so a download of
  /// `main` finishes without that file. An incomplete blob is still a partial
  /// download. Metadata that names missing files stays incomplete.
  public func hasCompleteSnapshot(modelId: String) -> Bool {
    completeMetadataSnapshot(modelId: modelId) || completeMainRefSnapshot(modelId: modelId)
  }

  private func completeMetadataSnapshot(modelId: String) -> Bool {
    let metadataDir = snapshotMetadataDirectory(modelId: modelId)
    guard let files = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.contents_of_directory", absentIfMissing: true, { try FileManager.default.contentsOfDirectory(at: metadataDir, includingPropertiesForKeys: nil) }) else {
      return false
    }
    let snapshots = hubRepoDirectory(modelId: modelId).appendingPathComponent("snapshots", isDirectory: true)
    for file in files where file.pathExtension == "json" {
      guard let data = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.data", absentIfMissing: true, { try Data(contentsOf: file) }),
            let metadata = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.json_decoder", { try JSONDecoder().decode(HubSnapshotMetadata.self, from: data) }) else { continue }
      let required = metadata.entries.map(\.path).filter(isRequiredModelFile)
      guard required.contains(where: { $0.hasSuffix(".safetensors") }) else { continue }
      let snapshot = snapshots.appendingPathComponent(file.deletingPathExtension().lastPathComponent, isDirectory: true)
      if required.allSatisfy({ snapshotFileExists($0, snapshot: snapshot) }) { return true }
    }
    return false
  }

  /// `refs/main` is written as each file lands, so the commit directory counts
  /// only when the weight and a config json are present and no blob is still
  /// `.incomplete`. A metadata file for that commit keeps the stricter list.
  private func completeMainRefSnapshot(modelId: String) -> Bool {
    let repo = hubRepoDirectory(modelId: modelId)
    let refURL = repo.appendingPathComponent("refs", isDirectory: true).appendingPathComponent("main")
    guard let raw = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.string", absentIfMissing: true, { try String(contentsOf: refURL, encoding: .utf8) }) else { return false }
    let commit = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard isCommitHash(commit) else { return false }
    let metadata = snapshotMetadataDirectory(modelId: modelId).appendingPathComponent("\(commit).json")
    if FileManager.default.fileExists(atPath: metadata.path) { return false }
    if hasIncompleteBlob(in: repo) { return false }
    let snapshot = repo.appendingPathComponent("snapshots", isDirectory: true).appendingPathComponent(commit, isDirectory: true)
    guard let values = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.resource_values", absentIfMissing: true, { try snapshot.resourceValues(forKeys: [.isSymbolicLinkKey]) }), values.isSymbolicLink != true else { return false }
    guard let names = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.contents_of_directory_2", absentIfMissing: true, { try FileManager.default.contentsOfDirectory(at: snapshot, includingPropertiesForKeys: nil) }) else { return false }
    let required = names.map(\.lastPathComponent).filter(isRequiredModelFile)
    guard required.contains(where: { $0.hasSuffix(".safetensors") }), required.contains(where: { $0.hasSuffix(".json") }) else { return false }
    return required.allSatisfy { snapshotFileExists($0, snapshot: snapshot) }
  }

  private func hasIncompleteBlob(in repo: URL) -> Bool {
    let blobs = repo.appendingPathComponent("blobs", isDirectory: true)
    guard let files = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.contents_of_directory_3", absentIfMissing: true, { try FileManager.default.contentsOfDirectory(at: blobs, includingPropertiesForKeys: nil) }) else { return false }
    return files.contains { $0.lastPathComponent.hasSuffix(".incomplete") }
  }

  /// What a model takes on disk and the Hub commit it was downloaded at, for the Components
  /// table: the bytes of every regular file under its cache directories (snapshot entries are
  /// links into `blobs`, so nothing counts twice) and the first 7 characters of `refs/main`.
  /// Nil when nothing of the model is on disk.
  public func footprint(modelId: String) -> MobileModelFootprint? {
    var bytes: Int64 = 0
    var found = false
    for directory in huggingFaceCacheDirectories(modelId: modelId) {
      guard let files = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey]) else { continue }
      for case let file as URL in files {
        guard let values = SurfacedMobileFailure.optional("mobile.mobile_model_install_store.resource_values_2", absentIfMissing: true, { try file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]) }), values.isRegularFile == true else { continue }
        found = true
        bytes += Int64(values.fileSize ?? 0)
      }
    }
    guard found else { return nil }
    let ref = hubRepoDirectory(modelId: modelId).appendingPathComponent("refs", isDirectory: true).appendingPathComponent("main")
    let commit = (SurfacedMobileFailure.optional("mobile.mobile_model_install_store.string_2", absentIfMissing: true, { try String(contentsOf: ref, encoding: .utf8) }))?.trimmingCharacters(in: .whitespacesAndNewlines)
    return MobileModelFootprint(sizeOnDiskBytes: bytes, version: commit.flatMap { isCommitHash($0) ? String($0.prefix(7)) : nil })
  }

  public func markerURL(modelId: String) -> URL {
    markerDirectory.appendingPathComponent("\(Self.storageKey(for: modelId)).json")
  }

  public func huggingFaceCacheDirectories(modelId: String) -> [URL] {
    let key = Self.storageKey(for: modelId)
    return [
      hubRepoDirectory(modelId: modelId),
      cacheDirectory
        .appendingPathComponent("huggingface", isDirectory: true)
        .appendingPathComponent("models", isDirectory: true)
        .appendingPathComponent(key, isDirectory: true),
    ]
  }

  private func hubRepoDirectory(modelId: String) -> URL {
    cacheDirectory
      .appendingPathComponent("huggingface", isDirectory: true)
      .appendingPathComponent("hub", isDirectory: true)
      .appendingPathComponent("models--\(Self.storageKey(for: modelId))", isDirectory: true)
  }

  private func snapshotMetadataDirectory(modelId: String) -> URL {
    cacheDirectory
      .appendingPathComponent("huggingface", isDirectory: true)
      .appendingPathComponent("hub", isDirectory: true)
      .appendingPathComponent(".metadata", isDirectory: true)
      .appendingPathComponent("models--\(Self.storageKey(for: modelId))", isDirectory: true)
  }
}

private struct HubSnapshotMetadata: Decodable {
  struct Entry: Decodable {
    let path: String
  }

  let entries: [Entry]
}

public struct MobileModelFootprint: Equatable, Sendable {
  public let sizeOnDiskBytes: Int64
  public let version: String?
}

/// MLX downloads `*.safetensors`, `*.json`, and `*.jinja` (`modelDownloadPatterns`).
/// `fnmatch("*.json", "dir/file.json")` does not match across a slash.
private func isCommitHash(_ revision: String) -> Bool {
  revision.count == 40 && revision.allSatisfy(\.isHexDigit)
}

private func isRequiredModelFile(_ path: String) -> Bool {
  guard !path.contains("/"), !path.contains("\\"), path == (path as NSString).lastPathComponent else { return false }
  return path.hasSuffix(".safetensors") || path.hasSuffix(".json") || path.hasSuffix(".jinja")
}

private func snapshotFileExists(_ relative: String, snapshot: URL) -> Bool {
  guard isSafeSnapshotRelative(relative) else { return false }
  let url = relative.split(separator: "/").reduce(snapshot) { partial, part in
    partial.appendingPathComponent(String(part))
  }
  var isDirectory: ObjCBool = false
  guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) else { return false }
  return !isDirectory.boolValue
}

private func isSafeSnapshotRelative(_ relative: String) -> Bool {
  if relative.isEmpty || relative.hasPrefix("/") || relative.contains("\0") { return false }
  let parts = relative.split(separator: "/", omittingEmptySubsequences: false)
  return !parts.isEmpty && !parts.contains("..") && !parts.contains("") && !parts.contains(".")
}
