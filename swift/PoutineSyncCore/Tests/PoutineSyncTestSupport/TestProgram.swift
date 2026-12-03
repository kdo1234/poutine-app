import Foundation

/// How a test starts a program that stays alive beside other tests. On Linux, `Process` closes the
/// descriptors that were open when it listed them, so a pipe another thread opens during the start is
/// inherited, and its reader never sees it end while this program runs: the test run hangs. A shell
/// closes every pipe above the three standard streams, then becomes the program. It keeps the socket
/// `Process` hands the child to learn that it exited.
public func longLivedTestProgram(_ program: (url: URL, arguments: [String])) -> (url: URL, arguments: [String]) {
  #if os(Linux)
  let closeInherited = #"for entry in /proc/$$/fd/*; do n=${entry##*/}; if (( n > 2 )) && [[ -p $entry ]]; then eval "exec $n>&-"; fi; done; exec "$0" "$@""#
  return (URL(fileURLWithPath: "/bin/bash"), ["-c", closeInherited, program.url.path] + program.arguments)
  #else
  return program
  #endif
}

/// A process that stays alive until the test ends it: another live process on every system.
public func startSleepingProcess() throws -> Process {
  let process = Process()
  let node = longLivedTestProgram(testProgram("node", ["-e", "setTimeout(() => {}, 120000)"]))
  process.executableURL = node.url
  process.arguments = node.arguments
  try process.run()
  return process
}

/// The id of a process that has already exited.
public func exitedProcessId() throws -> Int32 {
  let process = Process()
  let node = testProgram("node", ["-e", ""])
  process.executableURL = node.url
  process.arguments = node.arguments
  try process.run()
  process.waitUntilExit()
  return process.processIdentifier
}

/// How a test starts a program that is on PATH, by name. macOS and Linux go through `/usr/bin/env`;
/// Windows has none, so the `.exe` is found on PATH here.
public func testProgram(_ name: String, _ arguments: [String]) -> (url: URL, arguments: [String]) {
  #if os(Windows)
  if name.contains("/") || name.contains("\\") { return (URL(fileURLWithPath: name), arguments) }
  let environment = ProcessInfo.processInfo.environment
  let searchPath = environment.first { $0.key.uppercased() == "PATH" }?.value ?? ""
  for folder in searchPath.split(separator: ";") {
    let candidate = URL(fileURLWithPath: String(folder)).appendingPathComponent("\(name).exe")
    if FileManager.default.fileExists(atPath: candidate.path) { return (candidate, arguments) }
  }
  // The launch fails and names the program.
  return (URL(fileURLWithPath: "\(name).exe"), arguments)
  #else
  return (URL(fileURLWithPath: "/usr/bin/env"), [name] + arguments)
  #endif
}
