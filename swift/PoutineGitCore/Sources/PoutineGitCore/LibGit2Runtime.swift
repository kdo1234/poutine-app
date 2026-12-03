import CPoutineGitShim
import Clibgit2
import Foundation
import PoutineFileProtection
import Synchronization
#if os(Windows)
import WinSDK
#endif

/// Process-wide libgit2 setup, done once by every entry point into libgit2.
///
/// libgit2's smart-HTTP socket stream writes with plain `send()`: when the relay
/// (or the network) drops the connection mid-push, the next write raises SIGPIPE,
/// whose default action kills the whole process — the Mac LAN/relay helper, or the
/// iOS app itself — instead of failing the round with "Broken pipe". Ignoring
/// SIGPIPE turns that into the EPIPE error libgit2 already reports and the relay
/// round already retries. (Found by RemoteRelayChaosTests.)
///
/// SEC-6: libgit2 reads the system, XDG and global git config (and the system
/// attributes) unless told otherwise; those are the user's and the machine's, not
/// the vault's. Every config search path is cleared once libgit2 is initialized,
/// so only a repository's own config applies — as the hardened git CLI runs with
/// GIT_CONFIG_NOSYSTEM and no global config (electron/gitCommand.ts).
///
/// Ownership: libgit2 refuses a repository whose folder another account owns (GIT_EOWNER, git's
/// "dubious ownership"), and only a `safe.directory` in the user's or the machine's config allows
/// one. A vault the user chose in such a folder (one another account created, a drive whose root
/// another uid owns) must still open. Every repository Poutine opens is a path its caller names
/// (`openRepository`, never a search up the parents), so the allowance is that exact path: it is
/// listed as `safe.directory` in a config file only this process writes, in its own folder,
/// the one config search path set (the ProgramData level, which libgit2 also requires this
/// process to own). That file holds nothing else. Ownership validation stays on for every other
/// path; it is never turned off (GIT_OPT_SET_OWNER_VALIDATION). The folder goes when the process
/// ends: at exit, and, for a process killed before it could, at the next process's set-up.
enum LibGit2Runtime {
  private static let allowancePrefix = "poutine-libgit2-"
  /// Not the temporary directory itself. Setup lists this directory to drop folders of
  /// processes that were killed, and that listing is on the first libgit2 call — the LAN
  /// helper's, before it can answer. The temporary directory can hold hundreds of
  /// thousands of names; listing it held the conflict inbox for the whole wait.
  static let allowanceDirectory = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-libgit2-allowances", isDirectory: true)
  static let allowanceFolder = allowanceDirectory
    .appendingPathComponent("\(allowancePrefix)\(allowanceProcessId)-\(UUID().uuidString)", isDirectory: true)
  private static var allowanceProcessId: Int32 {
    #if os(Windows)
    ProcessInfo.processInfo.processIdentifier
    #else
    getpid()
    #endif
  }
  /// The paths the allowance file lists; held while the file is rewritten.
  private static let allowedPaths = Mutex<Set<String>>([])

  /// How long a connect, and a single read from a server, may take before libgit2 fails the call.
  static let serverConnectTimeoutMs = 30_000
  static let serverReadTimeoutMs = 60_000

  /// Replaces the server timeouts; the tests use it to end a stalled relay in a second.
  static func setServerTimeouts(connectMs: Int, readMs: Int) {
    initialize()
    precondition(poutine_git_set_server_timeouts(Int32(connectMs), Int32(readMs)) == 0, "libgit2 server timeouts could not be set")
  }

  private static let setUp: Void = {
    poutine_ignore_sigpipe()
    _ = git_libgit2_init()
    // Every http and https stream libgit2 opens ends its reads at the end of each answer, so a
    // relay that answers twice cannot crash its HTTP client (PoutineHttpFraming.h).
    let guarded = poutine_git_guard_http_answers()
    precondition(guarded == 0, "libgit2 HTTP answer guard could not be registered (\(guarded))")
    // A stalled server must end a round: libgit2 waits forever for a read unless told otherwise.
    let timeouts = poutine_git_set_server_timeouts(Int32(serverConnectTimeoutMs), Int32(serverReadTimeoutMs))
    precondition(timeouts == 0, "libgit2 server timeouts could not be set (\(timeouts))")
    let cleared = poutine_git_clear_config_search_paths()
    precondition(cleared == 0, "libgit2 config search paths could not be cleared (\(cleared))")
    let allowance = poutine_git_set_config_search_path(GIT_CONFIG_LEVEL_PROGRAMDATA.rawValue, allowanceFolder.path)
    precondition(allowance == 0, "libgit2 ownership allowance path could not be set (\(allowance))")
    try? FileManager.default.createDirectory(at: allowanceDirectory, withIntermediateDirectories: true) // best-effort: the next allowOwnership creates the allowance folder
    removeAllowanceFolders(ofEndedProcessesIn: allowanceDirectory)
    atexit { LibGit2Runtime.removeAllowanceFolder() }
  }()

  static func initialize() {
    _ = setUp
    _ = git_libgit2_init()
  }

