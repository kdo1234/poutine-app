import Foundation
import PoutineFileProtection
import Synchronization

public enum VaultPathContainmentError: Error, Equatable, LocalizedError {
  case unsafePath(String)
  case invalidIdentifier(String)

  public var errorDescription: String? {
    switch self {
    case .unsafePath(let path):
      "The path is not a safe vault-relative path: \(path)"
    case .invalidIdentifier(let id):
      "The identifier is not valid: \(id)"
    }
  }
}

/// Result of one POSIX call. `errno` is the value captured at the call.
public struct VaultPathCall: Equatable, Sendable {
  public var value: Int
  public var errno: Int32

  public init(value: Int, errno: Int32) {
    self.value = value
    self.errno = errno
  }
}

/// `lstat` outcome. The symlink bit is decided by the platform adapter.
public struct VaultPathStatus: Equatable, Sendable {
  public var found: Bool
  public var errno: Int32
  public var isSymlink: Bool

  public init(found: Bool, errno: Int32, isSymlink: Bool) {
    self.found = found
    self.errno = errno
    self.isSymlink = isSymlink
  }
}

/// POSIX file calls behind `VaultPathContainment`. The Apple implementation
/// lives in `PoutineVaultPathPosix`; the edge installs it.
public protocol VaultPathFiles {
  func resolvedExistingPath(_ path: String) -> String?
  func status(_ path: String) -> VaultPathStatus
  func linkText(_ path: String) -> String?
  func exclusiveOpen(_ path: String, mode: UInt16) -> VaultPathCall
  func readOnlyOpen(_ path: String) -> VaultPathCall
  func writeBytes(fd: Int32, base: UnsafeRawPointer, count: Int) -> VaultPathCall
  func syncFile(_ fd: Int32) -> VaultPathCall
  func closeFile(_ fd: Int32) -> VaultPathCall
  func hardLink(_ source: String, _ destination: String) -> VaultPathCall
  func removeItem(_ path: String) -> VaultPathCall
  func replaceItem(_ source: String, _ destination: String) -> VaultPathCall
  func processId() -> Int32
}

/// The installed file backend. `require()` installs the linked adapter when
/// the edge has not called `install` yet.
public final class VaultPathFilesInstall: Sendable {
  public static let shared = VaultPathFilesInstall()
  private let lock = Mutex(())
  // isolation: the installed backend is not Sendable; every read and write of it holds `lock`.
  nonisolated(unsafe) private var backend: (any VaultPathFiles)?

  public func install(_ backend: any VaultPathFiles) {
    lock.withLock { _ in self.backend = backend }
  }

  func require() throws -> any VaultPathFiles {
    if let ready = current() { return ready }
    poutine_install_vault_path_files()
    if let ready = current() { return ready }
    throw POSIXError(.ENODEV)
  }

  private func current() -> (any VaultPathFiles)? {
    lock.withLock { _ in backend }
  }
}

@_silgen_name("poutine_install_vault_path_files")
func poutine_install_vault_path_files()

/// The one native owner of "is this untrusted path inside the vault?". The WebView (and a
/// LAN peer) is untrusted: every vault-relative path or id it supplies is validated here
/// before it is joined onto a vault root — never by `appendingPathComponent` alone.
public enum VaultPathContainment {
  /// How a write treats a symlink. `refuse` is the default (a link is never written through).
  /// `inVault` follows one only when the resolved path stays inside `root`.
  public enum SymlinkFollow: Equatable, Sendable {
    case refuse
    case inVault
  }

  /// The joined URL for an untrusted relative path. Rejects `..`, an absolute path, `~`, NUL,
  /// and a `.git` segment. Does not resolve symlinks; a write decides that separately.
  public static func lexicalURL(_ relativePath: String, in root: URL, allowRoot: Bool = false) throws -> URL {
    let segments = relativePath.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
    guard !relativePath.hasPrefix("/"), !relativePath.hasPrefix("~"), !relativePath.contains("\u{0}"),
          allowRoot || !segments.isEmpty,
          !segments.contains(where: { $0 == ".." || $0.lowercased() == ".git" })
    else { throw VaultPathContainmentError.unsafePath(relativePath) }
    return segments.reduce(root) { $0.appendingPathComponent($1) }
  }

