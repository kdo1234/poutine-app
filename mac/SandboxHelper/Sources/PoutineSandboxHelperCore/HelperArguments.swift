import Darwin
import Foundation

/// Exit codes the broker (electron/sandboxBroker.ts) maps to user-facing
/// errors. Anything else is the sandboxed program's own exit status
/// (128 + signal when it was killed by a signal).
public enum HelperExitCode: Int32 {
  case memoryLimit = 121
  case wallTimeLimit = 122
  case cpuLimit = 123
  case setupFailed = 125
}

public struct SandboxLimits: Equatable, Sendable {
  public var cpuSeconds: Int
  public var memoryBytes: UInt64
  public var wallSeconds: Int
  public var maxProcesses: Int
  public var maxFileBytes: UInt64
  public var maxOpenFiles: Int

  public init(cpuSeconds: Int, memoryBytes: UInt64, wallSeconds: Int, maxProcesses: Int, maxFileBytes: UInt64, maxOpenFiles: Int) {
    self.cpuSeconds = cpuSeconds
    self.memoryBytes = memoryBytes
    self.wallSeconds = wallSeconds
    self.maxProcesses = maxProcesses
    self.maxFileBytes = maxFileBytes
    self.maxOpenFiles = maxOpenFiles
  }

  public static let defaults = SandboxLimits(
    cpuSeconds: 600,
    memoryBytes: 2 * 1024 * 1024 * 1024,
    wallSeconds: 1800,
    maxProcesses: 32,
    maxFileBytes: 1024 * 1024 * 1024,
    maxOpenFiles: 256
  )
}

public struct EnvironmentEntry: Equatable, Sendable {
  public let key: String
  public let value: String
  public init(key: String, value: String) {
    self.key = key
    self.value = value
  }
}

public struct SandboxLaunchRequest: Equatable, Sendable {
  public var runtimeDir: String
  public var scratchDir: String
  public var readOnlyDirs: [String]
  public var limits: SandboxLimits
  /// The ONLY environment the sandboxed program sees (the helper's own
  /// environment is never inherited). Secret values are not listed here:
  /// they are loaded from `envFile` at exec time so they never appear in argv.
  public var environment: [EnvironmentEntry]
  /// Owner-only JSON file inside the scratch directory. Nil when every
  /// variable is already in `environment`.
  public var envFile: String?
  public var program: String
  public var arguments: [String]
  /// When set, the confined stage uses the Claude profile and may connect
  /// only to loopback on this port. Nil is the agent profile: no network.
  public var localPort: Int?
  /// The run's own MCP server port on loopback, the one other port the Claude
  /// profile allows. Needs `localPort`.
  public var mcpPort: Int?
  /// Working directory after the profile is applied. Must be a read-only dir.
  /// Nil keeps the scratch directory.
  public var workDir: String?

  public init(
    runtimeDir: String,
    scratchDir: String,
    readOnlyDirs: [String],
    limits: SandboxLimits,
    environment: [EnvironmentEntry],
    program: String,
    arguments: [String],
    localPort: Int? = nil,
    mcpPort: Int? = nil,
    workDir: String? = nil,
    envFile: String? = nil
  ) {
    self.runtimeDir = runtimeDir
    self.scratchDir = scratchDir
    self.readOnlyDirs = readOnlyDirs
    self.limits = limits
    self.environment = environment
    self.envFile = envFile
    self.program = program
    self.arguments = arguments
    self.localPort = localPort
    self.mcpPort = mcpPort
    self.workDir = workDir
  }
}

public struct LoadedSecretEnvironment: Equatable, Sendable {
  public var path: String
  public var entries: [EnvironmentEntry]
}

