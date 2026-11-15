@testable import PoutineSandboxHelperCore
import Darwin
import Foundation
import XCTest

final class PseudoTerminalTests: XCTestCase {
  private var root = ""
  private var runtime = ""
  private var scratch = ""

  override func setUpWithError() throws {
    let base = try XCTUnwrap(realpath(NSTemporaryDirectory(), nil))
    defer { free(base) }
    root = String(cString: base) + "/poutine-pty-\(UUID().uuidString)"
    runtime = root + "/runtime"
    scratch = root + "/scratch"
    try FileManager.default.createDirectory(atPath: runtime, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(atPath: scratch, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(atPath: root)
  }

  /// The tests' symlink resolver; the helper passes its own `realPath`.
  private func resolve(_ path: String, _ role: String) throws -> String {
    guard FileManager.default.fileExists(atPath: path) else { throw SandboxSetupError("\(role) \(path) does not exist.") }
    return URL(fileURLWithPath: path).resolvingSymlinksInPath().path
  }

  /// A shell script inside the temp runtime directory (a copied system binary is killed for its signature).
  private func runtimeProgram(_ name: String, _ body: String) throws -> String {
    let path = runtime + "/" + name
    try "#!/bin/sh\n\(body)\n".write(toFile: path, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: path)
    return path
  }

  private func request(_ program: String, _ arguments: [String], wallSeconds: Int = 20) -> SandboxLaunchRequest {
    var limits = SandboxLimits.defaults
    limits.wallSeconds = wallSeconds
    return SandboxLaunchRequest(
      runtimeDir: runtime, scratchDir: scratch, readOnlyDirs: [], limits: limits,
      environment: [], program: program, arguments: arguments
    )
  }

  /// Runs `program` on a relay's terminal (as the helper's `pty` stage does) with `input` written to its stdin
  /// pipe, then closed, and returns the exit status and every output byte.
  private func run(_ program: String, input: String = "") throws -> (Int32, String) {
    let stdin = Pipe()
    let stdout = Pipe()
    stdin.fileHandleForWriting.write(Data(input.utf8))
    try stdin.fileHandleForWriting.close()
    let relay = try PseudoTerminalRelay(input: stdin.fileHandleForReading.fileDescriptor, output: stdout.fileHandleForWriting.fileDescriptor)
    let terminal = try XCTUnwrap(FileHandle(forUpdatingAtPath: relay.terminalPath))
    let process = Process()
    process.executableURL = URL(fileURLWithPath: try pseudoTerminalProgram(request(program, []), resolve: resolve))
    process.standardInput = terminal
    process.standardOutput = terminal
    process.standardError = terminal
    try process.run()
    try terminal.close()
    relay.closeTerminalSide()
    let deadline = Date().addingTimeInterval(20)
    while process.isRunning, Date() < deadline {
      relay.step(timeoutMilliseconds: 50)
    }
    relay.drain()
    try stdout.fileHandleForWriting.close()
    let bytes = stdout.fileHandleForReading.readDataToEndOfFile()
    return (process.terminationStatus, String(decoding: bytes, as: UTF8.self))
  }

  func testTheProgramRunsOnAWideTerminal() throws {
    let (status, output) = try run(try runtimeProgram("size", "exec /bin/stty size"))
    XCTAssertEqual(status, 0)
    XCTAssertTrue(output.contains("\(pseudoTerminalRows) \(pseudoTerminalColumns)"), output)
  }

  func testInputReachesTheProgramThroughTheTerminal() throws {
    // The terminal echoes the line, cat prints it back, and ^D ends cat's input.
    let (status, output) = try run(try runtimeProgram("cat", "exec /bin/cat"), input: "hello poutine\n\u{04}")
    XCTAssertEqual(status, 0)
    XCTAssertEqual(output.components(separatedBy: "hello poutine").count - 1, 2, output)
  }

  func testAProgramOutsideTheRuntimeIsRefused() throws {
    XCTAssertThrowsError(try parseHelperArguments(["pty", "--runtime", runtime, "--scratch", scratch, "--", "/bin/cat"]))
    XCTAssertThrowsError(try pseudoTerminalProgram(request("/bin/cat", []), resolve: resolve))
    // A symlink inside the runtime that leads out of it is refused after it is resolved.
    let link = runtime + "/cat"
    try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: "/bin/cat")
    XCTAssertNoThrow(try parseHelperArguments(["pty", "--runtime", runtime, "--scratch", scratch, "--", link]))
    XCTAssertThrowsError(try pseudoTerminalProgram(request(link, []), resolve: resolve))
  }

  func testThePtyStageTakesNoSandboxFlags() throws {
    let program = try runtimeProgram("cat", "exec /bin/cat")
    let parsed = try parseHelperArguments(["pty", "--runtime", runtime, "--scratch", scratch, "--wall-seconds", "60", "--", program, "-u"])
    XCTAssertEqual(parsed, .pty(request(program, ["-u"], wallSeconds: 60)))
    for extra in [["--read-only", scratch], ["--work-dir", scratch], ["--local-port", "4000"], ["--mcp-port", "4001"]] {
      XCTAssertThrowsError(try parseHelperArguments(["pty", "--runtime", runtime, "--scratch", scratch] + extra + ["--", program]), "\(extra)")
    }
  }
}
