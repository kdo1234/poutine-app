import Foundation

/// Errors from building a sandbox launch. The helper maps every one of these
/// to `HelperExitCode.setupFailed`: it never runs anything unconfined.
public struct SandboxSetupError: Error, Equatable, CustomStringConvertible {
  public let message: String
  public init(_ message: String) {
    self.message = message
  }

  public var description: String {
    message
  }
}

/// Paths are embedded as SBPL string literals, so anything that could close
/// the literal or smuggle a relative component is refused outright instead of
/// escaped. Callers pass realpaths (Seatbelt matches resolved vnode paths).
func validatedSandboxPath(_ path: String, role: String) throws -> String {
  guard path.hasPrefix("/") else { throw SandboxSetupError("\(role) must be an absolute path.") }
  let forbidden: Set<Character> = ["\"", "\\", "\n", "\r", "\0"]
  guard !path.contains(where: { forbidden.contains($0) }) else {
    throw SandboxSetupError("\(role) contains characters the sandbox profile cannot express.")
  }
  let components = path.split(separator: "/", omittingEmptySubsequences: true)
  guard !components.contains(where: { $0 == ".." || $0 == "." }) else {
    throw SandboxSetupError("\(role) must be a normalized path.")
  }
  // "/" or a top-level directory ("/tmp", "/Users") would grant far too much.
  guard components.count >= 2 else { throw SandboxSetupError("\(role) is too broad to sandbox.") }
  var normalized = path
  while normalized.count > 1, normalized.hasSuffix("/") {
    normalized.removeLast()
  }
  return normalized
}

func isSameOrInside(_ path: String, _ root: String) -> Bool {
  path == root || path.hasPrefix(root + "/")
}

/// Seatbelt regex metacharacters, quoted so a read-only path cannot change the `.git` rule.
private func seatbeltRegexLiteral(_ path: String) -> String {
  var quoted = ""
  for character in path {
    switch character {
    case "^":
      quoted += "[\\^]"
    case "]":
      quoted += "[]]"
    case ".", "$", "*", "+", "?", "(", ")", "[", "{", "}", "|", "\\":
      quoted += "[\(character)]"
    default:
      quoted.append(character)
    }
  }
  return quoted
}

/// Deny any `.git` path component (any case) under one read-only directory.
/// Last matching Seatbelt rule wins, so callers append this after the read allow.
private func gitDirectoryDeny(_ dir: String) -> String {
  let root = seatbeltRegexLiteral(dir)
  return "(deny file-read* (regex #\"^\(root)/(.*[/])?[.][gG][iI][tT](/.*)?$\"))"
}

private struct SandboxProfileParts {
  var lines: [String]
  var gitDenies: [String]
}

private func sandboxProfileLines(runtimeDir: String, scratchDir: String, readOnlyDirs: [String]) throws -> SandboxProfileParts {
  let runtime = try validatedSandboxPath(runtimeDir, role: "The runtime directory")
  let scratch = try validatedSandboxPath(scratchDir, role: "The scratch directory")
  let readOnly = try readOnlyDirs.map { try validatedSandboxPath($0, role: "A read-only directory") }
  if isSameOrInside(scratch, runtime) || isSameOrInside(runtime, scratch) {
    throw SandboxSetupError("The scratch directory must not overlap the runtime directory.")
  }
  for dir in readOnly where isSameOrInside(scratch, dir) {
    throw SandboxSetupError("The scratch directory must not live inside a read-only directory.")
  }
  func literal(_ path: String) -> String {
    "\"\(path)\""
  }
  let ancestors = ([runtime, scratch] + readOnly).map { "(path-ancestors \(literal($0)))" }.joined(separator: " ")
  var lines = [
    "(version 1)",
    "(deny default)",
    "(import \"dyld-support.sb\")",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow process-exec (subpath \(literal(runtime))))",
    "(allow file-read* file-map-executable (subpath \(literal(runtime))))",
  ]
  for dir in readOnly {
    lines.append("(allow file-read* (subpath \(literal(dir))))")
  }
  lines += [
    "(allow file-read* file-write* (subpath \(literal(scratch))))",
    "(allow file-read-metadata \(ancestors))",
    "(allow file-read-metadata (literal \"/etc\") (literal \"/tmp\") (literal \"/var\"))",
    "(allow file-read* (literal \"/\") (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/random\") (literal \"/dev/urandom\"))",
    "(allow file-read* (literal \"/private/etc/localtime\") (subpath \"/usr/share/zoneinfo\") (subpath \"/private/var/db/timezone\"))",
    // ICU's data file: without it number and date formatting throw (Claude Code died "Failed to format a number").
    "(allow file-read* (subpath \"/usr/share/icu\"))",
    // platform.mac_ver() (used by truststore/pydantic-ai at import time).
    "(allow file-read* (literal \"/System/Library/CoreServices/SystemVersion.plist\"))",
    "(allow file-read-data file-write-data (literal \"/dev/null\") (literal \"/dev/zero\") (subpath \"/dev/fd\"))",
    "(allow sysctl-read)",
  ]
  return SandboxProfileParts(lines: lines, gitDenies: readOnly.map(gitDirectoryDeny))
}

