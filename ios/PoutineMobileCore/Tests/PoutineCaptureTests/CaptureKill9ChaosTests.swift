import Darwin
import Foundation
import PoutineChaosTestSupport
import Testing
@testable import PoutineCapture

// Chaos (docs/testing-strategy.md "Chaos and fault-injection tests"): capture
// processing — outbox → vault files → commit — killed with SIGKILL at seeded
// checkpoints of a real process (PoutineCaptureChaosWorker), relaunched until a
// launch completes. Then: the outbox is drained (every capture saved and
// published), every capture is exactly its planned files — no duplicate task,
// nothing lost, no torn file — and all of it is committed, with no empty commits
// and no index.lock left behind.
//
// Seeds: fixed ones in `swift test`; POUTINE_CHAOS_DEEP=1 adds POUTINE_CHAOS_SEEDS
// (default 20) fresh ones; POUTINE_CHAOS_SEED=<n> replays one.

private struct ChaosRandom {
  private var state: UInt64
  init(seed: UInt64) { state = seed }
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }

  mutating func int(_ range: ClosedRange<Int>) -> Int { range.lowerBound + Int(next() % UInt64(range.count)) }
  mutating func chance(_ probability: Double) -> Bool { Double(next() >> 11) / Double(1 << 53) < probability }
}

private func chaosSeeds(_ fixed: [UInt64]) -> [UInt64] {
  let env = ProcessInfo.processInfo.environment
  if let replay = env["POUTINE_CHAOS_SEED"].flatMap(UInt64.init) { return [replay] }
  guard env["POUTINE_CHAOS_DEEP"] == "1" else { return fixed }
  return fixed + (0 ..< (env["POUTINE_CHAOS_SEEDS"].flatMap(Int.init) ?? 20)).map { _ in UInt64.random(in: 1 ... UInt64(UInt32.max)) }
}

/// The worker is built next to the test bundle (Swift Testing's runner may not list
/// the bundle in Bundle.allBundles, so its path argument, the bundle holding this
/// code, and the package's own build folder are tried too; `swift test
/// --scratch-path`, which the commit gate uses, builds outside that folder).
private var workerBinary: URL? {
  let bundleDirs = (Bundle.allBundles.map(\.bundlePath) + CommandLine.arguments + [loadedImagePath()].compactMap(\.self))
    .compactMap(enclosingTestBundle)
    .map { URL(fileURLWithPath: $0).deletingLastPathComponent() }
  let packageRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  let buildDirs = ["out/Products/Debug", "debug", "out/Products/Release", "release"].map { packageRoot.appendingPathComponent(".build/\($0)") }
  return (bundleDirs + buildDirs)
    .map { $0.appendingPathComponent("PoutineCaptureChaosWorker") }
    .first { FileManager.default.isExecutableFile(atPath: $0.path) }
}

/// The file this test code was loaded from (inside its .xctest bundle).
private func loadedImagePath() -> String? {
  var info = Dl_info()
  guard dladdr(#dsohandle, &info) != 0, let name = info.dli_fname else { return nil }
  return String(cString: name)
}

/// The .xctest bundle that `path` is, or is inside.
private func enclosingTestBundle(_ path: String) -> String? {
  var url = URL(fileURLWithPath: path)
  while url.path != "/" {
    if url.pathExtension == "xctest" { return url.path }
    url.deleteLastPathComponent()
  }
  return nil
}

@discardableResult
private func git(_ args: [String], in root: URL) -> String {
  runTestProcess(["git", "-c", "user.name=Seed", "-c", "user.email=seed@poutine.local"] + args, in: root).out
}

/// One launch of the worker; true when it was killed.
private func launch(_ binary: URL, outbox: URL, vault: URL, killAt: Int, trace: URL) throws -> Bool {
  let process = Process()
  process.executableURL = binary
  process.arguments = [outbox.path, vault.path, String(killAt), trace.path]
  process.standardOutput = FileHandle.nullDevice
  process.standardError = FileHandle.nullDevice
  try process.run()
  let deadline = Date().addingTimeInterval(60)
  while process.isRunning, Date() < deadline { usleep(20000) }
  if process.isRunning {
    kill(process.processIdentifier, SIGKILL)
    Issue.record("the capture worker hung (killAt \(killAt))")
  }
  process.waitUntilExit()
  return process.terminationReason == .uncaughtSignal
}

private func vaultFiles(_ root: URL) -> [String] {
  let rootPath = root.resolvingSymlinksInPath().path + "/"
  return (FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)?.allObjects as? [URL] ?? [])
    .filter { !$0.hasDirectoryPath }
    .map { $0.resolvingSymlinksInPath().path.replacingOccurrences(of: rootPath, with: "") }
    .filter { !$0.hasPrefix(".git/") }
    .sorted()
}

