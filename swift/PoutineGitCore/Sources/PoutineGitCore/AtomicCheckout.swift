import Clibgit2
import Foundation
import PoutineSyncCore
#if os(Windows)
import WinSDK
#endif

/// A sync's checkout that replaces each file it writes whole (VAULT-ID-WINDOW).
///
/// libgit2 writes a checked-out file in place: it opens the file with O_TRUNC (or removes it
/// first when its mode changes) and then streams the blob into it. A reader polling a helper's
/// passive sync saw settings/settings.yaml absent or empty in 7 of 20 rounds (FLAKE-AE), and a
/// handshake that read the vault id in that moment could adopt the peer's vault.
///
/// libgit2 still decides everything. A dry run of the same checkout (same strategy, baseline,
/// pathspec and notify callback) lists the files it would write. Each one is published whole
/// (`VaultPathContainment.writeAtomically`: a temp file renamed over the old one), and its
/// index entry is updated the way libgit2's checkout updates it. The real checkout then runs
/// over the rest of the pathspec, where it only removes files and skips conflicts. A path that
/// is not a plain file in a plain folder (a folder or a link in its place, a file where a
/// parent folder goes) is left to that pass, which handles it as before.
///
/// A file under an `assets` folder (an attachment) is never published executable, whatever mode
/// the peer's tree holds (SEC-2, SEC-3: defence in depth for "Open externally", which refuses an
/// execute bit).
enum AtomicCheckout {
  /// Runs the checkout `body` (a `git_checkout_*` call on the options it is given) as above.
  /// Without a pathspec the checkout must be of HEAD over HEAD (no baseline), and the second
  /// pass is the whole checkout again: a published file now matches HEAD, which it leaves alone,
  /// and it removes the files the index tracks that HEAD does not have.
  static func run(repo: OpaquePointer, options: inout git_checkout_options, _ body: (inout git_checkout_options) throws -> Void) throws {
    guard let workdir = git_repository_workdir(repo) else { throw LibGit2RepositoryError.operationFailed("The vault has no working tree.") }
    let root = URL(fileURLWithPath: String(cString: workdir), isDirectory: true).resolvingSymlinksInPath()
    let scope = pathspec(of: options)
    if scope == nil, options.baseline != nil || options.baseline_index != nil {
      throw LibGit2RepositoryError.operationFailed("A checkout of the whole working tree runs over HEAD only.")
    }
    var published: [Update] = []
    for update in try planned(options, body) where placeable(update.path, root: root) {
      let url = root.appendingPathComponent(update.path)
      try VaultPathContainment.writeAtomically(try contents(of: update, repo: repo), to: url, mode: executable(update) ? 0o755 : 0o644)
      published.append(update)
    }
    if options.checkout_strategy & UInt32(GIT_CHECKOUT_DONT_UPDATE_INDEX.rawValue) == 0 { try index(published, root: root, repo: repo) }
    guard let scope else { return try body(&options) }
    let rest = scope.subtracting(published.map(\.path))
    if !rest.isEmpty { try UncommittedWorkingTree.withPathspec(rest, options: &options, body) }
  }

  /// Whether the file is published with the execute bit: its tree mode says so and it is not an
  /// asset of an object.
  private static func executable(_ update: Update) -> Bool {
    update.mode == GIT_FILEMODE_BLOB_EXECUTABLE.rawValue && !update.path.split(separator: "/").dropLast().contains("assets")
  }

  /// A file the checkout writes: its blob and mode in the checkout's target.
  struct Update {
    var path: String
    var id: git_oid
    var mode: UInt32
  }

  private final class Plan {
    var updates: [Update] = []
    let forward: git_checkout_notify_cb?
    let flags: UInt32
    let payload: UnsafeMutableRawPointer?

    init(_ options: git_checkout_options) {
      forward = options.notify_cb
      flags = options.notify_flags
      payload = options.notify_payload
    }
  }

