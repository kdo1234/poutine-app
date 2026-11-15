@testable import PoutineSandboxHelperCore
import Darwin
import Foundation
import XCTest

final class SandboxProfileTests: XCTestCase {
  private let runtime = "/private/tmp/profile/sandbox-runtime/py313"
  private let scratch = "/private/tmp/poutine-agent-run-1"
  private let agent = "/Applications/Poutine.app/Contents/Resources/sandbox"

  func testProfileDeniesByDefaultAndGrantsOnlyTheDeclaredPaths() throws {
    let profile = try renderSandboxProfile(runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: [agent])
    XCTAssertTrue(profile.contains("(deny default)"))
    XCTAssertTrue(profile.contains("(allow file-read* file-write* (subpath \"\(scratch)\"))"))
    XCTAssertTrue(profile.contains("(allow process-exec (subpath \"\(runtime)\"))"))
    XCTAssertTrue(profile.contains("(allow file-read* file-map-executable (subpath \"\(runtime)\"))"))
    XCTAssertTrue(profile.contains("(allow file-read* (subpath \"\(agent)\"))"))
    XCTAssertTrue(profile.contains("(allow file-read* (literal \"/System/Library/CoreServices/SystemVersion.plist\"))"))
    // Read-only dirs are never writable and nothing grants network, mach
    // services (LaunchServices URL opening), or exec outside the runtime.
    XCTAssertFalse(profile.contains("file-write* (subpath \"\(agent)\")"))
    XCTAssertFalse(profile.contains("network"))
    XCTAssertFalse(profile.contains("mach-lookup"))
    XCTAssertFalse(profile.contains("system.sb"))
  }

  func testProfileRejectsPathsThatCouldEscapeTheProfileLanguage() {
    for bad in ["relative/dir", "/tmp/with\"quote", "/tmp/back\\slash", "/tmp/new\nline", "/tmp/../etc", "/", "/tmp"] {
      XCTAssertThrowsError(try renderSandboxProfile(runtimeDir: runtime, scratchDir: bad, readOnlyDirs: []), bad)
    }
    XCTAssertThrowsError(try renderSandboxProfile(runtimeDir: "/tmp/x/../y", scratchDir: scratch, readOnlyDirs: []))
    XCTAssertThrowsError(try renderSandboxProfile(runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: ["rel"]))
  }

  func testClaudeProfileAllowsOnlyTheProxyAndMcpPorts() throws {
    let profile = try renderClaudeSandboxProfile(runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: [agent], localPort: 43123, mcpPort: 43124)
    XCTAssertTrue(profile.contains("(deny default)"))
    XCTAssertTrue(profile.contains("(allow process-exec (subpath \"\(runtime)\"))"))
    XCTAssertTrue(profile.contains("(allow file-read* (subpath \"\(agent)\"))"))
    XCTAssertTrue(profile.contains("(allow file-read* file-write* (subpath \"\(scratch)\"))"))
    XCTAssertTrue(profile.contains("(allow network-outbound (remote tcp4 \"localhost:43123\"))"))
    XCTAssertTrue(profile.contains("(allow network-outbound (remote ip4 \"localhost:43123\"))"))
    XCTAssertEqual(profile.split(separator: "\n").filter { $0.contains("network") }, [
      "(allow network-outbound (remote tcp4 \"localhost:43123\"))",
      "(allow network-outbound (remote ip4 \"localhost:43123\"))",
      "(allow network-outbound (remote tcp4 \"localhost:43124\"))",
      "(allow network-outbound (remote ip4 \"localhost:43124\"))",
    ])
    let proxyOnly = try renderClaudeSandboxProfile(runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: [agent], localPort: 43123)
    XCTAssertEqual(proxyOnly.split(separator: "\n").filter { $0.contains("network") }.count, 2)
    let deny = "(deny file-read* (regex #\"^/Applications/Poutine[.]app/Contents/Resources/sandbox/(.*[/])?[.][gG][iI][tT](/.*)?$\"))"
    let allow = try XCTUnwrap(profile.range(of: "(allow file-read* (subpath \"\(agent)\"))"))
    let network = try XCTUnwrap(profile.range(of: "(allow network-outbound (remote ip4 \"localhost:43124\"))"))
    let denied = try XCTUnwrap(profile.range(of: deny))
    XCTAssertLessThan(allow.upperBound, denied.lowerBound)
    XCTAssertLessThan(network.upperBound, denied.lowerBound)
    let dotted = try renderClaudeSandboxProfile(runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: ["/private/tmp/a+b.c/vault"], localPort: 43123)
    XCTAssertTrue(dotted.contains("(deny file-read* (regex #\"^/private/tmp/a[+]b[.]c/vault/(.*[/])?[.][gG][iI][tT](/.*)?$\"))"))
    XCTAssertFalse(profile.contains("(allow network*"))
    XCTAssertFalse(profile.contains("(allow network)"))
    XCTAssertFalse(profile.contains("mach-lookup"))
    XCTAssertThrowsError(try renderClaudeSandboxProfile(runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: [agent], localPort: 0))
    for bad in [0, -1, 65536] {
      XCTAssertThrowsError(try renderClaudeSandboxProfile(runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: [agent], localPort: 43123, mcpPort: bad), "\(bad)")
    }
  }