/// Reads an owner-only JSON object of strings. The file must be a regular
/// file inside the scratch directory, with no symlink at the final path and
/// no group or world permissions. The returned path is the realpath.
public func readSecretEnvironmentFile(_ path: String, scratchDir: String) throws -> LoadedSecretEnvironment {
  let scratch = try validatedSandboxPath(scratchDir, role: "The scratch directory")
  let requested = try validatedSandboxPath(path, role: "The environment file")
  guard let scratchRaw = realpath(scratch, nil) else {
    throw SandboxSetupError("The scratch directory \(scratch) does not exist.")
  }
  defer { free(scratchRaw) }
  let scratchPath = String(cString: scratchRaw)
  var info = Darwin.stat()
  guard lstat(requested, &info) == 0 else {
    throw SandboxSetupError("The environment file \(requested) does not exist.")
  }
  if (info.st_mode & S_IFMT) == S_IFLNK {
    throw SandboxSetupError("The environment file must not be a symlink.")
  }
  guard let fileRaw = realpath(requested, nil) else {
    throw SandboxSetupError("The environment file \(requested) does not exist.")
  }
  defer { free(fileRaw) }
  let filePath = String(cString: fileRaw)
  guard isSameOrInside(filePath, scratchPath), filePath != scratchPath else {
    throw SandboxSetupError("The environment file must live inside the scratch directory.")
  }
  guard lstat(filePath, &info) == 0 else {
    throw SandboxSetupError("The environment file \(filePath) does not exist.")
  }
  if (info.st_mode & S_IFMT) != S_IFREG {
    throw SandboxSetupError("The environment file must be a regular file.")
  }
  if (info.st_mode & 0o077) != 0 {
    throw SandboxSetupError("The environment file must be readable only by its owner.")
  }
  if info.st_uid != getuid() {
    throw SandboxSetupError("The environment file must be owned by the current user.")
  }
  let data: Data
  do {
    data = try Data(contentsOf: URL(fileURLWithPath: filePath))
  } catch {
    throw SandboxSetupError("The environment file could not be read.")
  }
  let parsed: Any
  do {
    parsed = try JSONSerialization.jsonObject(with: data)
  } catch {
    throw SandboxSetupError("The environment file must be a JSON object of strings.")
  }
  guard let record = parsed as? [String: String] else {
    throw SandboxSetupError("The environment file must be a JSON object of strings.")
  }
  let entries = try record.keys.sorted().map { key -> EnvironmentEntry in
    guard isEnvironmentKey(key) else {
      throw SandboxSetupError("The environment file key \"\(key)\" is not an upper-case identifier.")
    }
    return EnvironmentEntry(key: key, value: record[key] ?? "")
  }
  return LoadedSecretEnvironment(path: filePath, entries: entries)
}

/// `--env` entries, with the same key from the secret file replacing them.
public func mergeSecretEnvironment(_ environment: [EnvironmentEntry], secrets: [EnvironmentEntry]) -> [EnvironmentEntry] {
  var merged = environment
  for entry in secrets {
    if let index = merged.firstIndex(where: { $0.key == entry.key }) {
      merged[index] = entry
    } else {
      merged.append(entry)
    }
  }
  return merged
}

public enum HelperStage: String, Sendable {
  /// Unconfined monitor: spawns the confined stage, enforces memory and wall
  /// time, forwards termination, reaps stragglers.
  case run
  /// Applies rlimits + the Seatbelt profile to itself, then execs the program.
  case execSandboxed = "exec-sandboxed"
  /// Not a sandbox: runs one program of the runtime directory on a new
  /// pseudo-terminal and relays it to the helper's stdin and stdout, under the
  /// wall-time limit (a CLI sign-in that prints nothing without a terminal).
  case pty
}

public enum HelperCommand: Equatable, Sendable {
  case run(SandboxLaunchRequest)
  case execSandboxed(SandboxLaunchRequest)
  case pty(SandboxLaunchRequest)
}

private func isEnvironmentKey(_ key: String) -> Bool {
  guard let first = key.unicodeScalars.first, first == "_" || ("A" ... "Z").contains(first) else { return false }
  return key.unicodeScalars.allSatisfy { $0 == "_" || ("A" ... "Z").contains($0) || ("0" ... "9").contains($0) }
}

