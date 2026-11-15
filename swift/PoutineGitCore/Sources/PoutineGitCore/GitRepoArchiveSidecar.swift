import Foundation
import PoutineSyncCore
import PoutineFileProtection

/// What a vault `.git` backup archive is (SY13), the Swift twin of
/// electron/gitRepoArchiveIntegrity.ts: every archive has a sidecar `<archive>.json` with the app
/// version and vault format that wrote it, its HEAD commit and a digest of its refs.
///
/// - A backup of another vault format, or one without a sidecar, is refused before anything is
///   unpacked; nothing is converted (STORE-6).
/// - The refs digest says whether the latest archive already holds the vault's history, so a
///   restore's safety backup is skipped without reading the archive.
public struct GitRepoArchiveSidecar: Codable, Equatable, Sendable {
  public var appVersion: String
  public var vaultFormat: String
  public var headCommit: String
  public var refsDigest: String

  public init(appVersion: String, vaultFormat: String = VaultFormatContract.format, headCommit: String, refsDigest: String) {
    self.appVersion = appVersion
    self.vaultFormat = vaultFormat
    self.headCommit = headCommit
    self.refsDigest = refsDigest
  }

  public static func url(forArchive archive: URL) -> URL {
    archive.deletingLastPathComponent().appendingPathComponent("\(archive.lastPathComponent).json")
  }

  /// The archive's sidecar, or nil when it is missing or not one this build reads.
  public static func read(archive: URL) -> GitRepoArchiveSidecar? {
    guard let data = SurfacedSyncFailure.optional("git.git_repo_archive_sidecar.read_32", absentIfMissing: true, { try Data(contentsOf: url(forArchive: archive)) })else { return nil }
    return SurfacedSyncFailure.optional("git.git_repo_archive_sidecar.decode_33", { try JSONDecoder().decode(GitRepoArchiveSidecar.self, from: data) })
  }

  public func write(archive: URL) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    var data = try encoder.encode(self)
    data.append(0x0A)
    try VaultFileAccess.replace(data, at: Self.url(forArchive: archive))
  }

  /// SHA-256 of `HEAD <oid>\n` plus every ref as `<oid> <name>` sorted by name, each line ending
  /// in `\n`: the same bytes the Mac hashes from `git for-each-ref`.
  public static func refsDigest(headCommit: String, refs: [String: String]) -> String {
    let lines = refs.keys.sorted { $0.utf8.lexicographicallyPrecedes($1.utf8) }.map { "\(refs[$0] ?? "") \($0)" }
    let text = "HEAD \(headCommit)\n\(lines.joined(separator: "\n"))\n"
    return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  /// Nil when this build can restore the archive; otherwise why not, in one sentence.
  public static func formatRefusal(_ sidecar: GitRepoArchiveSidecar?) -> String? {
    guard let sidecar else {
      return "This backup has no format marker: it was made by an older Poutine, and this version can’t restore it."
    }
    if sidecar.vaultFormat == VaultFormatContract.format { return nil }
    let version = sidecar.appVersion.isEmpty ? "of another version" : sidecar.appVersion
    return "This backup was made by Poutine \(version) (vault format \(sidecar.vaultFormat)); update or downgrade Poutine to restore it."
  }
}