  /// Under the applied Claude profile a program dials the numeric IPv4 loopback
  /// address, as the CLI does for the proxy and the MCP URL. The `localhost`
  /// rules match it: the MCP port connects when it is allowed, and neither it
  /// nor any other listening loopback port connects when it is not.
  func testClaudeProfileConnectsToTheMcpPortOnlyWhenAllowed() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-profile-net-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let runtime = root.appendingPathComponent("rt", isDirectory: true)
    let scratch = root.appendingPathComponent("scratch", isDirectory: true)
    let vault = root.appendingPathComponent("vault", isDirectory: true)
    for dir in [runtime, scratch, vault] { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
    let source = root.appendingPathComponent("dial.c")
    let dialer = runtime.appendingPathComponent("dial")
    try """
    #include <arpa/inet.h>
    #include <netinet/in.h>
    #include <stdlib.h>
    #include <sys/socket.h>
    #include <unistd.h>
    int main(int argc, char **argv) {
      if (argc < 2) return 2;
      int v6 = argc > 2 && argv[2][0] == '6';
      int fd = socket(v6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0);
      if (fd < 0) return 3;
      int connected;
      if (v6) {
        struct sockaddr_in6 addr = {0};
        addr.sin6_family = AF_INET6;
        addr.sin6_port = htons((unsigned short)atoi(argv[1]));
        addr.sin6_addr = in6addr_loopback;
        connected = connect(fd, (struct sockaddr *)&addr, sizeof addr);
      } else {
        struct sockaddr_in addr = {0};
        addr.sin_family = AF_INET;
        addr.sin_port = htons((unsigned short)atoi(argv[1]));
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        connected = connect(fd, (struct sockaddr *)&addr, sizeof addr);
      }
      close(fd);
      return connected == 0 ? 0 : 1;
    }
    """.write(to: source, atomically: true, encoding: .utf8)
    let compiled = try runTool("/usr/bin/cc", ["-o", dialer.path, source.path])
    XCTAssertEqual(compiled.status, 0, compiled.stderr)
    let signed = try runTool("/usr/bin/codesign", ["-s", "-", "--force", dialer.path])
    XCTAssertEqual(signed.status, 0, signed.stderr)
    let proxy = try LoopbackListener()
    let mcp = try LoopbackListener()
    let other = try LoopbackListener()
    defer { [proxy, mcp, other].forEach { $0.close() } }

    // Another local process on the IPv6 loopback address at the proxy's port number.
    let otherOnIPv6 = try LoopbackListener(ipv6Port: proxy.port)
    defer { otherOnIPv6.close() }

    func dial(_ port: Int, mcpPort: Int?, ipv6: Bool = false) throws -> Int32 {
      let profile = try renderClaudeSandboxProfile(
        runtimeDir: resolvedPath(runtime), scratchDir: resolvedPath(scratch), readOnlyDirs: [resolvedPath(vault)],
        localPort: proxy.port, mcpPort: mcpPort
      )
      let profileFile = root.appendingPathComponent("profile-\(UUID().uuidString).sb")
      try profile.write(to: profileFile, atomically: true, encoding: .utf8)
      let run = try runTool("/usr/bin/sandbox-exec", ["-f", profileFile.path, resolvedPath(dialer), String(port)] + (ipv6 ? ["6"] : []))
      return run.status
    }
    XCTAssertEqual(try dial(proxy.port, mcpPort: mcp.port), 0)
    XCTAssertEqual(try dial(mcp.port, mcpPort: mcp.port), 0)
    XCTAssertEqual(try dial(other.port, mcpPort: mcp.port), 1)
    XCTAssertEqual(try dial(mcp.port, mcpPort: nil), 1)
    XCTAssertEqual(try runTool(resolvedPath(dialer), [String(other.port)]).status, 0, "unsandboxed, the other port listens")
    // The allowed ports are IPv4 loopback ports: the same port number on [::1] is another process's.
    XCTAssertEqual(try dial(proxy.port, mcpPort: mcp.port, ipv6: true), 1)
    XCTAssertEqual(try runTool(resolvedPath(dialer), [String(proxy.port), "6"]).status, 0, "unsandboxed, [::1] at the proxy's port listens")
  }