func sandboxProfileText(_ lines: [String]) -> String {
  lines.joined(separator: "\n") + "\n"
}

/// Renders the deny-by-default Seatbelt profile for one agent run.
///
/// Grants, and nothing else:
/// - read + map-executable + exec inside the pinned Python runtime
/// - read inside each read-only dir (the sidecar package), except a `.git`
///   path component under that directory
/// - read + write inside the per-run scratch dir
/// - the dyld support rules, `/dev/null`/`/dev/urandom`, zoneinfo, the OS
///   version plist, sysctl reads
/// - fork, and signals / process info only within the same sandbox
///
/// No network operation, no Mach service lookup (so no LaunchServices URL
/// opening, no pasteboard, no XPC), no exec outside the runtime.
public func renderSandboxProfile(runtimeDir: String, scratchDir: String, readOnlyDirs: [String]) throws -> String {
  let parts = try sandboxProfileLines(runtimeDir: runtimeDir, scratchDir: scratchDir, readOnlyDirs: readOnlyDirs)
  return sandboxProfileText(parts.lines + parts.gitDenies)
}

/// Seatbelt profile for the Claude Code CLI (SEC-3).
///
/// Same deny-by-default grants as an agent run (exec only inside the CLI's
/// install directory, read-only vault, write only the scratch directory), plus
/// TCP to loopback on at most two ports: `localPort`, the app's CONNECT proxy,
/// and `mcpPort`, the run's own MCP server (the chat tools). Both listen on the
/// IPv4 loopback address. Seatbelt takes only `*` or the loopback host name as
/// the host of a network address (a numeric address fails to compile, and the
/// helper then exits 125); that name covers both loopback addresses, so the
/// rules use the IPv4-only filters (`tcp4`, `ip4`): a client that dials
/// 127.0.0.1 matches, and [::1] at the same port, where another local process
/// may listen, does not. The profile does not allow
/// `network*` and does not name a remote host: Seatbelt matches addresses, not
/// the DNS name the CLI would look up. It is not network-free. A `.git` path
/// component under a read-only directory is denied after every allow, because
/// the last matching rule wins.
public func renderClaudeSandboxProfile(
  runtimeDir: String, scratchDir: String, readOnlyDirs: [String], localPort: Int, mcpPort: Int? = nil
) throws -> String {
  guard (1...65535).contains(localPort) else { throw SandboxSetupError("The local port is invalid.") }
  if let mcpPort, !(1...65535).contains(mcpPort) { throw SandboxSetupError("The MCP port is invalid.") }
  let parts = try sandboxProfileLines(runtimeDir: runtimeDir, scratchDir: scratchDir, readOnlyDirs: readOnlyDirs)
  var lines = parts.lines
  for port in [localPort, mcpPort].compactMap({ $0 }) {
    lines.append("(allow network-outbound (remote tcp4 \"localhost:\(port)\"))")
    lines.append("(allow network-outbound (remote ip4 \"localhost:\(port)\"))")
  }
  lines.append(contentsOf: parts.gitDenies)
  return sandboxProfileText(lines)
}
