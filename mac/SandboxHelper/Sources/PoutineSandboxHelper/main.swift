// PoutineSandboxHelper — runs agent Python with real OS isolation.
//
// Two stages of the same signed binary (docs/sandboxed-agents-design.md D2):
//
//   run             unconfined monitor. Resolves realpaths, re-execs itself as
//                   the confined stage in a new process group with ONLY fds
//                   0-3 and an empty environment, then enforces the memory and
//                   wall-time limits, forwards SIGTERM, reaps stragglers, and
//                   exits with the program's status (or a HelperExitCode).
//   exec-sandboxed  applies rlimits (CPU, file size, open files, processes,
//                   no core dumps), enters the deny-by-default Seatbelt
//                   profile, and execs the program with exactly the requested
//                   environment. If the profile cannot be applied it exits
//                   125 — nothing ever runs unconfined.
//   pty             NOT a sandbox: runs one program of the runtime directory
//                   on a new pseudo-terminal relayed to stdin and stdout, with
//                   exactly the requested environment and the wall-time limit
//                   (a CLI sign-in that needs a terminal; PseudoTerminal.swift).
import Darwin
import Foundation
import PoutineSandboxHelperCore

@_silgen_name("sandbox_init_with_parameters")
private func sandboxInitWithParameters(
  _ profile: UnsafePointer<CChar>,
  _ flags: UInt64,
  _ parameters: UnsafePointer<UnsafePointer<CChar>?>?,
  _ errorbuf: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>
) -> Int32

@_silgen_name("sandbox_free_error")
private func sandboxFreeError(_ errorbuf: UnsafeMutablePointer<CChar>?)

private func report(_ message: String) {
  FileHandle.standardError.write(Data("poutine-sandbox: \(message)\n".utf8))
}

private func fail(_ code: HelperExitCode, _ message: String) -> Never {
  report(message)
  exit(code.rawValue)
}

private func realPath(_ path: String, role: String) -> String {
  guard let resolved = realpath(path, nil) else { fail(.setupFailed, "\(role) \(path) does not exist.") }
  defer { free(resolved) }
  return String(cString: resolved)
}

private func cStrings(_ values: [String]) -> [UnsafeMutablePointer<CChar>?] {
  values.map { strdup($0) } + [nil]
}

// MARK: - Process bookkeeping

private func listPids(type: Int32, info: UInt32) -> [pid_t] {
  readPids { buffer, size in proc_listpids(UInt32(type), info, buffer, size) }
}

private func startTime(_ pid: pid_t) -> UInt64? {
  var info = proc_bsdinfo()
  let size = Int32(MemoryLayout<proc_bsdinfo>.size)
  guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
  return info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
}

private func physicalFootprint(_ pid: pid_t) -> UInt64 {
  var info = rusage_info_v4()
  let status = withUnsafeMutablePointer(to: &info) { pointer in
    pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
  }
  return status == 0 ? info.ri_phys_footprint : 0
}

/// Every process the run started: the confined child's process group plus its
/// descendants. Fork notes record a child before `setsid`, and the unique-id
/// scan still finds it after the intermediate exits. Keyed by pid with the
/// start time so pid reuse is never killed.
private final class RunProcesses {
  let root: pid_t
  private let descendants: DescendantTracker
  private(set) var tracked: [pid_t: UInt64] = [:]

  init(root: pid_t) {
    self.root = root
    descendants = DescendantTracker(root: root)
  }

  func arm() {
    descendants.arm()
  }

  func refresh() {
    descendants.scan()
    absorb(descendants.knownPids())
    var frontier = [root] + listPids(type: PROC_PGRP_ONLY, info: UInt32(root))
    var seen = Set<pid_t>()
    while let pid = frontier.popLast() {
      guard seen.insert(pid).inserted else { continue }
      if tracked[pid] == nil, let started = startTime(pid) { tracked[pid] = started }
      frontier += listPids(type: PROC_PPID_ONLY, info: UInt32(pid))
    }
  }

  func waitForFork() {
    descendants.waitAndScan(timeoutMicroseconds: 50_000)
  }