  /// The whole Claude profile, its loopback proxy allow included, compiles in
  /// `sandbox-exec` (a `127.0.0.1` host does not, and every Claude Code run
  /// exited 125), and it hides `.git` under the vault.
  func testClaudeProfileGitConfigIsNotReadable() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-profile-git-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let runtime = root.appendingPathComponent("rt", isDirectory: true)
    let scratch = root.appendingPathComponent("scratch", isDirectory: true)
    let vault = root.appendingPathComponent("vault", isDirectory: true)
    let gitConfig = vault.appendingPathComponent(".git", isDirectory: true).appendingPathComponent("config")
    let note = vault.appendingPathComponent("notes", isDirectory: true).appendingPathComponent("a.md")
    let gitignore = vault.appendingPathComponent(".gitignore")
    let nestedGit = vault.appendingPathComponent("sub", isDirectory: true).appendingPathComponent(".GIT", isDirectory: true).appendingPathComponent("config")
    try FileManager.default.createDirectory(at: runtime, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: gitConfig.deletingLastPathComponent(), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: note.deletingLastPathComponent(), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: nestedGit.deletingLastPathComponent(), withIntermediateDirectories: true)
    let canary = "canary-token-not-for-claude"
    try canary.write(to: gitConfig, atomically: true, encoding: .utf8)
    try "visible-note\n".write(to: note, atomically: true, encoding: .utf8)
    try "gitignore-ok\n".write(to: gitignore, atomically: true, encoding: .utf8)
    try "nested-canary\n".write(to: nestedGit, atomically: true, encoding: .utf8)
    XCTAssertEqual(try String(contentsOf: gitConfig, encoding: .utf8), canary)

    let resolved = resolvedPath
    let runtimePath = resolved(runtime)
    let profile = try renderClaudeSandboxProfile(runtimeDir: runtimePath, scratchDir: resolved(scratch), readOnlyDirs: [resolved(vault)], localPort: 43123)
    let applied = profile
    XCTAssertTrue(applied.contains("[.][gG][iI][tT]"))
    XCTAssertTrue(applied.contains("network-outbound"))
    let source = root.appendingPathComponent("reader.c")
    let reader = runtime.appendingPathComponent("reader")
    try """
    #include <stdio.h>
    int main(int argc, char **argv) {
      if (argc < 2) return 2;
      FILE *f = fopen(argv[1], "r");
      if (!f) return 1;
      char buf[128];
      size_t n = fread(buf, 1, sizeof buf - 1, f);
      buf[n] = 0;
      fputs(buf, stdout);
      return 0;
    }
    """.write(to: source, atomically: true, encoding: .utf8)
    let compiled = try runTool("/usr/bin/cc", ["-o", reader.path, source.path])
    XCTAssertEqual(compiled.status, 0, compiled.stderr)
    let signed = try runTool("/usr/bin/codesign", ["-s", "-", "--force", reader.path])
    XCTAssertEqual(signed.status, 0, signed.stderr)
    let profileFile = root.appendingPathComponent("profile.sb")
    try applied.write(to: profileFile, atomically: true, encoding: .utf8)
    let readerPath = resolved(reader)