  /// Resolves a vault-relative path from an untrusted caller to a URL inside `root`.
  /// Rejects an empty path (unless `allowRoot`), an absolute or `~` path, a NUL, any `..`
  /// segment, any `.git` segment (the repository is native-owned), and a result that — after
  /// standardizing and resolving symlinks in its existing ancestors — is not inside `root`.
  public static func resolve(_ relativePath: String, in root: URL, allowRoot: Bool = false) throws -> URL {
    let url = try lexicalURL(relativePath, in: root, allowRoot: allowRoot)
    try assertInside(url, root: root)
    return url
  }

  /// Throws unless `url` (symlinks resolved) is `root` or inside it. A dangling symlink on
  /// the way can't be resolved and is refused.
  public static func assertInside(_ url: URL, root: URL) throws {
    guard let rootPath = resolvedPath(root).map(comparablePath), let candidatePath = resolvedPath(url).map(comparablePath),
          candidatePath == rootPath || candidatePath.hasPrefix(rootPath == "/" ? "/" : rootPath + "/")
    else { throw VaultPathContainmentError.unsafePath(url.path) }
  }

  /// A resolved path with `/` between its parts. Windows answers with `\` and Foundation joins with `/`.
  private static func comparablePath(_ path: String) -> String {
    #if os(Windows)
    return path.replacingOccurrences(of: "\\", with: "/")
    #else
    return path
    #endif
  }

  /// True for an object/paper id that is safe as a single path component: ASCII letters,
  /// digits, `_` and `-` only (`task_k4r8zp2w`, `paper_260510_1200`, a UUID).
  public static func isSafeIdentifier(_ id: String) -> Bool {
    !id.isEmpty && id.count <= 128 && id.unicodeScalars.allSatisfy { scalar in
      (scalar.value >= 0x30 && scalar.value <= 0x39) // 0-9
        || (scalar.value >= 0x41 && scalar.value <= 0x5A) // A-Z
        || (scalar.value >= 0x61 && scalar.value <= 0x7A) // a-z
        || scalar == "_" || scalar == "-"
    }
  }

  /// Throws unless `id` passes `isSafeIdentifier`.
  public static func requireSafeIdentifier(_ id: String) throws {
    guard isSafeIdentifier(id) else { throw VaultPathContainmentError.invalidIdentifier(id) }
  }

  /// The standardized path with every symlink resolved in its deepest existing
  /// ancestor. A path that does not exist yet has its missing tail re-appended.
  /// Nil when an existing entry can't be resolved (a dangling symlink) or no
  /// file backend is installed.
  static func resolvedPath(_ url: URL) -> String? {
    guard let files = SurfacedSyncFailure.optional("sync.vault_path_containment.resolved_path_6288", { try VaultPathFilesInstall.shared.require() }) else { return nil }
    var existing = url.standardizedFileURL.path
    var missing: [String] = []
    // Attributes, not fileExists: a dangling symlink exists and must not be treated as missing.
    // Only a missing path is walked; an unreadable existing entry fails closed (READ-2).
    while existing != "/" {
      do {
        _ = try FileManager.default.attributesOfItem(atPath: existing)
        break
      } catch {
        guard VaultMissingFile.matches(error) else {
          SurfacedSyncFailure.log("sync.vault_path_unreadable", error)
          return nil
        }
      }
      missing.insert((existing as NSString).lastPathComponent, at: 0)
      existing = (existing as NSString).deletingLastPathComponent
    }
    guard let real = files.resolvedExistingPath(existing) else { return nil }
    var resolved = real
    for component in missing { resolved = (resolved as NSString).appendingPathComponent(component) }
    return resolved
  }

