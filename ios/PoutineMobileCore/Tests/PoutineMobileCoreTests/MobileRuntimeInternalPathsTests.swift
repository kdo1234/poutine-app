import Foundation
import Testing
@testable import PoutineMobileCore
import PoutineSyncCore

// The native vault watcher reported every runtime-diagnostics append as a vault change;
// the renderer logged each one as another diagnostic — an endless write→event→write loop
// that kept the iOS app from ever going idle (XCUITests hung waiting for idle).

@Test func runtimeDiagnosticsFilesAreRuntimeInternal() {
  for path in [
    ".poutine/diagnostics/runtime-debug.jsonl",
    ".poutine/diagnostics/runtime-debug-tail.jsonl",
    "/.poutine/diagnostics/last-action.json",
    "PoutineVault/.poutine/diagnostics/runtime-debug.jsonl",
  ] {
    #expect(MobileRuntimeInternalPaths.isRuntimeInternal(path), "\(path)")
    #expect(!MobileRuntimeInternalPaths.reportsVaultChange(path), "\(path)")
  }
}

@Test func instanceLockAndUsageLogAreRuntimeInternal() {
  for path in [".poutine/instance-owner.json", ".poutine/logs/usage.jsonl"] {
    #expect(MobileRuntimeInternalPaths.isRuntimeInternal(path), "\(path)")
  }
}

@Test func runtimeInternalPathsFoldBackslashesAndKeepATrailingSlash() {
  #expect(MobileRuntimeInternalPaths.isRuntimeInternal(".poutine\\diagnostics\\runtime-debug.jsonl"))
  #expect(MobileRuntimeInternalPaths.isRuntimeInternal("C:\\vault\\.poutine\\instance-owner.json"))
  #expect(MobileRuntimeInternalPaths.isRuntimeInternal(".poutine/diagnostics/"))
  #expect(!MobileRuntimeInternalPaths.isRuntimeInternal(".poutine/instance-owner.json/"))
  #expect(!MobileRuntimeInternalPaths.isRuntimeInternal(".poutine/diagnostics"))
}

@Test func vaultContentStillReportsChanges() {
  for path in ["task/task_a.toml", "note/diagnostics.md", "settings/settings.yaml", ".poutine/tracker-mirror/state.json", "poutine/diagnostics/x.jsonl"] {
    #expect(!MobileRuntimeInternalPaths.isRuntimeInternal(path), "\(path)")
    #expect(MobileRuntimeInternalPaths.reportsVaultChange(path), "\(path)")
  }
}

// PV7 on iOS: the runtime debug log never rotated, so it grew without bound (1.1 GB in a UI-test
// simulator vault) and Export Debug Log read it whole into the web view, which crashed WebContent.
@Test func theRuntimeDebugLogRotatesIntoOneOlderFileBeforeAnAppend() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("runtime-log-rotation-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: root) }
  let live = ".poutine/diagnostics/runtime-debug.jsonl"
  let previous = root.appendingPathComponent(".poutine/diagnostics/runtime-debug.1.jsonl")
  try MobileRuntimeInternalPaths.append("{\"n\":1}\n", to: live, in: root, runtimeDebugLogMaxBytes: 16)
  try MobileRuntimeInternalPaths.append("{\"n\":2}\n", to: live, in: root, runtimeDebugLogMaxBytes: 16)
  #expect(!FileManager.default.fileExists(atPath: previous.path))
  // 16 bytes reached: the next append starts a new live file and keeps the full one as .1.
  try MobileRuntimeInternalPaths.append("{\"n\":3}\n", to: live, in: root, runtimeDebugLogMaxBytes: 16)
  #expect(try String(contentsOf: previous, encoding: .utf8) == "{\"n\":1}\n{\"n\":2}\n")
  #expect(try String(contentsOf: root.appendingPathComponent(live), encoding: .utf8) == "{\"n\":3}\n")
  // Only the one older file is kept; another path never rotates.
  try MobileRuntimeInternalPaths.append("{\"n\":4}\n{\"n\":5}\n", to: live, in: root, runtimeDebugLogMaxBytes: 16)
  try MobileRuntimeInternalPaths.append("{\"n\":6}\n", to: live, in: root, runtimeDebugLogMaxBytes: 16)
  #expect(try String(contentsOf: previous, encoding: .utf8) == "{\"n\":3}\n{\"n\":4}\n{\"n\":5}\n")
  try MobileRuntimeInternalPaths.append(String(repeating: "x", count: 40), to: ".poutine/logs/usage.jsonl", in: root, runtimeDebugLogMaxBytes: 16)
  try MobileRuntimeInternalPaths.append("y", to: ".poutine/logs/usage.jsonl", in: root, runtimeDebugLogMaxBytes: 16)
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent(".poutine/logs/usage.1.jsonl").path))
}

