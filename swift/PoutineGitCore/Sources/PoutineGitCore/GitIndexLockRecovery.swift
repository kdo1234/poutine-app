import Foundation
import PoutineSyncCore
#if os(Windows)
import WinSDK

public typealias pid_t = Int32
typealias dev_t = UInt32
typealias ino_t = UInt64
#endif

/// Recovery for the git lock files a writer that crashed (or was killed) mid-write left behind —
/// the Swift twin of `electron/gitIndexLockRecovery.ts`.
public enum GitIndexLockRecovery {
  /// How old a lock must be before the writer-lock sweep looks at it. git and libgit2 hold a
  /// ref or index lock for the milliseconds one write takes, and a git CLI the writer lock
  /// doesn't cover (a `git status` refreshing the index, Electron's save autocommit) may
  /// hold one right now.
  public static let writerLockGrace: TimeInterval = 2

  /// Whether this system's writer-lock sweep removes anything. Not on Windows: the app clears
  /// abandoned git locks before it starts the sync program (`withRecoveredRepoWriteLock`,
  /// electron/repoWriteLock.ts) with a walk of every process. This code has no such walk there,
  /// where any program may run git in a vault.
  #if os(Windows)
  public static let sweepsLocks = false
  #else
  public static let sweepsLocks = true
  #endif