  /// Publish `data` at `url`. A crash leaves the previous file or the whole new file.
  /// Mode `0o600` unless the caller passes another. A symlink is refused unless `follow` is `inVault`.
  /// This is the Swift filesystem owner. Plan item 54 (R29b-Swift) moves vault
  /// file access onto `NSFileCoordinator`; byte completeness stays here.
  public static func writeAtomically(
    _ data: Data,
    to url: URL,
    mode: UInt16 = 0o600,
    follow: SymlinkFollow = .refuse,
    root: URL? = nil,
    exclusive: Bool = false,
    stagingDirectory: URL? = nil,
    beforeRename: () throws -> Void = {}
  ) throws {
    let files = try VaultPathFilesInstall.shared.require()
    try writeAtomically(to: url, mode: mode, follow: follow, root: root, exclusive: exclusive, stagingDirectory: stagingDirectory, beforeRename: beforeRename) { fd in
      try writeAll(data, fd: fd, files: files)
    }
  }

  /// Same publish, with the caller writing the temp descriptor. The descriptor does not follow a link.
  /// On Darwin the publish runs inside `VaultFileAccess.coordinateWriting` (a nested call skips
  /// coordination; `NSFileCoordinator` deadlocks if the same thread coordinates twice).
  public static func writeAtomically(
    to url: URL,
    mode: UInt16 = 0o600,
    follow: SymlinkFollow = .refuse,
    root: URL? = nil,
    exclusive: Bool = false,
    stagingDirectory: URL? = nil,
    beforeRename: () throws -> Void = {},
    body: (Int32) throws -> Void
  ) throws {
    try VaultFileAccess.coordinateWriting(at: url) { coordinated in
      try publishAtomically(
        to: coordinated,
        mode: mode,
        follow: follow,
        root: root,
        exclusive: exclusive,
        stagingDirectory: stagingDirectory,
        beforeRename: beforeRename,
        body: body
      )
    }
  }

