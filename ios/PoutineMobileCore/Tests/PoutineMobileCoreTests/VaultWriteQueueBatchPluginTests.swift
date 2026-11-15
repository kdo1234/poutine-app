import Foundation
import Testing
@testable import PoutineMobileCore

// `PoutineVault.fileBatch`'s ops (STORE-9, SEC-1): the renderer's delete operation sends a
// manifest write and moves, one queue job, whole or nothing (R11).

private func temporaryVault() throws -> URL {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-batch-plugin-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  return root
}

private func put(_ root: URL, _ path: String, _ text: String) throws {
  let url = root.appendingPathComponent(path)
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  try text.write(to: url, atomically: true, encoding: .utf8)
}

private func exists(_ root: URL, _ path: String) -> Bool {
  FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path)
}

@Test func fromPluginAcceptsTheThreeShapes() throws {
  #expect(try VaultBatchOperation.fromPlugin(["type": "write", "path": "a.md", "content": "x"]) == .write(path: "a.md", text: "x", precondition: .none))
  #expect(try VaultBatchOperation.fromPlugin(["type": "write", "path": "a.md", "content": "x", "createOnly": true]) == .write(path: "a.md", text: "x", precondition: .createOnly))
  #expect(try VaultBatchOperation.fromPlugin(["type": "move", "from": "a", "to": "b"]) == .move(from: "a", to: "b"))
  #expect(try VaultBatchOperation.fromPlugin(["type": "delete", "path": "a.md"]) == .delete(path: "a.md"))
}

@Test func fromPluginRefusesAnyOtherOp() {
  let bad: [[String: Any]] = [
    ["type": "writeBinary", "path": "a", "content": "x"],
    ["type": "write", "path": "a"],
    ["type": "move", "from": "a"],
    ["type": "delete"],
    ["type": "unknown", "path": "a"],
    [:],
  ]
  for raw in bad {
    #expect(throws: VaultWriteQueueError.invalidBatchOp) { try VaultBatchOperation.fromPlugin(raw) }
  }
}

@Test func batchMovesAFolderIntoTheTrashAndAFailureBringsItBack() async throws {
  let root = try temporaryVault()
  defer { try? FileManager.default.removeItem(at: root) }
  try put(root, "report/a.toml", "a")
  try put(root, "report/b.toml", "b")
  let queue = VaultWriteQueue.forVault(root)
  await #expect(throws: (any Error).self) {
    try await queue.perform(.batch, source: .localNative) { session in
      try VaultBatchOperation.apply([
        .move(from: "report", to: "hold/op/moved/report"),
        .move(from: "report/missing.toml", to: "hold/op/moved/missing.toml"),
      ], in: session)
    }
  }
  #expect(exists(root, "report/a.toml"))
  #expect(exists(root, "report/b.toml"))
  #expect(!exists(root, "hold/op/moved/report"))
}

@Test func batchThatRefusesCreateOnlyReportsItsIndex() async throws {
  let root = try temporaryVault()
  defer { try? FileManager.default.removeItem(at: root) }
  try put(root, "hold/op/manifest.json", "old")
  let queue = VaultWriteQueue.forVault(root)
  let result = try await queue.perform(.batch, source: .localNative) { session in
    try VaultBatchOperation.apply([.write(path: "hold/op/manifest.json", text: "m", precondition: .createOnly)], in: session)
  }
  guard case .refused(let failedOp, let outcome) = result, case .exists = outcome else {
    Issue.record("expected a refused create-only write, got \(result)")
    return
  }
  #expect(failedOp == 0)
  #expect(try String(contentsOf: root.appendingPathComponent("hold/op/manifest.json"), encoding: .utf8) == "old")
}