    let noteRead = try runTool("/usr/bin/sandbox-exec", ["-f", profileFile.path, readerPath, resolved(note)])
    XCTAssertEqual(noteRead.status, 0, noteRead.stderr)
    XCTAssertTrue(noteRead.stdout.contains("visible-note"))
    let ignore = try runTool("/usr/bin/sandbox-exec", ["-f", profileFile.path, readerPath, resolved(gitignore)])
    XCTAssertEqual(ignore.status, 0, ignore.stderr)
    XCTAssertTrue(ignore.stdout.contains("gitignore-ok"))
    let git = try runTool("/usr/bin/sandbox-exec", ["-f", profileFile.path, readerPath, resolved(gitConfig)])
    XCTAssertNotEqual(git.status, 0)
    XCTAssertFalse(git.stdout.contains(canary))
    XCTAssertFalse(git.stderr.contains(canary))
    // ICU's data file: number formatting in the Claude Code CLI throws without it.
    let icuData = try XCTUnwrap(try FileManager.default.contentsOfDirectory(atPath: "/usr/share/icu").first { $0.hasSuffix(".dat") })
    let icu = try runTool("/usr/bin/sandbox-exec", ["-f", profileFile.path, readerPath, "/usr/share/icu/" + icuData])
    XCTAssertEqual(icu.status, 0, icu.stderr)
    let nested = try runTool("/usr/bin/sandbox-exec", ["-f", profileFile.path, readerPath, resolved(nestedGit)])
    XCTAssertNotEqual(nested.status, 0)
    XCTAssertFalse(nested.stdout.contains("nested-canary"))
  }

  /// A vault reached through a symlink (the temporary directory is `/var/...`,
  /// really `/private/var/...`) still has its working directory inside the
  /// resolved read-only directory, so the confined stage accepts it.
  func testResolvingSymlinksKeepsTheWorkingDirectoryInsideTheVault() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-resolve-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let vault = root.appendingPathComponent("vault", isDirectory: true)
    let runtime = root.appendingPathComponent("rt", isDirectory: true)
    let scratch = root.appendingPathComponent("scratch", isDirectory: true)
    for dir in [vault, runtime, scratch] { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
    let linkedVault = root.appendingPathComponent("linked-vault")
    try FileManager.default.createSymbolicLink(at: linkedVault, withDestinationURL: vault)
    let request = SandboxLaunchRequest(
      runtimeDir: runtime.path, scratchDir: scratch.path, readOnlyDirs: [vault.path],
      limits: .defaults, environment: [], program: runtime.path + "/bin/claude", arguments: [],
      localPort: 43123, workDir: linkedVault.path)
    func realPath(_ path: String, _ role: String) throws -> String {
      guard let raw = realpath(path, nil) else { throw SandboxSetupError("\(role) \(path) does not exist.") }
      defer { free(raw) }
      return String(cString: raw)
    }
    let resolved = try resolvingSymlinks(request, realPath)
    let resolvedVault = try XCTUnwrap(resolved.readOnlyDirs.first)
    XCTAssertEqual(resolved.workDir, resolvedVault)
    XCTAssertTrue(resolvedVault.hasPrefix("/private/"), resolvedVault)
    XCTAssertEqual(resolved.program, resolved.runtimeDir + "/bin/claude")
    XCTAssertNoThrow(try parseHelperArguments(encodeHelperArguments(stage: .execSandboxed, request: resolved)))
  }

  // URL.resolvingSymlinksInPath strips the /private prefix that Seatbelt matches.
  private func resolvedPath(_ url: URL) -> String {
    url.path.withCString { pointer in
      guard let raw = realpath(pointer, nil) else { return url.path }
      defer { free(raw) }
      return String(cString: raw)
    }
  }

  private func runTool(_ program: String, _ arguments: [String]) throws -> (status: Int32, stdout: String, stderr: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: program)
    process.arguments = arguments
    let out = Pipe()
    let err = Pipe()
    process.standardOutput = out
    process.standardError = err
    try process.run()
    process.waitUntilExit()
    let stdout = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    let stderr = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    return (process.terminationStatus, stdout, stderr)
  }

  func testScratchMayNotOverlapTheRuntime() {
    XCTAssertThrowsError(try renderSandboxProfile(runtimeDir: runtime, scratchDir: runtime + "/scratch", readOnlyDirs: []))
    XCTAssertThrowsError(try renderSandboxProfile(runtimeDir: scratch + "/rt", scratchDir: scratch, readOnlyDirs: []))
  }
}

/// A TCP socket listening on the IPv4 loopback address on a free port.
private final class LoopbackListener {
  let port: Int
  private let descriptor: Int32