private func positiveInteger(_ raw: String, flag: String) throws -> UInt64 {
  guard let value = UInt64(raw), value > 0 else { throw SandboxSetupError("\(flag) needs a positive integer.") }
  return value
}

/// A TCP port the Claude profile may connect to on loopback.
private func portNumber(_ raw: String, flag: String) throws -> Int {
  guard let value = UInt64(raw), let port = Int(exactly: value), (1...65535).contains(port) else {
    throw SandboxSetupError("\(flag) must be from 1 to 65535.")
  }
  return port
}

/// Parses `<stage> --runtime DIR --scratch DIR [--read-only DIR]... [limits]
/// [--env-file PATH] [--env KEY=VALUE]... -- PROGRAM [ARGS...]`.
public func parseHelperArguments(_ arguments: [String]) throws -> HelperCommand {
  guard let stageName = arguments.first, let stage = HelperStage(rawValue: stageName) else {
    throw SandboxSetupError("Usage: PoutineSandboxHelper run --runtime DIR --scratch DIR [options] -- PROGRAM [ARGS...]")
  }
  var runtime: String?
  var scratch: String?
  var readOnly: [String] = []
  var localPort: Int?
  var mcpPort: Int?
  var workDir: String?
  var limits = SandboxLimits.defaults
  var environment: [EnvironmentEntry] = []
  var envFile: String?
  var index = 1
  func value(_ flag: String) throws -> String {
    guard index + 1 < arguments.count else { throw SandboxSetupError("\(flag) needs a value.") }
    index += 1
    return arguments[index]
  }
  while index < arguments.count, arguments[index] != "--" {
    let flag = arguments[index]
    switch flag {
    case "--runtime": runtime = try value(flag)
    case "--scratch": scratch = try value(flag)
    case "--read-only": try readOnly.append(value(flag))
    case "--local-port": localPort = try portNumber(value(flag), flag: flag)
    case "--mcp-port": mcpPort = try portNumber(value(flag), flag: flag)
    case "--work-dir": workDir = try value(flag)
    case "--cpu-seconds": limits.cpuSeconds = try Int(positiveInteger(value(flag), flag: flag))
    case "--memory-mb": limits.memoryBytes = try positiveInteger(value(flag), flag: flag) * 1024 * 1024
    case "--wall-seconds": limits.wallSeconds = try Int(positiveInteger(value(flag), flag: flag))
    case "--max-processes": limits.maxProcesses = try Int(positiveInteger(value(flag), flag: flag))
    case "--max-file-mb": limits.maxFileBytes = try positiveInteger(value(flag), flag: flag) * 1024 * 1024
    case "--max-open-files": limits.maxOpenFiles = try Int(positiveInteger(value(flag), flag: flag))
    case "--env":
      let pair = try value(flag)
      guard let equals = pair.firstIndex(of: "=") else { throw SandboxSetupError("--env needs KEY=VALUE.") }
      let key = String(pair[..<equals])
      guard isEnvironmentKey(key) else { throw SandboxSetupError("--env key \"\(key)\" is not an upper-case identifier.") }
      environment.append(EnvironmentEntry(key: key, value: String(pair[pair.index(after: equals)...])))
    case "--env-file":
      if envFile != nil { throw SandboxSetupError("--env-file can be passed only once.") }
      envFile = try validatedSandboxPath(try value(flag), role: "The environment file")
    default:
      throw SandboxSetupError("Unknown option \(flag).")
    }
    index += 1
  }
  guard index < arguments.count, arguments[index] == "--", index + 1 < arguments.count else {
    throw SandboxSetupError("Missing `-- PROGRAM` after the options.")
  }
  guard let runtimeDir = runtime, let scratchDir = scratch else {
    throw SandboxSetupError("--runtime and --scratch are required.")
  }
  let program = arguments[index + 1]
  let runtimeRoot = try validatedSandboxPath(runtimeDir, role: "The runtime directory")
  guard isSameOrInside(try validatedSandboxPath(program, role: "The program"), runtimeRoot), program != runtimeRoot else {
    throw SandboxSetupError("The program must live inside the runtime directory.")
  }
  if localPort != nil, workDir == nil {
    throw SandboxSetupError("--local-port requires --work-dir.")
  }
  if mcpPort != nil, localPort == nil {
    throw SandboxSetupError("--mcp-port requires --local-port.")
  }
  let readOnlyPaths = try readOnly.map { try validatedSandboxPath($0, role: "A read-only directory") }
  if let workDir {
    let work = try validatedSandboxPath(workDir, role: "The working directory")
    guard readOnlyPaths.contains(where: { isSameOrInside(work, $0) }) else {
      throw SandboxSetupError("The working directory must be a read-only directory.")
    }
  }
  let request = SandboxLaunchRequest(
    runtimeDir: runtimeDir,
    scratchDir: scratchDir,
    readOnlyDirs: readOnly,
    limits: limits,
    environment: environment,
    program: program,
    arguments: Array(arguments[(index + 2)...]),
    localPort: localPort,
    mcpPort: mcpPort,
    workDir: workDir,
    envFile: envFile
  )
  switch stage {
  case .run: return .run(request)
  case .execSandboxed: return .execSandboxed(request)
  case .pty:
    guard readOnly.isEmpty, localPort == nil, mcpPort == nil, workDir == nil else {
      throw SandboxSetupError("pty takes no --read-only, --local-port, --mcp-port or --work-dir.")
    }
    return .pty(request)
  }
}