  private static func publishAtomically(
    to url: URL,
    mode: UInt16 = 0o600,
    follow: SymlinkFollow = .refuse,
    root: URL? = nil,
    exclusive: Bool = false,
    stagingDirectory: URL? = nil,
    beforeRename: () throws -> Void = {},
    body: (Int32) throws -> Void
  ) throws {
    let files = try VaultPathFilesInstall.shared.require()
    let destination = try writeDestination(url, follow: follow, root: root)
    try assertNoSymlink(destination.path, files: files)
    if exclusive, fileExistsNoFollow(destination.path, files: files) { throw POSIXError(.EEXIST) }
    let parent = (destination.path as NSString).deletingLastPathComponent
    try FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true)
    let staging = stagingDirectory?.path ?? parent
    if staging != parent {
      try assertNoSymlink(staging, files: files)
      try FileManager.default.createDirectory(atPath: staging, withIntermediateDirectories: true)
    }
    // Fixed-length and free of the destination's name (WN1, the twin of electron/atomicWrite.ts
    // atomicTempName), so any name the file system accepts can be rewritten.
    let temp = (staging as NSString).appendingPathComponent(String(format: ".ptmp-%d-%012llx", files.processId(), UInt64.random(in: 0..<(1 << 48))))
    let opened = files.exclusiveOpen(temp, mode: mode)
    guard opened.value >= 0 else { throw posixError(opened.errno) }
    let fd = Int32(opened.value)
    var openFd: Int32? = fd
    do {
      try body(fd)
      let synced = files.syncFile(fd)
      if synced.value != 0 { throw posixError(synced.errno) }
      openFd = nil
      let closed = files.closeFile(fd)
      if closed.value != 0 { throw posixError(closed.errno) }
      try beforeRename()
      if isSymlink(destination.path, files: files) { throw VaultPathContainmentError.unsafePath(destination.path) }
      if exclusive {
        let linked = files.hardLink(temp, destination.path)
        if linked.value != 0 {
          // exFAT, FAT and SMB have no hard links (WN4, the twin of electron/atomicWrite.ts
          // publishByExclusiveClaim): claim the name with O_EXCL, then rename over the empty claim.
          guard [ENOTSUP, EOPNOTSUPP, EPERM].contains(linked.errno) else { throw posixError(linked.errno) }
          let claimed = files.exclusiveOpen(destination.path, mode: mode)
          guard claimed.value >= 0 else { throw posixError(claimed.errno) }
          _ = files.closeFile(Int32(claimed.value))
          let moved = files.replaceItem(temp, destination.path)
          if moved.value != 0 {
            _ = files.removeItem(destination.path)
            throw posixError(moved.errno)
          }
        }
        _ = files.removeItem(temp)
      } else {
        let moved = files.replaceItem(temp, destination.path)
        if moved.value != 0 { throw posixError(moved.errno) }
      }
      fsyncParentBestEffort(parent, files: files)
    } catch {
      if let openFd { _ = files.closeFile(openFd) }
      _ = files.removeItem(temp)
      throw error
    }
  }

  /// Create `path` exclusively and do not follow a link. `false` when the name exists. A symlink ancestor is refused.
  public static func createExclusive(path: String, data: Data = Data(), mode: UInt16 = 0o600) throws -> Bool {
    let files = try VaultPathFilesInstall.shared.require()
    try assertNoSymlink(path, files: files)
    let opened = files.exclusiveOpen(path, mode: mode)
    if opened.value < 0 {
      if opened.errno == POSIXErrorCode.EEXIST.rawValue { return false }
      throw posixError(opened.errno)
    }
    let fd = Int32(opened.value)
    var openFd: Int32? = fd
    do {
      try writeAll(data, fd: fd, files: files)
      let synced = files.syncFile(fd)
      if synced.value != 0 { throw posixError(synced.errno) }
      openFd = nil
      let closed = files.closeFile(fd)
      if closed.value != 0 { throw posixError(closed.errno) }
      return true
    } catch {
      if let openFd { _ = files.closeFile(openFd) }
      _ = files.removeItem(path)
      throw error
    }
  }

  /// Move a directory entry after refusing a symlink ancestor. The final entry is moved, not followed.
  public static func renameReplacing(from source: String, to destination: String) -> Bool {
    guard let files = SurfacedSyncFailure.optional("sync.vault_path_containment.rename_replacing_13114", { try VaultPathFilesInstall.shared.require() }) else { return false }
    do {
      try assertNoSymlink((source as NSString).deletingLastPathComponent, files: files)
      try assertNoSymlink((destination as NSString).deletingLastPathComponent, files: files)
    } catch {
      return false
    }
    return files.replaceItem(source, destination).value == 0
  }

  private static let macOSRootLinks = ["/var": "/private/var", "/tmp": "/private/tmp", "/etc": "/private/etc"]

  private static func withoutMacOSRootSymlink(_ path: String, files: any VaultPathFiles) -> String {
    for (link, target) in macOSRootLinks where path == link || path.hasPrefix(link + "/") {
      let info = files.status(link)
      guard info.found, info.isSymlink else { continue }
      guard let resolved = files.linkText(link) else { continue }
      // The text is relative to the link's parent. `/var` -> `private/var`, not `/var/private/var`.
      let parent = (link as NSString).deletingLastPathComponent
      let absolute = resolved.hasPrefix("/") ? resolved : (parent as NSString).appendingPathComponent(resolved)
      guard absolute == target else { continue }
      return target + path.dropFirst(link.count)
    }
    return path
  }

  private static func assertNoSymlink(_ path: String, files: any VaultPathFiles) throws {
    #if os(Windows)
    try assertNoWindowsReparse(path, files: files)
    return
    #endif
    let normalized = withoutMacOSRootSymlink(path, files: files)
    var current = normalized.hasPrefix("/") ? "/" : ""
    for part in normalized.split(separator: "/").map(String.init) where !part.isEmpty {
      current = current == "/" ? "/\(part)" : (current as NSString).appendingPathComponent(part)
      let info = files.status(current)
      if !info.found {
        if info.errno == POSIXErrorCode.ENOENT.rawValue { return }
        throw posixError(info.errno)
      }
      if info.isSymlink {
        throw VaultPathContainmentError.unsafePath(path)
      }
    }
  }

  #if os(Windows)
  /// Drive-letter and UNC paths use `\`. Each existing ancestor is refused when it is a symlink or a junction.
  private static func assertNoWindowsReparse(_ path: String, files: any VaultPathFiles) throws {
    let unc = path.hasPrefix("\\\\") || path.hasPrefix("//")
    let parts = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).map(String.init).filter { !$0.isEmpty }
    var current = unc ? "\\\\" : ""
    for part in parts {
      if current == "\\\\" {
        current = "\\\\\(part)"
      } else if current.isEmpty {
        current = part.hasSuffix(":") ? part + "\\" : part
      } else if current.hasSuffix("\\") || current.hasSuffix("/") {
        current += part
      } else {
        current = (current as NSString).appendingPathComponent(part)
      }
      let info = files.status(current)
      if !info.found {
        if info.errno == POSIXErrorCode.ENOENT.rawValue { return }
        throw posixError(info.errno)
      }
      if info.isSymlink { throw VaultPathContainmentError.unsafePath(path) }
    }
  }
  #endif

  /// Whether Windows holds a symlink or a junction at `url` itself, asked of the Win32 file calls:
  /// Foundation calls a junction an ordinary folder there, so every walk that refuses links must ask this
  /// too. With no file backend it answers true, which refuses. Always false elsewhere.
  public static func isWindowsLink(_ url: URL) -> Bool {
    #if os(Windows)
    guard let files = SurfacedSyncFailure.optional("sync.vault_path_containment.windows_link", { try VaultPathFilesInstall.shared.require() }) else { return true }
    return isSymlink(url.path, files: files)
    #else
    return false
    #endif
  }

  private static func isSymlink(_ path: String, files: any VaultPathFiles) -> Bool {
    let info = files.status(path)
    return info.found && info.isSymlink
  }

  private static func fileExistsNoFollow(_ path: String, files: any VaultPathFiles) -> Bool {
    files.status(path).found
  }

  private static func writeDestination(_ url: URL, follow: SymlinkFollow, root: URL?) throws -> URL {
    if follow == .refuse { return url }
    guard let root else { throw VaultPathContainmentError.unsafePath(url.path) }
    guard let real = resolvedPath(url) else { throw VaultPathContainmentError.unsafePath(url.path) }
    try assertInside(URL(fileURLWithPath: real), root: root)
    return URL(fileURLWithPath: real)
  }

  private static func fsyncParentBestEffort(_ directory: String, files: any VaultPathFiles) {
    let opened = files.readOnlyOpen(directory)
    guard opened.value >= 0 else { return }
    let fd = Int32(opened.value)
    _ = files.syncFile(fd)
    _ = files.closeFile(fd)
  }

  private static func writeAll(_ data: Data, fd: Int32, files: any VaultPathFiles) throws {
    guard !data.isEmpty else { return }
    try data.withUnsafeBytes { raw in
      guard let base = raw.baseAddress else { return }
      var written = 0
      while written < raw.count {
        let call = files.writeBytes(fd: fd, base: base.advanced(by: written), count: raw.count - written)
        if call.value < 0 { throw posixError(call.errno) }
        // A zero return is a full disk (or a writer that would otherwise spin). Do not publish a short file.
        if call.value == 0 { throw POSIXError(.ENOSPC) }
        written += call.value
      }
    }
  }

  /// Path of `url` relative to `root`, treating `/var` and `/private/var` as the same
  /// directory. Does not resolve `url` on disk (a missing file still has a relative path).
  public static func relativePath(of url: URL, in root: URL) -> String? {
    func normalized(_ path: String) -> String {
      var text = path
      if text.count > 1, text.hasSuffix("/") { text.removeLast() }
      if text == "/private/var" || text.hasPrefix("/private/var/") {
        return String(text.dropFirst("/private".count))
      }
      return text
    }
    let rootPath = normalized(root.path)
    let filePath = normalized(url.path)
    guard rootPath != "/", filePath.hasPrefix(rootPath + "/") else { return nil }
    return String(filePath.dropFirst(rootPath.count + 1))
  }

  private static func posixError(_ code: Int32) -> POSIXError {
    POSIXError(POSIXErrorCode(rawValue: code) ?? .EIO)
  }
}
