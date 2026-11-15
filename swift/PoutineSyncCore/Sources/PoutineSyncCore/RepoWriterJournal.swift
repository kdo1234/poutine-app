import Foundation
import PoutineFileProtection

/// The iOS app's own container (its sandbox home): only this app writes a folder inside it.
/// A vault outside it (iCloud Drive, a File Provider, another app's folder picked in Files)
/// is a folder other apps and devices change too.
public enum AppContainer {
  /// Whether `url` is `appHome` or inside it. `/private/var/…` and `/var/…` are one folder
  /// (bookmarks resolve to the first, the container's home reads as the second).
  public static func contains(_ url: URL, appHome: URL) -> Bool {
    func parts(_ url: URL) -> [String] {
      let path = url.standardizedFileURL.path
      return URL(fileURLWithPath: path.hasPrefix("/private/") ? String(path.dropFirst("/private".count)) : path).pathComponents
    }
    let home = parts(appHome)
    let target = parts(url)
    return target.count >= home.count && Array(target.prefix(home.count)) == home
  }
}

/// Which of this app's own repo writers died holding a vault's write lock (iOS, SYNC-4), so
/// the lock sweep can tell a git lock this app's killed write left from one another device's
/// git holds in a shared folder (`GitIndexLockRecovery`). No process walk can see another
/// device: in iCloud Drive a Mac's git lock syncs in like any file, and deleting it would sync
/// the deletion back under that git.
///
/// Every hold of `InProcessRepoWriteLock` writes a marker (`<directory>/<key hash>.writer`, its
/// start time inside) when it begins, touches it every `heartbeatSeconds` while it lasts and
/// removes it when it ends. A marker found when a hold begins was left by a launch that died
/// holding the lock (one process holds it at a time): it is kept as a `.dead` record of that
/// writer's time span until a sweep has run (`deadWriters`, `forgetDeadWriters`).
public struct RepoWriterJournal: Sendable {
  /// The app's journal: in Application Support on iOS, none elsewhere (the Mac sweep walks the
  /// processes). The lock (`InProcessRepoWriteLock`) and the sweep's `SandboxWriters` take it
  /// by default; tests inject a temporary folder.
  public static let app: RepoWriterJournal? = {
    #if os(iOS)
    RepoWriterJournal(directory: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Poutine/repo-writers", isDirectory: true))
    #else
    nil
    #endif
  }()

  public static let heartbeatSeconds: TimeInterval = 2

  /// Where the markers live.
  public let directory: URL

  public init(directory: URL) {
    self.directory = directory
  }

  private static func name(_ key: String) -> String {
    // FNV-1a: a stable file name per repo key, not a secret.
    var hash: UInt64 = 0xcbf2_9ce4_8422_2325
    for byte in key.utf8 { hash = (hash ^ UInt64(byte)) &* 0x100_0000_01b3 }
    return String(hash, radix: 16)
  }

  /// A hold of the repo with `key` begins: an earlier writer's marker becomes its dead record.
  /// Answers this hold's marker.
  func begin(key: String, now: Date = Date()) -> URL {
    let marker = directory.appendingPathComponent("\(Self.name(key)).writer")
    SurfacedSyncFailure.optional("sync.repo_writer_journal.begin_3096", { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) })
    if FileManager.default.fileExists(atPath: marker.path) {
      let dead = directory.appendingPathComponent("\(Self.name(key)).\(UUID().uuidString).dead")
      SurfacedSyncFailure.optional("sync.repo_writer_journal.begin_3351", { try FileManager.default.moveItem(at: marker, to: dead) })
    }
    SurfacedSyncFailure.optional("sync.repo_writer_journal.begin_3417", { try VaultFileAccess.replace(Data(String(now.timeIntervalSince1970).utf8), at: marker) })
    return marker
  }

  static func heartbeat(_ marker: URL) {
    SurfacedSyncFailure.optional("sync.repo_writer_journal.heartbeat_3572", { try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: marker.path) })
  }

  static func end(_ marker: URL) {
    try? FileManager.default.removeItem(at: marker) // best-effort: a dead writer record that is already gone needs no removal
  }

  /// The time spans of this app's writers of the repo at `repoPath` that died holding its lock
  /// and that no sweep has looked at since: from the hold's start to its last heartbeat.
  public func deadWriters(repoPath: URL) -> [DateInterval] {
    deadRecords(repoPath).compactMap { record in
      guard let text = SurfacedSyncFailure.optional("sync.repo_writer_journal.dead_writers_4083", absentIfMissing: true, { try String(contentsOf: record, encoding: .utf8) }), let started = TimeInterval(text),
            let lastSeen = (SurfacedSyncFailure.optional("sync.repo_writer_journal.dead_writers_4195", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: record.path) }))?[.modificationDate] as? Date else { return nil }
      let start = Date(timeIntervalSince1970: started)
      return DateInterval(start: min(start, lastSeen), end: max(start, lastSeen))
    }
  }

  /// A sweep has run with `deadWriters`: their locks are gone or were never theirs.
  public func forgetDeadWriters(repoPath: URL) {
    for record in deadRecords(repoPath) { try? FileManager.default.removeItem(at: record) } // best-effort: a dead writer record that is already gone needs no removal
  }

  private func deadRecords(_ repoPath: URL) -> [URL] {
    let prefix = "\(Self.name(InProcessRepoWriteLock(repoPath: repoPath).key))."
    let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [] // best-effort: a folder that cannot be listed has nothing to sweep
    return names.filter { $0.hasPrefix(prefix) && $0.hasSuffix(".dead") }.map { directory.appendingPathComponent($0) }
  }
}
