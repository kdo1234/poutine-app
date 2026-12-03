import Foundation
import PoutineSyncCore

// Plain git CLI fixtures and the do-nothing sync collaborators shared by the real-repository tests of both packages: the CLI only lays down and inspects the on-disk repository.

@discardableResult
public func runGit(_ args: [String], cwd: URL, environment: [String: String] = [:]) -> (status: Int32, out: String, err: String) {
  let process = Process()
  let git = testProgram("git", args)
  process.executableURL = git.url
  process.arguments = git.arguments
  process.currentDirectoryURL = cwd
  var env = ProcessInfo.processInfo.environment
  env["GIT_AUTHOR_NAME"] = "Poutine Test"; env["GIT_AUTHOR_EMAIL"] = "test@poutine.app"
  env["GIT_COMMITTER_NAME"] = "Poutine Test"; env["GIT_COMMITTER_EMAIL"] = "test@poutine.app"
  env.merge(environment) { _, new in new }
  process.environment = env
  let outPipe = Pipe(); let errPipe = Pipe()
  process.standardOutput = outPipe; process.standardError = errPipe
  // A launch that fails (the cwd is gone: a stopped engine's background sync can still
  // read refs after its test deleted the vault) must return a failure: reading
  // terminationStatus of a task that never launched raises an uncaught NSException that
  // aborts the whole test process (signal 6).
  do { try process.run() } catch { return (-1, "", "git did not launch: \(error)") }
  let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
  let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
  process.waitUntilExit()
  return (process.terminationStatus,
          String(decoding: outData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines),
          String(decoding: errData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
}

public struct EmptyDraftState: DraftStateProvider {
  public init() {}
  public func ensureNoUnsavedDraftsOrCommitThem() async throws {}
}

public actor SilentStatusSink: SyncStatusSink {
  public init() {}
  public func emit(_ status: SyncStatus) async {}
}
