import Foundation
import Synchronization

/// What a test's tool launch (git, a worker) returned: its exit status and trimmed output.
public struct TestProcessResult: Sendable {
  public let status: Int32
  public let out: String
  public let err: String
}

/// Holds the stderr bytes the reader thread collects.
private final class PipeBytes: Sendable {
  private let storage = Mutex(Data())
  var data: Data {
    get { storage.withLock { $0 } }
    set { storage.withLock { $0 = newValue } }
  }
}

/// Runs `arguments` through /usr/bin/env in `directory` and waits for it. The test helpers'
/// one launch path (the Swift packages share no test target, so this library product is it).
///
/// A launch that fails (the directory is gone: a background sync still running after its test
/// deleted the vault) returns status -1 with the reason in `err`. Reading the pipes of a task that
/// never launched blocks forever, and reading its `terminationStatus` raises an uncaught
/// NSException that aborts the whole test process (signal 6). Stderr is read on its own thread so
/// a chatty tool never fills one pipe while the caller waits on the other.
public func runTestProcess(
  _ arguments: [String],
  in directory: URL? = nil,
  environment: [String: String]? = nil
) -> TestProcessResult {
  let process = Process()
  #if os(Windows)
  process.executableURL = programOnPath(arguments.first ?? "")
  process.arguments = Array(arguments.dropFirst())
  #else
  process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
  process.arguments = arguments
  #endif
  process.currentDirectoryURL = directory
  if let environment { process.environment = environment }
  let outPipe = Pipe()
  let errPipe = Pipe()
  process.standardOutput = outPipe
  process.standardError = errPipe
  do {
    try process.run()
  } catch {
    return TestProcessResult(status: -1, out: "", err: "\(arguments.first ?? "process") did not launch: \(error)")
  }
  let errBytes = PipeBytes()
  let errRead = DispatchGroup()
  errRead.enter()
  DispatchQueue.global().async {
    errBytes.data = errPipe.fileHandleForReading.readDataToEndOfFile()
    errRead.leave()
  }
  let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
  errRead.wait()
  process.waitUntilExit()
  return TestProcessResult(
    status: process.terminationStatus,
    out: String(decoding: outData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines),
    err: String(decoding: errBytes.data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
  )
}

#if os(Windows)
/// `name`.exe in the first PATH folder that has it (Windows has no `/usr/bin/env`); a name found
/// nowhere gives a URL whose launch fails and names it.
private func programOnPath(_ name: String) -> URL {
  let environment = ProcessInfo.processInfo.environment
  let searchPath = environment.first { $0.key.uppercased() == "PATH" }?.value ?? ""
  for folder in searchPath.split(separator: ";") {
    let candidate = URL(fileURLWithPath: String(folder)).appendingPathComponent("\(name).exe")
    if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
  }
  return URL(fileURLWithPath: "\(name).exe")
}
#endif