  func alive() -> [pid_t] {
    tracked.compactMap { pid, started in startTime(pid) == started ? pid : nil }
  }

  func totalFootprint() -> UInt64 {
    alive().reduce(0) { $0 + physicalFootprint($1) }
  }

  func signalAll(_ signal: Int32) {
    let verified: [pid_t]
    if signal == SIGKILL {
      verified = descendants.prepareForKill()
    } else {
      descendants.scan()
      verified = []
    }
    absorb(descendants.knownPids())
    kill(-root, signal)
    var signaled = Set(alive())
    for pid in verified where pid > 1 && pid != root {
      signaled.insert(pid)
    }
    for pid in signaled {
      kill(pid, signal)
    }
  }

  private func absorb(_ pids: [pid_t]) {
    for pid in pids where tracked[pid] == nil {
      if let started = startTime(pid) { tracked[pid] = started }
    }
  }
}

// MARK: - run (monitor)

// isolation: a sig_atomic_t the signal handler sets and the run loop polls, the one async-signal-safe store.
private nonisolated(unsafe) var terminationRequested: sig_atomic_t = 0

/// A terminate, interrupt or hang-up signal only sets `terminationRequested`; the run loop stops the program.
private func watchTerminationSignals() {
  for signalNumber in [SIGTERM, SIGINT, SIGHUP] {
    signal(signalNumber) { _ in terminationRequested = 1 }
  }
}

private func monitor(_ unresolved: SandboxLaunchRequest) -> Never {
  var request = resolvingSymlinks(unresolved) { path, role in realPath(path, role: role) }
  if let envFile = unresolved.envFile {
    do {
      request.envFile = try readSecretEnvironmentFile(envFile, scratchDir: request.scratchDir).path
    } catch {
      fail(.setupFailed, "\(error)")
    }
  }
  do {
    _ = try renderSandboxProfile(runtimeDir: request.runtimeDir, scratchDir: request.scratchDir, readOnlyDirs: request.readOnlyDirs)
  } catch {
    fail(.setupFailed, "\(error)")
  }
  guard let executable = Bundle.main.executablePath else { fail(.setupFailed, "Cannot locate the helper executable.") }

  watchTerminationSignals()

  let child = spawnStage(executable, arguments: encodeHelperArguments(stage: .execSandboxed, request: request), environment: [], what: "the sandboxed stage") { attributes, actions in
    posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK))
    posix_spawnattr_setpgroup(&attributes, 0)
    // stdin/stdout/stderr plus fd 3, the bridge socket the broker hands in.
    for descriptor in Int32(0) ... 3 where fcntl(descriptor, F_GETFD) != -1 {
      posix_spawn_file_actions_addinherit_np(&actions, descriptor)
    }
  }
  supervise(child, limits: request.limits)
}

/// The one spawn of a helper child: default signal handlers, an empty signal mask, exactly
/// `environment`, and the flags and file actions `setUp` adds.
private func spawnStage(
  _ path: String,
  arguments: [String],
  environment: [String],
  what: String,
  setUp: (inout posix_spawnattr_t?, inout posix_spawn_file_actions_t?) -> Void
) -> pid_t {
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  defer { posix_spawnattr_destroy(&attributes) }
  var defaults = sigset_t()
  sigfillset(&defaults)
  posix_spawnattr_setsigdefault(&attributes, &defaults)
  var mask = sigset_t()
  sigemptyset(&mask)
  posix_spawnattr_setsigmask(&attributes, &mask)
  var actions: posix_spawn_file_actions_t?
  posix_spawn_file_actions_init(&actions)
  defer { posix_spawn_file_actions_destroy(&actions) }
  setUp(&attributes, &actions)

  let argv = cStrings([path] + arguments)
  let envp = cStrings(environment)
  defer {
    argv.forEach { free($0) }
    envp.forEach { free($0) }
  }
  var child: pid_t = 0
  let spawnStatus = posix_spawn(&child, path, &actions, &attributes, argv, envp)
  guard spawnStatus == 0 else { fail(.setupFailed, "Unable to start \(what): \(String(cString: strerror(spawnStatus))).") }
  return child
}