  init() throws {
    let descriptor = socket(AF_INET, SOCK_STREAM, 0)
    guard descriptor >= 0 else { throw SandboxSetupError("socket failed") }
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = in_addr_t(INADDR_LOOPBACK).bigEndian
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafeMutablePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(descriptor, $0, length) == 0 && getsockname(descriptor, $0, &length) == 0 }
    }
    guard bound, listen(descriptor, 8) == 0 else {
      Darwin.close(descriptor)
      throw SandboxSetupError("listen failed")
    }
    self.descriptor = descriptor
    port = Int(UInt16(bigEndian: address.sin_port))
  }

  /// A listener on the IPv6 loopback address only (`IPV6_V6ONLY`), at `ipv6Port`.
  init(ipv6Port: Int) throws {
    let descriptor = socket(AF_INET6, SOCK_STREAM, 0)
    guard descriptor >= 0 else { throw SandboxSetupError("socket failed") }
    var only: Int32 = 1
    setsockopt(descriptor, IPPROTO_IPV6, IPV6_V6ONLY, &only, socklen_t(MemoryLayout<Int32>.size))
    var address = sockaddr_in6()
    address.sin6_family = sa_family_t(AF_INET6)
    address.sin6_addr = in6addr_loopback
    address.sin6_port = UInt16(ipv6Port).bigEndian
    let bound = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in6>.size)) == 0 }
    }
    guard bound, listen(descriptor, 8) == 0 else {
      Darwin.close(descriptor)
      throw SandboxSetupError("listen failed")
    }
    self.descriptor = descriptor
    port = ipv6Port
  }

  func close() {
    Darwin.close(descriptor)
  }
}

final class HelperArgumentsTests: XCTestCase {
  private func request() -> SandboxLaunchRequest {
    SandboxLaunchRequest(
      runtimeDir: "/private/tmp/rt/python",
      scratchDir: "/private/tmp/run-abc",
      readOnlyDirs: ["/private/tmp/agent"],
      limits: SandboxLimits(cpuSeconds: 30, memoryBytes: 256 * 1024 * 1024, wallSeconds: 60, maxProcesses: 16, maxFileBytes: 1024 * 1024, maxOpenFiles: 128),
      environment: [EnvironmentEntry(key: "HOME", value: "/private/tmp/run-abc"), EnvironmentEntry(key: "POUTINE_BRIDGE_FD", value: "3")],
      program: "/private/tmp/rt/python/bin/python3",
      arguments: ["-m", "poutine_sandbox_agent"]
    )
  }

  func testRunArgumentsRoundTrip() throws {
    let original = request()
    let parsed = try parseHelperArguments(encodeHelperArguments(stage: .run, request: original))
    XCTAssertEqual(parsed, .run(original))
    let staged = try parseHelperArguments(encodeHelperArguments(stage: .execSandboxed, request: original))
    XCTAssertEqual(staged, .execSandboxed(original))
  }

  func testDefaultsApplyWhenLimitsAreOmitted() throws {
    let parsed = try parseHelperArguments([
      "run", "--runtime", "/private/tmp/rt/python", "--scratch", "/private/tmp/run-abc",
      "--", "/private/tmp/rt/python/bin/python3",
    ])
    guard case let .run(request) = parsed else { return XCTFail("expected run") }
    XCTAssertEqual(request.limits, SandboxLimits.defaults)
    XCTAssertEqual(request.environment, [])
    XCTAssertEqual(request.arguments, [])
  }

  func testClaudeArgumentsRoundTrip() throws {
    var original = request()
    original.localPort = 43123
    original.workDir = "/private/tmp/agent"
    let parsed = try parseHelperArguments(encodeHelperArguments(stage: .run, request: original))
    XCTAssertEqual(parsed, .run(original))
    original.mcpPort = 43124
    let withMcp = encodeHelperArguments(stage: .execSandboxed, request: original)
    XCTAssertEqual(try parseHelperArguments(withMcp), .execSandboxed(original))
    XCTAssertTrue(withMcp.contains("--mcp-port"))
    let claude = ["run", "--runtime", "/private/tmp/rt/python", "--scratch", "/private/tmp/run-abc", "--read-only", "/private/tmp/agent", "--work-dir", "/private/tmp/agent"]
    for bad in ["0", "65536", "-1", "abc", "4.5"] {
      XCTAssertThrowsError(try parseHelperArguments(claude + ["--local-port", "43123", "--mcp-port", bad, "--", "/private/tmp/rt/python/bin/python3"]), bad)
    }
    XCTAssertThrowsError(try parseHelperArguments(claude + ["--mcp-port", "43124", "--", "/private/tmp/rt/python/bin/python3"]))
    XCTAssertThrowsError(try parseHelperArguments([
      "run", "--runtime", "/private/tmp/rt/python", "--scratch", "/private/tmp/run-abc",
      "--local-port", "43123", "--", "/private/tmp/rt/python/bin/python3",
    ]))
    XCTAssertThrowsError(try parseHelperArguments([
      "run", "--runtime", "/private/tmp/rt/python", "--scratch", "/private/tmp/run-abc",
      "--local-port", "43123", "--work-dir", "/private/tmp/run-abc",
      "--", "/private/tmp/rt/python/bin/python3",
    ]))
  }