  /// Opens the repository at exactly `path` (no search up the parents), allowing that path even
  /// when another account owns its folder. `flags` add to GIT_REPOSITORY_OPEN_NO_SEARCH.
  static func openRepository(_ out: inout OpaquePointer?, at path: URL, flags: UInt32 = 0) throws -> Int32 {
    initialize()
    try allowOwnership(of: path)
    return git_repository_open_ext(&out, path.path, UInt32(GIT_REPOSITORY_OPEN_NO_SEARCH.rawValue) | flags, nil)
  }

  /// Lists `path` (as given and with its symlinks resolved, as libgit2 compares it; and the work
  /// tree when `path` is its `.git`) in the allowance file, rewritten atomically when it grows.
  static func allowOwnership(of path: URL) throws {
    // realpath, as libgit2 resolves it (URL.resolvingSymlinksInPath drops /private on macOS).
    #if os(Windows)
    let resolvedPaths = [path.resolvingSymlinksInPath()]
    #else
    let resolved = realpath(path.path, nil).map { pointer -> URL in
      defer { free(pointer) }
      return URL(fileURLWithPath: String(cString: pointer))
    }
    let resolvedPaths = resolved.map { [$0] } ?? []
    #endif
    var candidates = [path.standardizedFileURL] + resolvedPaths
    if path.lastPathComponent == ".git" { candidates += candidates.map { $0.deletingLastPathComponent() } }
    let paths = Set(candidates.map { $0.path.count > 1 && $0.path.hasSuffix("/") ? String($0.path.dropLast()) : $0.path })
      .filter { !$0.isEmpty && !$0.contains("\n") && !$0.contains("\0") }
    try allowedPaths.withLock { allowed in
      guard !paths.isSubset(of: allowed) else { return }
      let next = allowed.union(paths)
      // Inside the per-user temporary folder, which only this user can read.
      try FileManager.default.createDirectory(at: allowanceFolder, withIntermediateDirectories: true)
      let entries = next.sorted().map { path -> String in
        let quoted = path.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        return "\tdirectory = \"\(quoted)\"\n"
      }
      try VaultFileAccess.replace(Data(("[safe]\n" + entries.joined()).utf8), at: allowanceFolder.appendingPathComponent("config"))
      allowed = next
    }
  }

  /// Removes this process's allowance folder; the next `allowOwnership` writes it again. `folder`
  /// is injectable so a test removes a folder it owns, never the process-global one.
  static func removeAllowanceFolder(_ folder: URL? = nil) {
    allowedPaths.withLock { allowed in
      try? FileManager.default.removeItem(at: folder ?? allowanceFolder) // best-effort: the next allowOwnership writes the allowance folder again
      if folder == nil { allowed = [] }
    }
  }

  /// Removes the allowance folders in `directory` whose process is gone (`kill(pid, 0)` says no
  /// such process): one killed by a signal never ran its exit handler.
  static func removeAllowanceFolders(ofEndedProcessesIn directory: URL) {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return } // best-effort: a folder that cannot be listed has nothing to sweep
    for name in names where name.hasPrefix(allowancePrefix) {
      #if os(Windows)
      guard let pid = Int32(name.dropFirst(allowancePrefix.count).prefix { $0 != "-" }),
            pid != allowanceProcessId, !windowsProcessStillRuns(pid) else { continue }
      #else
      guard let pid = pid_t(name.dropFirst(allowancePrefix.count).prefix { $0 != "-" }), pid != getpid(),
            kill(pid, 0) != 0, errno == ESRCH else { continue }
      #endif
      try? FileManager.default.removeItem(at: directory.appendingPathComponent(name)) // best-effort: an allowance folder the next sweep removes
    }
  }

  /// The paths the allowance lists now (tests).
  // periphery:ignore - read by LibGit2RuntimeTests
  static var ownershipAllowance: Set<String> { allowedPaths.withLock { $0 } }

  /// The config search path libgit2 uses for `level` (tests: always empty).
  // periphery:ignore - read by LibGit2RuntimeTests
  static func configSearchPath(level: git_config_level_t) -> String? {
    initialize()
    var buffer = [CChar](repeating: 0, count: 4096)
    // Windows unsigned long is 32-bit. Apple unsigned long matches UInt.
    #if os(Windows)
    let size = UInt32(buffer.count)
    #else
    let size = UInt(buffer.count)
    #endif
    guard poutine_git_config_search_path(level.rawValue, &buffer, size) == 0 else { return nil }
    return String(nulTerminated: buffer)
  }
}

#if os(Windows)
/// kill(pid, 0) for the allowance sweep: false when the process is gone.
private func windowsProcessStillRuns(_ pid: Int32) -> Bool {
  guard pid > 0 else { return false }
  guard let handle = OpenProcess(DWORD(PROCESS_QUERY_LIMITED_INFORMATION), false, DWORD(UInt32(bitPattern: pid))) else {
    return GetLastError() == DWORD(ERROR_ACCESS_DENIED)
  }
  defer { _ = CloseHandle(handle) }
  var code: DWORD = 0
  guard GetExitCodeProcess(handle, &code) else { return true }
  return code == DWORD(STILL_ACTIVE)
}
#endif

extension String {
  /// Text of a C char buffer up to its first NUL, decoded as UTF-8.
  init(nulTerminated buffer: [CChar]) {
    self.init(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
  }
}