  /// The files a dry run of `body` would write, in its order. The caller's notify callback
  /// hears what it asked for, as in the real checkout.
  private static func planned(_ options: git_checkout_options, _ body: (inout git_checkout_options) throws -> Void) throws -> [Update] {
    let plan = Plan(options)
    var dryRun = options
    dryRun.checkout_strategy |= UInt32(GIT_CHECKOUT_DRY_RUN.rawValue | GIT_CHECKOUT_DONT_WRITE_INDEX.rawValue)
    dryRun.notify_flags = options.notify_flags | UInt32(GIT_CHECKOUT_NOTIFY_UPDATED.rawValue)
    dryRun.notify_cb = { why, path, baseline, target, workdir, payload in
      guard let payload else { return 0 }
      let plan = Unmanaged<Plan>.fromOpaque(payload).takeUnretainedValue()
      // Windows imports these C enums as Int32; Apple imports them as UInt32.
      let mode = target?.pointee.mode
      #if os(Windows)
      let blob = mode.map { [GIT_FILEMODE_BLOB.rawValue, GIT_FILEMODE_BLOB_EXECUTABLE.rawValue].contains(Int32(truncatingIfNeeded: $0)) } ?? false
      #else
      let blob = mode.map { [GIT_FILEMODE_BLOB.rawValue, GIT_FILEMODE_BLOB_EXECUTABLE.rawValue].contains(UInt32($0)) } ?? false
      #endif
      if why.rawValue & GIT_CHECKOUT_NOTIFY_UPDATED.rawValue != 0, let path, let file = target?.pointee, blob {
        plan.updates.append(Update(path: String(cString: path), id: file.id, mode: UInt32(file.mode)))
      }
      #if os(Windows)
      guard UInt32(bitPattern: why.rawValue) & plan.flags != 0, let forward = plan.forward else { return 0 }
      #else
      guard why.rawValue & plan.flags != 0, let forward = plan.forward else { return 0 }
      #endif
      return forward(why, path, baseline, target, workdir, plan.payload)
    }
    try withExtendedLifetime(plan) {
      dryRun.notify_payload = Unmanaged.passUnretained(plan).toOpaque()
      try body(&dryRun)
    }
    return plan.updates
  }

  private static func pathspec(of options: git_checkout_options) -> Set<String>? {
    let positions = 0 ..< options.paths.count
    guard !positions.isEmpty, let strings = options.paths.strings else { return nil }
    return Set(positions.compactMap { strings[$0].map { String(cString: $0) } })
  }