@Test(.timeLimit(.minutes(10)))
func captureProcessingKilledAtSeededPointsDrainsTheOutboxOnceWithNothingLost() throws {
  installTomlFieldRuntimeForTests()
  guard let binary = workerBinary else {
    Issue.record("PoutineCaptureChaosWorker was not built next to the test bundle")
    return
  }
  for seed in chaosSeeds([1, 2, 3, 4]) {
    var random = ChaosRandom(seed: seed)
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("capture-chaos-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let outboxDir = tmp.appendingPathComponent("outbox")
    let vault = tmp.appendingPathComponent("vault")
    try FileManager.default.createDirectory(at: vault.appendingPathComponent(".poutine"), withIntermediateDirectories: true)
    try ".poutine/\n".write(to: vault.appendingPathComponent(".gitignore"), atomically: true, encoding: .utf8)
    git(["init", "-q", "-b", "main"], in: vault)
    git(["add", "-A"], in: vault)
    git(["commit", "-q", "-m", "seed"], in: vault)

    let outbox = CaptureOutbox(directory: outboxDir)
    var captures: [CaptureItem] = []
    for index in 0 ..< random.int(2 ... 6) {
      let target: CaptureTarget = random.chance(0.7) ? .task : .note
      let attachments = random.chance(0.3) ? [CaptureAttachmentInput(data: Data(repeating: UInt8(index), count: 4096), originalName: "photo\(index).jpg", mimeType: "image/jpeg")] : []
      captures.append(try outbox.add(CaptureItem(id: "chaos-\(seed)-\(index)", source: "in_app", target: target, text: "Capture \(index) of seed \(seed). Details follow."), attachments: attachments))
    }
    let trace = tmp.appendingPathComponent("trace.log")
    FileManager.default.createFile(atPath: trace.path, contents: nil)
    var launches: [String] = []
    // Killed launches at seeded checkpoints, then launches without a kill until one completes.
    for _ in 0 ..< random.int(1 ... 4) {
      let killAt = random.int(1 ... 40)
      let killed = try launch(binary, outbox: outboxDir, vault: vault, killAt: killAt, trace: trace)
      launches.append("killAt \(killAt)\(killed ? "" : " (finished first)")")
    }
    _ = try launch(binary, outbox: outboxDir, vault: vault, killAt: Int.max, trace: trace)
    let context = "capture.kill9 seed \(seed) (replay: POUTINE_CHAOS_SEED=\(seed)): \(launches.joined(separator: ", "))"

    // The outbox is drained: every capture saved once and published.
    let reloaded = CaptureOutbox(directory: outboxDir)
    #expect(reloaded.outstandingItems().isEmpty, "\(context): outstanding captures")
    for capture in captures {
      let item = reloaded.item(id: capture.id)
      #expect(item?.state == .saved, "\(context): \(capture.id) not saved")
      #expect(item?.saved?.publishedAt != nil, "\(context): \(capture.id) not published")
    }
    // Exactly the planned files: one task/note per capture, no duplicates, no leftovers.
    var planned = Set<String>()
    for capture in captures {
      let saved = try #require(reloaded.item(id: capture.id))
      let plan = try CaptureObjectFiles.plan(for: saved) { reloaded.attachmentURL(captureId: saved.id, attachment: $0) }
      for file in plan.files {
        planned.insert(file.relativePath)
        if case .text(let text) = file.content, !file.onlyIfMissing {
          let onDisk = try String(contentsOf: vault.appendingPathComponent(file.relativePath), encoding: .utf8)
          #expect(onDisk == text, "\(context): \(file.relativePath) differs from its plan (torn or stale)")
        }
      }
    }
    #expect(vaultFiles(vault) == (planned.union([".gitignore"])).sorted(), "\(context): vault files")
    // All of it committed, no empty commits, no index.lock.
    #expect(git(["status", "--porcelain"], in: vault).isEmpty, "\(context): uncommitted vault files")
    #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent(".git/index.lock").path), "\(context): index.lock left behind")
    for commit in git(["rev-list", "main"], in: vault).split(separator: "\n").dropLast() {
      #expect(!git(["diff-tree", "--no-commit-id", "-r", "--name-only", "\(commit)^", String(commit)], in: vault).isEmpty, "\(context): empty commit \(commit)")
    }
    #expect(!git(["fsck", "--no-dangling"], in: vault).lowercased().contains("error"), "\(context): fsck")
  }
}