/// Waits for `child` under the memory and wall-time limits, stops its whole tree on a
/// termination request (or when `stopRequested` turns true, or the broker went away),
/// reaps stragglers, and exits with the program's status or a HelperExitCode.
/// `betweenChecks` runs once per turn of the loop (by default it waits for a fork note).
private func supervise(
  _ child: pid_t,
  limits: SandboxLimits,
  betweenChecks: (RunProcesses) -> Void = { $0.waitForFork() },
  stopRequested: () -> Bool = { false },
  afterExit: () -> Void = {}
) -> Never {
  let processes = RunProcesses(root: child)
  processes.arm()
  let started = Date()
  var terminateSentAt: Date?
  var limitExit: (HelperExitCode, String)?
  var status: Int32 = 0

  while true {
    let waited = waitpid(child, &status, WNOHANG)
    if waited == child { break }
    if waited == -1, errno != EINTR { break }
    processes.refresh()
    if limitExit == nil {
      if processes.totalFootprint() > limits.memoryBytes {
        let limitText = ByteCountFormatter.string(fromByteCount: Int64(clamping: limits.memoryBytes), countStyle: .memory)
        limitExit = (.memoryLimit, "The agent exceeded the memory limit (\(limitText)).")
      } else if Date().timeIntervalSince(started) > Double(limits.wallSeconds) {
        limitExit = (.wallTimeLimit, "The agent exceeded the wall-time limit (\(limits.wallSeconds) s).")
      }
      if limitExit != nil { processes.signalAll(SIGKILL) }
    }
    // The broker went away (the app quit or crashed): never leave a run behind.
    if terminationRequested != 0 || getppid() == 1 || stopRequested() {
      if terminateSentAt == nil {
        terminateSentAt = Date()
        processes.signalAll(SIGTERM)
      } else if let sentAt = terminateSentAt, Date().timeIntervalSince(sentAt) > 3 {
        processes.signalAll(SIGKILL)
      }
    }
    betweenChecks(processes)
  }

  afterExit()
  // Reap anything the program left running (daemonized children included).
  processes.refresh()
  processes.signalAll(SIGKILL)
  if let (code, message) = limitExit { fail(code, message) }
  if status & 0x7F == 0 { exit((status >> 8) & 0xFF) }
  let signalNumber = status & 0x7F
  if signalNumber == SIGXCPU { fail(.cpuLimit, "The agent exceeded the CPU-time limit (\(limits.cpuSeconds) s).") }
  exit(128 + signalNumber)
}

// MARK: - exec-sandboxed (confined stage)

private func setLimit(_ resource: Int32, soft: UInt64, hard: UInt64) {
  var limit = rlimit(rlim_cur: rlim_t(soft), rlim_max: rlim_t(hard))
  if setrlimit(resource, &limit) != 0 {
    fail(.setupFailed, "Unable to set resource limit \(resource): \(String(cString: strerror(errno))).")
  }
}