  /// Whether `path` is a plain file, or absent, under plain folders (or absent ones) of `root`.
  private static func placeable(_ path: String, root: URL) -> Bool {
    var url = root
    let parts = path.split(separator: "/").map(String.init)
    for (position, part) in parts.enumerated() {
      url.appendPathComponent(part)
      // Not followed: a link reads as a link.
      guard let type = (SurfacedSyncFailure.optional("git.atomic_checkout.stat_100", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: url.path) }))?[.type] as? FileAttributeType else { return true }
      if type != (position == parts.count - 1 ? .typeRegular : .typeDirectory) { return false }
    }
    return true
  }

  /// The bytes the checkout writes for `update`: its blob through the working-tree filters.
  private static func contents(of update: Update, repo: OpaquePointer) throws -> Data {
    var id = update.id
    var blobPtr: OpaquePointer?
    guard git_blob_lookup(&blobPtr, repo, &id) == 0, let blob = blobPtr else {
      throw LibGit2RepositoryError.operationFailed("Unable to read a file the checkout writes.")
    }
    defer { git_blob_free(blob) }
    var options = git_blob_filter_options()
    guard git_blob_filter_options_init(&options, UInt32(GIT_BLOB_FILTER_OPTIONS_VERSION)) == 0 else {
      throw LibGit2RepositoryError.operationFailed("Unable to initialize checkout filter options.")
    }
    // As the checkout filters: binary content too (each filter checks for it itself).
    options.flags = 0
    var buffer = git_buf()
    defer { git_buf_dispose(&buffer) }
    guard git_blob_filter(&buffer, blob, update.path, &options) == 0 else {
      throw LibGit2RepositoryError.operationFailed("Unable to filter a file the checkout writes.")
    }
    guard let bytes = buffer.ptr, buffer.size > 0 else { return Data() }
    return Data(bytes: bytes, count: buffer.size)
  }

  /// Each published file's entry, as libgit2's checkout records it (`checkout_update_index`):
  /// the target's blob and mode with the stat of the file now on disk.
  private static func index(_ updates: [Update], root: URL, repo: OpaquePointer) throws {
    guard !updates.isEmpty else { return }
    var indexPtr: OpaquePointer?
    guard git_repository_index(&indexPtr, repo) == 0, let index = indexPtr else {
      throw LibGit2RepositoryError.operationFailed("Unable to open the git index after a checkout.")
    }
    defer { git_index_free(index) }
    for update in updates {
      try requireSafeIndexPath(update.path)
      var entry = git_index_entry()
      fillStat(&entry, of: root.appendingPathComponent(update.path).path)
      entry.mode = update.mode
      entry.id = update.id
      let added = update.path.withCString { path in
        entry.path = path
        return git_index_add(index, &entry)
      }
      guard added == 0 else { throw LibGit2RepositoryError.operationFailed("Unable to update the git index after a checkout.") }
    }
    guard git_index_write(index) == 0 else { throw LibGit2RepositoryError.operationFailed("Unable to write the git index after a checkout.") }
  }

  /// `git_index_entry__init_from_stat`. Elsewhere the entry keeps no stat, so the next status
  /// reads the file (as `UncommittedWorkingTree.forgetStatCache` leaves one).
  private static func fillStat(_ entry: inout git_index_entry, of path: String) {
    #if canImport(Darwin)
    var info = stat()
    // The file was just published by rename, a plain file: stat and lstat agree.
    guard stat(path, &info) == 0 else { return }
    entry.ctime = git_index_time(seconds: Int32(truncatingIfNeeded: info.st_ctimespec.tv_sec), nanoseconds: UInt32(truncatingIfNeeded: info.st_ctimespec.tv_nsec))
    entry.mtime = git_index_time(seconds: Int32(truncatingIfNeeded: info.st_mtimespec.tv_sec), nanoseconds: UInt32(truncatingIfNeeded: info.st_mtimespec.tv_nsec))
    entry.dev = UInt32(truncatingIfNeeded: info.st_rdev)
    entry.ino = UInt32(truncatingIfNeeded: info.st_ino)
    entry.uid = info.st_uid
    entry.gid = info.st_gid
    entry.file_size = UInt32(truncatingIfNeeded: info.st_size)
    #elseif os(Windows)
    var attributes = WIN32_FILE_ATTRIBUTE_DATA()
    let found = path.withCString(encodedAs: UTF16.self) { GetFileAttributesExW($0, GetFileExInfoStandard, &attributes) }
    guard found else { return }
    let written = windowsFileTime(attributes.ftLastWriteTime)
    let created = windowsFileTime(attributes.ftCreationTime)
    entry.ctime = git_index_time(seconds: created.seconds, nanoseconds: created.nanoseconds)
    entry.mtime = git_index_time(seconds: written.seconds, nanoseconds: written.nanoseconds)
    entry.file_size = attributes.nFileSizeHigh == 0 ? attributes.nFileSizeLow : UInt32.max
    #endif
  }
}

#if os(Windows)
private func windowsFileTime(_ time: FILETIME) -> (seconds: Int32, nanoseconds: UInt32) {
  let ticks = (UInt64(time.dwHighDateTime) << 32) | UInt64(time.dwLowDateTime)
  let epoch = UInt64(11_644_473_600) * 10_000_000
  let since = ticks > epoch ? ticks - epoch : 0
  return (Int32(truncatingIfNeeded: since / 10_000_000), UInt32((since % 10_000_000) * 100))
}
#endif