  func testRejectsProgramsOutsideTheRuntime() {
    XCTAssertThrowsError(try parseHelperArguments([
      "run", "--runtime", "/private/tmp/rt/python", "--scratch", "/private/tmp/run-abc", "--", "/bin/sh",
    ]))
    XCTAssertThrowsError(try parseHelperArguments([
      "run", "--runtime", "/private/tmp/rt/python", "--scratch", "/private/tmp/run-abc", "--", "/private/tmp/rt/python-evil/bin/x",
    ]))
  }

  func testRejectsMalformedInvocations() {
    let base = ["--runtime", "/private/tmp/rt/python", "--scratch", "/private/tmp/run-abc"]
    XCTAssertThrowsError(try parseHelperArguments(["bogus"] + base + ["--", "/private/tmp/rt/python/bin/python3"]))
    XCTAssertThrowsError(try parseHelperArguments(["run"] + base + ["/private/tmp/rt/python/bin/python3"]))
    XCTAssertThrowsError(try parseHelperArguments(["run"] + base + ["--env", "lower=1", "--", "/private/tmp/rt/python/bin/python3"]))
    XCTAssertThrowsError(try parseHelperArguments(["run"] + base + ["--env", "NOEQUALS", "--", "/private/tmp/rt/python/bin/python3"]))
    XCTAssertThrowsError(try parseHelperArguments(["run"] + base + ["--cpu-seconds", "0", "--", "/private/tmp/rt/python/bin/python3"]))
    XCTAssertThrowsError(try parseHelperArguments(["run"] + base + ["--memory-mb", "abc", "--", "/private/tmp/rt/python/bin/python3"]))
    XCTAssertThrowsError(try parseHelperArguments(["run", "--scratch", "/private/tmp/run-abc", "--", "/private/tmp/rt/python/bin/python3"]))
  }

  func testSecretEnvironmentFileRoundTripsOffArgvAndLoadsForTheChild() throws {
    let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-secret-env-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: scratch) }
    let file = scratch.appendingPathComponent("secret-env.json")
    let body = #"{"ANTHROPIC_API_KEY":"anthropic-secret-value","AWS_SECRET_ACCESS_KEY":"aws-secret-value"}"#
    try Data(body.utf8).write(to: file)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    var original = request()
    original.scratchDir = scratch.path
    original.envFile = file.path
    original.environment = [EnvironmentEntry(key: "HOME", value: scratch.path)]
    let encoded = encodeHelperArguments(stage: .execSandboxed, request: original)
    XCTAssertFalse(encoded.contains { $0.contains("anthropic-secret-value") || $0.contains("aws-secret-value") })
    XCTAssertTrue(encoded.contains("--env-file"))
    let parsed = try parseHelperArguments(encoded)
    guard case let .execSandboxed(decoded) = parsed else { return XCTFail("expected exec") }
    XCTAssertEqual(decoded.envFile, try validatedSandboxPath(file.path, role: "The environment file"))
    let loaded = try readSecretEnvironmentFile(file.path, scratchDir: scratch.path)
    let merged = mergeSecretEnvironment(decoded.environment, secrets: loaded.entries)
    XCTAssertTrue(merged.contains(EnvironmentEntry(key: "ANTHROPIC_API_KEY", value: "anthropic-secret-value")))
    XCTAssertTrue(merged.contains(EnvironmentEntry(key: "AWS_SECRET_ACCESS_KEY", value: "aws-secret-value")))
    XCTAssertTrue(merged.contains(EnvironmentEntry(key: "HOME", value: scratch.path)))
    let outside = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-secret-outside-\(UUID().uuidString)")
    try Data(body.utf8).write(to: outside)
    defer { try? FileManager.default.removeItem(at: outside) }
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: outside.path)
    XCTAssertThrowsError(try readSecretEnvironmentFile(outside.path, scratchDir: scratch.path))
    try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path)
    XCTAssertThrowsError(try readSecretEnvironmentFile(file.path, scratchDir: scratch.path))
  }
}

final class ExitStatusTests: XCTestCase {
  func testLimitExitCodesAreStableForTheBroker() {
    XCTAssertEqual(HelperExitCode.setupFailed.rawValue, 125)
    XCTAssertEqual(HelperExitCode.memoryLimit.rawValue, 121)
    XCTAssertEqual(HelperExitCode.wallTimeLimit.rawValue, 122)
    XCTAssertEqual(HelperExitCode.cpuLimit.rawValue, 123)
  }
}