/// The inverse of `parseHelperArguments`; the monitor uses it to re-exec
/// itself as the confined stage.
public func encodeHelperArguments(stage: HelperStage, request: SandboxLaunchRequest) -> [String] {
  var arguments = [stage.rawValue, "--runtime", request.runtimeDir, "--scratch", request.scratchDir]
  for dir in request.readOnlyDirs {
    arguments += ["--read-only", dir]
  }
  if let workDir = request.workDir {
    arguments += ["--work-dir", workDir]
  }
  if let localPort = request.localPort {
    arguments += ["--local-port", String(localPort)]
  }
  if let mcpPort = request.mcpPort {
    arguments += ["--mcp-port", String(mcpPort)]
  }
  let mebibyte: UInt64 = 1024 * 1024
  arguments += [
    "--cpu-seconds", String(request.limits.cpuSeconds),
    "--memory-mb", String(max(1, request.limits.memoryBytes / mebibyte)),
    "--wall-seconds", String(request.limits.wallSeconds),
    "--max-processes", String(request.limits.maxProcesses),
    "--max-file-mb", String(max(1, request.limits.maxFileBytes / mebibyte)),
    "--max-open-files", String(request.limits.maxOpenFiles),
  ]
  if let envFile = request.envFile {
    arguments += ["--env-file", envFile]
  }
  for entry in request.environment {
    arguments += ["--env", "\(entry.key)=\(entry.value)"]
  }
  return arguments + ["--", request.program] + request.arguments
}

/// The request with every path the profile names resolved through symlinks.
/// Seatbelt matches resolved paths (`/private/var/...`, never `/var/...`), and the
/// working directory must sit inside a read-only directory, so it is resolved the
/// same way: a vault reached through a symlink otherwise fails that check and the
/// helper exits 125. The program keeps its place inside the resolved runtime.
public func resolvingSymlinks(_ request: SandboxLaunchRequest, _ resolve: (_ path: String, _ role: String) throws -> String) rethrows -> SandboxLaunchRequest {
  var resolved = request
  resolved.runtimeDir = try resolve(request.runtimeDir, "The runtime directory")
  resolved.scratchDir = try resolve(request.scratchDir, "The scratch directory")
  resolved.readOnlyDirs = try request.readOnlyDirs.map { try resolve($0, "The read-only directory") }
  if let workDir = request.workDir { resolved.workDir = try resolve(workDir, "The working directory") }
  if resolved.runtimeDir != request.runtimeDir {
    resolved.program = resolved.runtimeDir + request.program.dropFirst(request.runtimeDir.count)
  }
  return resolved
}