// S37: rotation removed runtime-debug.1.jsonl and then moved the live file, so a crash between
// the two dropped the one older file. It is one rename now: a rotation that fails at the rename
// leaves both files whole, and the older file is present while the rename runs.
@Test func aFailedRotationKeepsTheOlderRuntimeDebugLog() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("runtime-log-rotation-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: root) }
  let live = try VaultPathContainment.resolve(MobileRuntimeInternalPaths.runtimeDebugLogRelativePath, in: root)
  let previous = try VaultPathContainment.resolve(MobileRuntimeInternalPaths.runtimeDebugLogPreviousRelativePath, in: root)
  try FileManager.default.createDirectory(at: live.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("{\"older\":1}\n".utf8).write(to: previous)
  try Data("{\"live\":1}\n{\"live\":2}\n".utf8).write(to: live)
  var olderAtRename: String?
  #expect(throws: CocoaError.self) {
    try MobileRuntimeInternalPaths.rotateRuntimeDebugLogIfDue(live, previous: previous, maxBytes: 16) { _, _ in
      olderAtRename = try? String(contentsOf: previous, encoding: .utf8)
      return false
    }
  }
  #expect(olderAtRename == "{\"older\":1}\n")
  #expect(try String(contentsOf: previous, encoding: .utf8) == "{\"older\":1}\n")
  #expect(try String(contentsOf: live, encoding: .utf8) == "{\"live\":1}\n{\"live\":2}\n")
  // The real rename replaces the older file with the full live file in that one step.
  try MobileRuntimeInternalPaths.rotateRuntimeDebugLogIfDue(live, previous: previous, maxBytes: 16)
  #expect(try String(contentsOf: previous, encoding: .utf8) == "{\"live\":1}\n{\"live\":2}\n")
  #expect(!FileManager.default.fileExists(atPath: live.path))
}

// shared/contracts/runtime-debug-log/policy.json is the one source of the log's numbers and file
// names: the desktop imports it, iOS mirrors it in MobileRuntimeInternalPaths and VaultFileTail.
private let sharedRuntimeDebugLogDirectory = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineMobileCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/runtime-debug-log")

private struct RuntimeDebugLogPolicy: Decodable {
  let livePath: String
  let previousPath: String
  let rotateAtBytes: Int

  static func load() throws -> RuntimeDebugLogPolicy {
    try JSONDecoder().decode(RuntimeDebugLogPolicy.self, from: Data(contentsOf: sharedRuntimeDebugLogDirectory.appendingPathComponent("policy.json")))
  }
}

/// The tail-read test vectors, kept in tail-cases.json apart from the policy the iOS index bundle carries.
private struct RuntimeDebugLogTailCases: Decodable {
  struct TailCase: Decodable {
    let name: String
    let text: String
    let maxBytes: Int
    let content: String
    let truncated: Bool
  }

  let tailCases: [TailCase]

  static func load() throws -> RuntimeDebugLogTailCases {
    try JSONDecoder().decode(RuntimeDebugLogTailCases.self, from: Data(contentsOf: sharedRuntimeDebugLogDirectory.appendingPathComponent("tail-cases.json")))
  }
}

@Test func theRuntimeDebugLogNumbersAndNamesAreTheSharedContracts() throws {
  let policy = try RuntimeDebugLogPolicy.load()
  #expect(MobileRuntimeInternalPaths.runtimeDebugLogRelativePath == policy.livePath)
  #expect(MobileRuntimeInternalPaths.runtimeDebugLogPreviousRelativePath == policy.previousPath)
  #expect(MobileRuntimeInternalPaths.runtimeDebugLogMaxBytes == policy.rotateAtBytes)
}

@Test(arguments: try RuntimeDebugLogTailCases.load().tailCases.map(\.name))
func aBoundedReadTakesTheNewestWholeLines(name: String) throws {
  let tailCase = try #require(try RuntimeDebugLogTailCases.load().tailCases.first { $0.name == name })
  let file = FileManager.default.temporaryDirectory.appendingPathComponent("file-tail-\(UUID().uuidString).jsonl")
  defer { try? FileManager.default.removeItem(at: file) }
  try Data(tailCase.text.utf8).write(to: file)
  #expect(try VaultFileTail.read(file, maxBytes: tailCase.maxBytes) == VaultFileTail.Tail(content: tailCase.content, truncated: tailCase.truncated))
}

@Test func aBoundedReadOfAMissingFileRejectsAsMissing() {
  let missing = FileManager.default.temporaryDirectory.appendingPathComponent("file-tail-missing-\(UUID().uuidString).jsonl")
  #expect { try VaultFileTail.read(missing, maxBytes: 4) } throws: { VaultMissingFile.matches($0) }
}
