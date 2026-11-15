import Darwin
import Synchronization
import Foundation
import PoutineChaosTestSupport
import PoutineCapture
import PoutineJSHostJSC
import PoutineSyncCore

// Chaos worker (PoutineCaptureTests/CaptureKill9ChaosTests): one app launch that
// processes the capture outbox into a vault and commits it — the production
// CaptureProcessor + CaptureDirectoryVaultWriter, with a git-CLI publisher that
// keeps the CaptureVaultPublishing contract (commit the dirty tree, a no-op when
// clean) — and SIGKILLs itself at checkpoint `killAt`: no defer, no flush, a kill -9.
//
//   PoutineCaptureChaosWorker <outbox dir> <vault dir> <killAt> <trace file>

let arguments = CommandLine.arguments
guard arguments.count == 5, let killAt = Int(arguments[3]) else {
  FileHandle.standardError.write(Data("usage: PoutineCaptureChaosWorker <outbox> <vault> <killAt> <trace>\n".utf8))
  exit(2)
}
VaultIdentity.installRuntime(JSCBundleRuntime.factory)
let outboxURL = URL(fileURLWithPath: arguments[1], isDirectory: true)
let vaultURL = URL(fileURLWithPath: arguments[2], isDirectory: true)
let traceURL = URL(fileURLWithPath: arguments[4])

final class Checkpoints: Sendable {
  let killAt: Int
  let trace: URL

  private struct State {
    var count = 0
  }
  private let state = Mutex(State())
  init(killAt: Int, trace: URL) {
    self.killAt = killAt
    self.trace = trace
  }

  func hit(_ step: String) {
    let reached = state.withLock { s -> Int in
      s.count += 1
      return s.count
    }
    if let handle = try? FileHandle(forWritingTo: trace) {
      handle.seekToEndOfFile()
      handle.write(Data("\(reached) \(step)\n".utf8))
      try? handle.close()
    }
    if reached == killAt {
      // Darwin delivers a self-sent SIGKILL asynchronously: kill() can return and this
      // thread run on (under load, into the next file write) before the process is torn
      // down. Park it so the kill lands exactly at this checkpoint.
      kill(getpid(), SIGKILL)
      while true { pause() }
    }
  }
}

let checkpoints = Checkpoints(killAt: killAt, trace: traceURL)

/// The production directory writer, killed at a checkpoint around each file it writes.
let killingWriter = CaptureDirectoryVaultWriter(root: vaultURL, referrers: { _ in [] }) { step in
  switch step {
  case .willWrite(let path): checkpoints.hit("write \(path)")
  case .staged(let path): checkpoints.hit("staged \(path)")
  case .didWrite(let path): checkpoints.hit("wrote \(path)")
  case .willRemove(let path): checkpoints.hit("delete \(path)")
  }
}

struct NoTranscriber: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String { "transcript of \(audioURL.lastPathComponent)" }
}

@discardableResult
func git(_ args: [String], in root: URL) -> (status: Int32, output: String) {
  let result = runTestProcess(["git", "-c", "user.name=Poutine iPhone", "-c", "user.email=iphone@poutine.local"] + args, in: root)
  return (result.status, result.out)
}

/// Like MobileVaultCommits.commitLocalChanges: commit the whole dirty tree, a no-op when clean.
struct GitPublisher: CaptureVaultPublishing {
  let root: URL
  func publish(_ publication: CaptureVaultPublication) async throws {
    checkpoints.hit("publish \(publication.captureId)")
    if git(["status", "--porcelain"], in: root).output.isEmpty { return }
    guard git(["add", "-A"], in: root).status == 0 else { throw CocoaError(.fileWriteUnknown) }
    checkpoints.hit("staged \(publication.captureId)")
    guard git(["commit", "-q", "-m", "save: ios capture \(publication.captureId)"], in: root).status == 0 else { throw CocoaError(.fileWriteUnknown) }
    checkpoints.hit("committed \(publication.captureId)")
  }
}

let processor = CaptureProcessor(
  outbox: CaptureOutbox(directory: outboxURL),
  transcriber: NoTranscriber(),
  vault: { killingWriter },
  publisher: GitPublisher(root: vaultURL)
)
checkpoints.hit("launched")
let report = await processor.processOutstanding()
checkpoints.hit("processed")
FileHandle.standardOutput.write(Data("saved \(report.saved.count) published \(report.published.count) failed \(report.failed.count) publishFailed \(report.publishFailed.count)\n".utf8))
exit(0)