private func execSandboxed(_ request: SandboxLaunchRequest) -> Never {
  let limits = request.limits
  let userProcesses = UInt64(listPids(type: PROC_UID_ONLY, info: getuid()).count)
  setLimit(RLIMIT_CPU, soft: UInt64(limits.cpuSeconds), hard: UInt64(limits.cpuSeconds) + 5)
  setLimit(RLIMIT_FSIZE, soft: limits.maxFileBytes, hard: limits.maxFileBytes)
  setLimit(RLIMIT_NOFILE, soft: UInt64(limits.maxOpenFiles), hard: UInt64(limits.maxOpenFiles))
  setLimit(RLIMIT_CORE, soft: 0, hard: 0)
  // RLIMIT_NPROC counts every process of this user, so allow the current
  // count plus the run's budget.
  let processBudget = userProcesses + UInt64(limits.maxProcesses)
  setLimit(RLIMIT_NPROC, soft: processBudget, hard: processBudget)
  guard chdir(request.scratchDir) == 0 else { fail(.setupFailed, "Unable to enter the scratch directory.") }
  umask(0o077)

  let profile: String
  do {
    if let port = request.localPort {
      profile = try renderClaudeSandboxProfile(
        runtimeDir: request.runtimeDir, scratchDir: request.scratchDir, readOnlyDirs: request.readOnlyDirs,
        localPort: port, mcpPort: request.mcpPort
      )
    } else {
      profile = try renderSandboxProfile(runtimeDir: request.runtimeDir, scratchDir: request.scratchDir, readOnlyDirs: request.readOnlyDirs)
    }
  } catch {
    fail(.setupFailed, "\(error)")
  }
  var errorBuffer: UnsafeMutablePointer<CChar>?
  if sandboxInitWithParameters(profile, 0, nil, &errorBuffer) != 0 {
    let detail = errorBuffer.map { String(cString: $0) } ?? "unknown error"
    sandboxFreeError(errorBuffer)
    fail(.setupFailed, "The sandbox profile could not be applied: \(detail)")
  }
  // The vault is read-only. Enter it only after the profile is applied, so a
  // Claude run's tools see the vault while writes still land in the scratch dir.
  if let workDir = request.workDir {
    guard chdir(workDir) == 0 else { fail(.setupFailed, "Unable to enter the working directory.") }
  }

  var environment = request.environment
  if let envFile = request.envFile {
    do {
      environment = mergeSecretEnvironment(environment, secrets: try readSecretEnvironmentFile(envFile, scratchDir: request.scratchDir).entries)
    } catch {
      fail(.setupFailed, "\(error)")
    }
  }
  let argv = cStrings([request.program] + request.arguments)
  let envp = cStrings(environment.map { "\($0.key)=\($0.value)" })
  execve(request.program, argv, envp)
  fail(.setupFailed, "Unable to start \(request.program): \(String(cString: strerror(errno))).")
}

// MARK: - pty (not a sandbox)

private func relayPseudoTerminal(_ unresolved: SandboxLaunchRequest) -> Never {
  let request = resolvingSymlinks(unresolved) { path, role in realPath(path, role: role) }
  var environment = request.environment
  if let envFile = unresolved.envFile {
    do {
      environment = mergeSecretEnvironment(environment, secrets: try readSecretEnvironmentFile(envFile, scratchDir: request.scratchDir).entries)
    } catch {
      fail(.setupFailed, "\(error)")
    }
  }
  watchTerminationSignals()
  signal(SIGPIPE, SIG_IGN)
  let program: String
  let relay: PseudoTerminalRelay
  do {
    program = try pseudoTerminalProgram(request) { path, role in realPath(path, role: role) }
    relay = try PseudoTerminalRelay()
  } catch {
    fail(.setupFailed, "\(error)")
  }
  let child = spawnStage(program, arguments: request.arguments, environment: environment.map { "\($0.key)=\($0.value)" }, what: program) { attributes, actions in
    // A new session: opening the terminal makes it the controlling one, and the group kill reaches the whole session.
    posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK))
    posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, relay.terminalPath, O_RDWR, 0)
    posix_spawn_file_actions_adddup2(&actions, STDIN_FILENO, STDOUT_FILENO)
    posix_spawn_file_actions_adddup2(&actions, STDIN_FILENO, STDERR_FILENO)
    posix_spawn_file_actions_addchdir(&actions, request.scratchDir)
  }
  relay.closeTerminalSide()
  supervise(
    child,
    limits: request.limits,
    betweenChecks: { _ in relay.step(timeoutMilliseconds: 50) },
    stopRequested: { relay.outputClosed },
    afterExit: { relay.drain() }
  )
}

// MARK: - entry

do {
  switch try parseHelperArguments(Array(CommandLine.arguments.dropFirst())) {
  case let .run(request): monitor(request)
  case let .execSandboxed(request): execSandboxed(request)
  case let .pty(request): relayPseudoTerminal(request)
  }
} catch {
  fail(.setupFailed, "\(error)")
}