  /// Removes the lock files a git writer killed mid-write leaves: every `.lock` under
  /// `.git/refs/` (`refs/heads/main.lock` from a commit or fast-forward —
  /// `git_reference_create` — and the sync's own refs), `HEAD.lock`, `packed-refs.lock` and
  /// `index.lock`, once older than `grace` and abandoned by the evidence of one walk of every
  /// process on the Mac (`scanProcesses`, SD4), or on iOS by who may write the vault
  /// (`SandboxWriters`: in a shared folder only what this app's own dead writer left). Left in
  /// place, each failed every later commit or fast-forward ("failed to lock file …") forever.
  ///
  /// Call ONLY while holding the repo writer lock (`MacRepoWriteLock` on the Mac — the
  /// process-level lock that proves no Poutine writer is live; `InProcessRepoWriteLock` on
  /// iOS, where the app is the only Poutine writer), and on the driver's actor where there is one, so
  /// the sweep never races the driver's own writes. The writer lock doesn't cover another git
  /// on the Mac (a terminal's `git add` of large files, `gc`, `rebase`, an `update-ref --stdin`
  /// transaction), which keeps its lock open while it writes it, or has closed it and renames
  /// it when its transaction commits: such a lock is kept, and the next write retries.
  /// Returns the removed paths. `processScan` is the walk of every process (`scanProcesses`);
  /// a test passes one scoped to its own run, since a git of another run on the Mac whose
  /// evidence can't be read counts, rightly, as one that may be working in any repository.
  @discardableResult
  public static func removeAbandonedWriterLocks(repoPath: URL, grace: TimeInterval = writerLockGrace, now: Date = Date(), processScan: ProcessScan = macProcessScan) -> [String] {
    guard sweepsLocks else { return [] }
    let git = repoPath.appendingPathComponent(".git")
    var candidates = ["HEAD.lock", "packed-refs.lock", "index.lock"].map { git.appendingPathComponent($0) }
    if let files = FileManager.default.enumerator(at: git.appendingPathComponent("refs"), includingPropertiesForKeys: [.contentModificationDateKey]) {
      for case let url as URL in files where url.pathExtension == "lock" { candidates.append(url) }
    }
    var aged: [(path: String, written: Date)] = []
    for lock in candidates {
      guard let attributes = SurfacedSyncFailure.optional("git.git_index_lock_recovery.stat_44", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: lock.path) }),
            (attributes[.type] as? FileAttributeType) != .typeDirectory,
            let modified = attributes[.modificationDate] as? Date,
            now.timeIntervalSince(modified) > grace else { continue }
      aged.append((lock.path, modified))
    }
    guard !aged.isEmpty else { return [] }
    #if os(macOS) || os(Linux)
    let scan = processScan(aged.map(\.path), repoPath.path)
    let abandoned = aged.filter { isAbandoned($0.path, written: $0.written, scan: scan) }
    #else
    let writers = SandboxWriters.of(repoPath: repoPath, appHome: URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true))
    let abandoned = aged.filter { writers.mayHaveLeft(written: $0.written) }
    #endif
    var removed: [String] = []
    for lock in abandoned where (SurfacedSyncFailure.optional("git.git_index_lock_recovery.remove_59", absentIfMissing: true, { try FileManager.default.removeItem(atPath: lock.path) })) != nil {
      removed.append(lock.path)
    }
    #if !os(macOS) && !os(Linux)
    RepoWriterJournal.app?.forgetDeadWriters(repoPath: repoPath)
    #endif
    return removed
  }

  /// One walk of every process: who holds each of the paths, and the gits that may work in the repository.
  public typealias ProcessScan = @Sendable (_ paths: [String], _ repo: String) -> OpenFileScan?

  /// The production walk (`scanProcesses` on the Mac and Linux; iOS sweeps by `SandboxWriters` and
  /// walks nothing). A Linux home folder is not an app sandbox: other gits write in it.
  public static let macProcessScan: ProcessScan = { paths, repo in
    #if os(macOS) || os(Linux)
    scanProcesses(paths: paths, repo: repo)
    #else
    nil
    #endif
  }

  /// Who may have left a vault's git locks where no process walk can see the writers (iOS).
  public enum SandboxWriters: Equatable, Sendable {
    /// Inside the app's own container: no other process opens a file there, so with the repo
    /// write lock held every lock is this app's crash residue.
    case appOnly
    /// A folder other devices' gits reach (iCloud Drive, a File Provider: a Mac's live lock
    /// syncs in like any file, and deleting it would sync the deletion back under that git).
    /// Only a lock written while one of this app's writers that died holding the repo lock
    /// held it (`RepoWriterJournal.deadWriters`) is this app's residue.
    case shared(deadWriters: [DateInterval])

    /// The writers of the vault at `repoPath` for an app whose container is `appHome`, from
    /// `journal`'s dead writers.
    public static func of(repoPath: URL, appHome: URL, journal: RepoWriterJournal? = .app) -> SandboxWriters {
      AppContainer.contains(repoPath, appHome: appHome) ? .appOnly : .shared(deadWriters: journal?.deadWriters(repoPath: repoPath) ?? [])
    }

    /// Whether a lock last written at `written` may be this app's abandoned one.
    public func mayHaveLeft(written: Date) -> Bool {
      switch self {
      case .appOnly: return true
      case .shared(let deadWriters):
        let slack = TimeInterval(GitLockAbandonedRule.writerStartSlackSeconds)
        return deadWriters.contains { span in written >= span.start.addingTimeInterval(-slack) && written <= span.end.addingTimeInterval(slack) }
      }
    }
  }

  /// A live git process that may be working in the repository: the sweep keeps every lock it may have written.
  public struct RepoGit: Equatable, Sendable {
    public let pid: pid_t
    public let startSeconds: Int?
    public init(pid: pid_t, startSeconds: Int?) {
      self.pid = pid
      self.startSeconds = startSeconds
    }
  }

  /// What one walk of every process found: for each path asked about, the pids that have it
  /// open; and the live gits that may be working in the repository.
  public struct OpenFileScan: Equatable, Sendable {
    public var holders: [String: [pid_t]]
    public var repoGits: [RepoGit]
    public init(holders: [String: [pid_t]], repoGits: [RepoGit]) {
      self.holders = holders
      self.repoGits = repoGits
    }
  }

  /// A lock is abandoned when no process has it open and no live git that started before it was
  /// written may be working in the repository (git writes a lock right after creating it). An
  /// unknown scan keeps every lock.
  static func isAbandoned(_ lock: String, written: Date, scan: OpenFileScan?) -> Bool {
    GitLockAbandonedRule.isAbandoned(
      scanMissing: scan == nil,
      holders: scan?.holders[lock],
      gitStarts: scan?.repoGits.map(\.startSeconds) ?? [],
      writtenSeconds: Int(written.timeIntervalSince1970.rounded(.down)),
      nilScanRemoves: false
    )
  }

  /// git itself or one of its helpers (`git-remote-https`, `git-upload-pack`, …).
  static func isGitExecutable(_ name: String) -> Bool { name == "git" || name.hasPrefix("git-") }

  /// A folder the scan compares by its path as given (for command lines) and its inode.
  struct RepoRoot {
    let path: String
    let dev: dev_t
    let ino: ino_t
  }

  /// The repository as the scan compares it: its folder first, then each linked worktree's.
  struct RepoIdentity {
    let roots: [RepoRoot]
  }

  /// Whether the directory at `path` is one of the repository's roots or lies inside one, by
  /// device and inode up its parents (`<path>/..`), so no spelling matters (`/private/var` for
  /// `/var`, a symlinked folder, letter case). nil when a step can't be read.
  static func insideByInode(_ path: String, repo: RepoIdentity) -> Bool? {
    var current = path
    var previous: (dev_t, ino_t)?
    for _ in 0..<256 {
      guard let identity = fileIdentity(current) else { return nil }
      if repo.roots.contains(where: { $0.dev == identity.dev && $0.ino == identity.ino }) { return true }
      if let previous, previous == (identity.dev, identity.ino) { return false } // `/..` is `/`: the top
      previous = (identity.dev, identity.ino)
      #if os(Windows)
      let parent = URL(fileURLWithPath: current).deletingLastPathComponent().path
      if parent == current { return false }
      current = parent
      #else
      current += "/.."
      #endif
    }
    return nil
  }

  /// Options whose value is a path git works in; `-C` also moves where later relative paths start.
  private static let gitPathOptions: Set<String> = ["-C", "--git-dir", "--work-tree"]
  private static let gitPathAssignments = ["--git-dir=", "--work-tree=", "GIT_DIR=", "GIT_WORK_TREE=", "GIT_COMMON_DIR="]

  /// The paths a git's argument and environment tokens point it at, relative ones joined to its
  /// working directory as git does (after each `-C`). Twin of the TS gitPathArguments
  /// (electron/openFileHolders.ts).
  static func gitPathArguments(_ tokens: [String], cwd: String) -> [String] {
    var paths: [String] = []
    var base = cwd
    var index = 0
    while index < tokens.count {
      let token = tokens[index]
      index += 1
      if gitPathOptions.contains(token), index < tokens.count {
        let path = joined(base, tokens[index])
        index += 1
        if token == "-C" { base = path }
        paths.append(path)
      } else if let prefix = gitPathAssignments.first(where: { token.hasPrefix($0) }), token.count > prefix.count {
        paths.append(joined(base, String(token.dropFirst(prefix.count))))
      }
    }
    return paths
  }

  private static func joined(_ base: String, _ path: String) -> String { path.hasPrefix("/") ? path : "\(base)/\(path)" }

  /// Whether a git may be working in the repository: its working directory is in it (or in a
  /// linked worktree of it), an argument or environment value is one of their paths or a path
  /// under one, or a path its options give leads there. Anything this user can't read (another user's git,
  /// e.g. root's) counts as yes. Shared cases: shared/contracts/git-lock-sweep/repo-git-cases.json.
  static func mayWorkInRepo(cwd: String?, commandLine: Data?, repo: RepoIdentity) -> Bool {
    guard let cwd, let commandLine else { return true }
    if insideByInode(cwd, repo: repo) != false { return true }
    let tokens = commandLine.split(separator: 0, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) }
    // A token (or a NAME=value's value) that is a root's path or a path under it; never a mere
    // prefix, so `<vault>-2` is not the vault.
    let mentions = { (token: String) -> Bool in
      let value = token.firstIndex(of: "=").map { String(token[token.index(after: $0)...]) } ?? token
      return repo.roots.contains { value == $0.path || value.hasPrefix("\($0.path)/") }
    }
    return tokens.contains(where: mentions) || gitPathArguments(tokens, cwd: cwd).contains { insideByInode($0, repo: repo) == true }
  }

  private static func repoRoot(_ path: String) -> RepoRoot? {
    guard let identity = fileIdentity(path) else { return nil }
    return RepoRoot(path: path, dev: identity.dev, ino: identity.ino)
  }

  /// Device and inode, or the Windows volume serial and file index. nil when the path can't be read.
  private static func fileIdentity(_ path: String) -> (dev: dev_t, ino: ino_t)? {
    #if os(Windows)
    let handle = path.withCString(encodedAs: UTF16.self) { pointer in
      CreateFileW(
        pointer,
        DWORD(FILE_READ_ATTRIBUTES),
        DWORD(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE),
        nil,
        DWORD(OPEN_EXISTING),
        DWORD(FILE_FLAG_BACKUP_SEMANTICS),
        nil
      )
    }
    guard let handle, handle != INVALID_HANDLE_VALUE else { return nil }
    defer { _ = CloseHandle(handle) }
    var info = BY_HANDLE_FILE_INFORMATION()
    guard GetFileInformationByHandle(handle, &info) else { return nil }
    let index = (UInt64(info.nFileIndexHigh) << 32) | UInt64(info.nFileIndexLow)
    return (dev_t(info.dwVolumeSerialNumber), ino_t(index))
    #else
    var info = stat()
    guard stat(path, &info) == 0 else { return nil }
    return (info.st_dev, info.st_ino)
    #endif
  }

  /// The repository at `path` and its linked worktrees: each `.git/worktrees/<name>/gitdir` names
  /// the worktree's `.git` file (absolute, or relative to that folder with
  /// worktree.useRelativePaths). nil when the repository itself can't be read. Reads files and
  /// follows no link by hand.
  static func repoIdentity(_ path: String) -> RepoIdentity? {
    guard let main = repoRoot(path) else { return nil }
    let worktrees = "\(path)/.git/worktrees"
    let names = (SurfacedSyncFailure.optional("git.git_index_lock_recovery.list_227", absentIfMissing: true, { try FileManager.default.contentsOfDirectory(atPath: worktrees) })) ?? []
    let linked = names.sorted().compactMap { name -> RepoRoot? in
      guard let text = SurfacedSyncFailure.optional("git.git_index_lock_recovery.read_229", absentIfMissing: true, { try String(contentsOfFile: "\(worktrees)/\(name)/gitdir", encoding: .utf8) })else { return nil }
      let gitFile = text.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !gitFile.isEmpty else { return nil }
      return repoRoot((joined("\(worktrees)/\(name)", gitFile) as NSString).deletingLastPathComponent)
    }
    return RepoIdentity(roots: [main] + linked)
  }

  #if os(Linux)
  /// One walk of `/proc`, with no subprocess: who has each of `paths` open, and which live gits may
  /// be working in `repo` (twin of `procScan` in electron/openFileHolders.ts). Open files are compared
  /// by device and inode. A process whose fds this user can't read is skipped, as `lsof` skips it; a
  /// git whose facts can't be read counts as working in the repository. nil when it can't tell.
  public static func scanProcesses(paths: [String], repo: String) -> OpenFileScan? {
    let targets = paths.map(fileIdentity)
    let names: [String]
    do { names = try FileManager.default.contentsOfDirectory(atPath: "/proc") } catch {
      return nil // unknown: the caller keeps every lock
    }
    guard let identity = repoIdentity(repo) else { return nil }
    var holders = Dictionary(paths.map { ($0, [pid_t]()) }, uniquingKeysWith: { first, _ in first })
    var repoGits: [RepoGit] = []
    for pid in names.compactMap({ pid_t($0) }) {
      let directory = "/proc/\(pid)"
      // best-effort: another user's fds can't be listed, and a process may exit during the walk
      let descriptors: [String]
      do { descriptors = try FileManager.default.contentsOfDirectory(atPath: "\(directory)/fd") } catch {
        descriptors = []
      }
      for descriptor in descriptors {
        guard let open = fileIdentity("\(directory)/fd/\(descriptor)") else { continue }
        for (index, target) in targets.enumerated() {
          if let target, target == open, holders[paths[index]]?.contains(pid) != true { holders[paths[index], default: []].append(pid) }
        }
      }
      guard let process = procStat(pid), process.running, isGitExecutable(process.name) else { continue }
      let arguments = FileManager.default.contents(atPath: "\(directory)/cmdline")
      let environment = FileManager.default.contents(atPath: "\(directory)/environ")
      let commandLine = arguments.flatMap { argv in environment.map { argv + $0 } }
      let mayWork = mayWorkInRepo(cwd: "\(directory)/cwd", commandLine: commandLine, repo: identity)
      // Read again after the facts: a git that exited since renames no lock, and its unreadable
      // working directory would read as another user's.
      if mayWork, procStat(pid)?.running == true {
        repoGits.append(RepoGit(pid: pid, startSeconds: procStartSeconds(ticks: process.startTicks)))
      }
    }
    return OpenFileScan(holders: holders, repoGits: repoGits)
  }

  /// `/proc/<pid>/stat`: the command name, whether it still runs (not a zombie), and its start in
  /// clock ticks since boot (field 22).
  private static func procStat(_ pid: pid_t) -> (name: String, running: Bool, startTicks: Int?)? {
    guard let data = FileManager.default.contents(atPath: "/proc/\(pid)/stat") else { return nil }
    let line = String(decoding: data, as: UTF8.self)
    guard let open = line.firstIndex(of: "("), let close = line.lastIndex(of: ")"), open < close else { return nil }
    let fields = line[line.index(after: close)...].split(separator: " ")
    guard let state = fields.first else { return nil }
    return (String(line[line.index(after: open) ..< close]), state != "Z" && state != "X", fields.count > 19 ? Int(fields[19]) : nil)
  }

  private static func procStartSeconds(ticks: Int?) -> Int? {
    let perSecond = sysconf(Int32(_SC_CLK_TCK))
    guard let ticks, perSecond > 0, let data = FileManager.default.contents(atPath: "/proc/stat"),
      let stat = Optional(String(decoding: data, as: UTF8.self)), let found = stat.range(of: "\nbtime "),
      let bootSeconds = Int(stat[found.upperBound...].prefix(while: \.isNumber))
    else { return nil }
    return bootSeconds + ticks / Int(perSecond)
  }
  #endif

  #if os(macOS)
  /// One walk of every process, with no subprocess: who has each of `paths` open, and which
  /// live gits may be working in `repo` (twin of `electron/openFileHolders.ts`). nil when it
  /// can't tell (iOS sweeps by `SandboxWriters` instead).
  public static func scanProcesses(paths: [String], repo: String) -> OpenFileScan? {
    macScan(paths: paths, repo: repo)
  }

  /// The walk through libproc: per-process fd lists (`proc_listallpids`, `PROC_PIDLISTFDS`,
  /// `PROC_PIDFDVNODEINFO`) compared by device and inode, and for each git (`proc_pidpath`)
  /// its working directory (`PROC_PIDVNODEPATHINFO`), arguments and environment
  /// (`KERN_PROCARGS2`). Not `proc_listpidspath`: it also walks mapped regions and silently
  /// skips a process when that fails, which reads a live holder as nobody. A process whose fds
  /// this user can't read is skipped, as `lsof` skips it; any other error answers nil.
  private static func macScan(paths: [String], repo: String) -> OpenFileScan? {
    let targets: [(dev: dev_t, ino: ino_t)?] = paths.map { path in
      var info = stat()
      return stat(path, &info) == 0 ? (info.st_dev, info.st_ino) : nil
    }
    guard let pids = allPids(), let identity = repoIdentity(repo) else { return nil }
    var holders = Dictionary(paths.map { ($0, [pid_t]()) }, uniquingKeysWith: { first, _ in first })
    var repoGits: [RepoGit] = []
    for pid in pids where pid > 0 {
      switch heldTargets(pid, targets: targets) {
      case .unknown: return nil
      case .unreadable: break
      case .held(let indexes): for index in indexes { holders[paths[index], default: []].append(pid) }
      }
      guard let name = executableName(pid), isGitExecutable(name) else { continue }
      let cwd = workingDirectory(pid), commandLine = argumentsAndEnvironment(pid), start = startSeconds(pid)
      // A git that exited during the walk (a short `git status` or `git rev-list`) renames no
      // lock: what it could not answer is unknown only while it lives. Counted, every short
      // git anywhere on the Mac kept an abandoned lock for one more round (the gate's
      // parallel tests: about one sweep in ten).
      if cwd == nil || commandLine == nil || start == nil, !isAlive(pid) { continue }
      if mayWorkInRepo(cwd: cwd, commandLine: commandLine, repo: identity) {
        repoGits.append(RepoGit(pid: pid, startSeconds: start))
      }
    }
    return OpenFileScan(holders: holders, repoGits: repoGits)
  }

  private enum Holding { case held([Int]), unreadable, unknown }

  private static func allPids() -> [pid_t]? {
    var capacity = 4096
    while true {
      var pids = [pid_t](repeating: 0, count: capacity)
      let count = pids.withUnsafeMutableBytes { proc_listallpids($0.baseAddress, Int32($0.count)) }
      if count < 0 { return nil }
      if Int(count) < capacity { return Array(pids.prefix(Int(count))) }
      capacity *= 2
    }
  }

  private static func openFds(_ pid: pid_t) -> [proc_fdinfo]? {
    let recordSize = MemoryLayout<proc_fdinfo>.stride
    var capacity = 256
    while true {
      var records = [proc_fdinfo](repeating: proc_fdinfo(), count: capacity)
      errno = 0
      let bytes = records.withUnsafeMutableBytes { proc_pidinfo(pid, PROC_PIDLISTFDS, 0, $0.baseAddress, Int32($0.count)) }
      if bytes <= 0 { return nil }
      if Int(bytes) + recordSize < capacity * recordSize { return Array(records.prefix(Int(bytes) / recordSize)) }
      capacity *= 2
    }
  }

  private static func heldTargets(_ pid: pid_t, targets: [(dev: dev_t, ino: ino_t)?]) -> Holding {
    guard let records = openFds(pid) else { return errno == 0 || errno == EPERM || errno == ESRCH ? .unreadable : .unknown }
    let size = Int32(MemoryLayout<vnode_fdinfo>.size)
    var held = Set<Int>()
    for record in records where record.proc_fdtype == UInt32(PROX_FDTYPE_VNODE) {
      var info = vnode_fdinfo()
      errno = 0
      guard proc_pidfdinfo(pid, record.proc_fd, PROC_PIDFDVNODEINFO, &info, size) == size else {
        if errno == EBADF || errno == ENOENT || errno == ESRCH { continue } // closed meanwhile
        return errno == EPERM ? .unreadable : .unknown
      }
      // A watcher's O_EVTONLY open (a kqueue file watch) holds nothing.
      if info.pfi.fi_openflags & UInt32(O_EVTONLY) != 0 { continue }
      for (index, target) in targets.enumerated() {
        if let target, info.pvi.vi_stat.vst_dev == UInt32(bitPattern: target.dev), info.pvi.vi_stat.vst_ino == target.ino { held.insert(index) }
      }
    }
    return .held(held.sorted())
  }

  /// `pid`'s executable name; nil for a process gone (or a zombie).
  private static func executableName(_ pid: pid_t) -> String? {
    var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN)) // PROC_PIDPATHINFO_MAXSIZE
    guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
    return URL(fileURLWithPath: String(nulTerminated: buffer)).lastPathComponent
  }

  private static func workingDirectory(_ pid: pid_t) -> String? {
    var info = proc_vnodepathinfo()
    let size = Int32(MemoryLayout<proc_vnodepathinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &info, size) == size else { return nil }
    return withUnsafeBytes(of: &info.pvi_cdir.vip_path) { bytes in String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self) }
  }

  /// `KERN_PROCARGS2`: the executable path, arguments and environment.
  private static func argumentsAndEnvironment(_ pid: pid_t) -> Data? {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 1 << 20
    var buffer = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &buffer, &size, nil, 0) == 0 else { return nil }
    return Data(buffer.prefix(size))
  }

  /// Whether `pid` still runs (a zombie counts as gone: `proc_pidpath` fails for it).
  private static func isAlive(_ pid: pid_t) -> Bool {
    (kill(pid, 0) == 0 || errno == EPERM) && executableName(pid) != nil
  }

  private static func startSeconds(_ pid: pid_t) -> Int? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
    return Int(info.pbi_start_tvsec)
  }
  #endif
}
