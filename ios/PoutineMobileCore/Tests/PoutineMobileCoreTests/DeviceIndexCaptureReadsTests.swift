import Foundation
import Testing
@testable import PoutineMobileCore

// The device index reads native quick capture makes, through the owner's registered
// operations (READ-1, READ-6): the Share sheet's project choices per destination vault
// (APP-5: from the owner, not from whichever window ran last) and Make note's referrer check
// (READ-2: unknown is nil).

private struct CaptureIndexFixture {
  let folder: URL
  let root: URL
  let owner: DeviceIndexOwner

  static func make() async throws -> CaptureIndexFixture {
    let base = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-owner-capture-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    let folder = URL(fileURLWithPath: DeviceIndexOwner.canonical(base.path), isDirectory: true)
    let root = folder.appendingPathComponent("vault", isDirectory: true)
    let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: root, repoId: "vault_capture_reads", deviceId: "iphone_capture_reads", deviceName: "iPhone")
    _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: "vault_capture_reads", deviceId: "iphone_capture_reads")
    try "format: poutine.settings.v1\nvaultId: vault_capture_reads\ncreatedAt: \"2026-09-01T00:00:00.000Z\"\nname: Test\nsystemPrompt: \"\"\n"
      .write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    let rootPath = DeviceIndexOwner.canonical(root.path)
    let owner = DeviceIndexOwner(environment: DeviceIndexOwnerEnvironment(
      engine: .init(folder: folder.appendingPathComponent("index"), runtime: PoutineMobileJSRuntime.factory),
      isVaultRoot: { $0 == rootPath }
    ))
    owner.observeWriteQueues()
    return CaptureIndexFixture(folder: folder, root: URL(fileURLWithPath: rootPath, isDirectory: true), owner: owner)
  }

  func write(_ files: [(path: String, text: String)]) async throws {
    _ = await owner.vaultReady(root: root.path)
    try await VaultWriteQueue.forVault(root).batch(files.map { .write(path: $0.path, text: $0.text) }, source: .localNative)
    _ = await owner.indexed(root: root.path)
  }
}

private func project(_ id: String, _ name: String, archived: Bool = false) -> (path: String, text: String) {
  ("project/\(id).toml", "format = \"poutine.project.v1\"\nid = \"\(id)\"\ncreatedAt = \"2026-01-01T00:00:00.000Z\"\nupdatedAt = \"2026-01-01T00:00:00.000Z\"\nname = \"\(name)\"\npinned = false\narchived = \(archived)\n")
}

@Test func shareSheetProjectChoicesComeFromTheVaultsIndex() async throws {
  let fixture = try await CaptureIndexFixture.make()
  defer { try? FileManager.default.removeItem(at: fixture.folder) }
  try await fixture.write([project("project_zoo", "Zoo trip"), project("project_attic", "Attic"), project("project_old", "Old", archived: true)])

  let choices = await fixture.owner.captureProjectChoices(root: fixture.root.path, client: "capture-test")

  #expect(choices?.map(\.id) == ["project_attic", "project_inbox", "project_zoo"], "active projects (the bootstrap's Inbox too), by name")
  #expect(await fixture.owner.captureProjectChoices(root: "/not/an/open/vault", client: "capture-test") == nil, "unknown, never another vault's")
}

@Test func referrerIdsComeFromTheIndexAndUnknownIsNil() async throws {
  let fixture = try await CaptureIndexFixture.make()
  defer { try? FileManager.default.removeItem(at: fixture.folder) }
  try await fixture.write([
    ("task/task_cap.toml", "format = \"poutine.task.v1\"\nid = \"task_cap\"\ncreatedAt = \"2026-01-01T00:00:00.000Z\"\nupdatedAt = \"2026-01-01T00:00:00.000Z\"\nname = \"Call\"\nstatus = \"new\"\n"),
    ("task/task_child.toml", "format = \"poutine.task.v1\"\nid = \"task_child\"\ncreatedAt = \"2026-01-01T00:00:00.000Z\"\nupdatedAt = \"2026-01-01T00:00:00.000Z\"\nname = \"Child\"\nstatus = \"new\"\nparentTaskId = \"task_cap\"\n"),
  ])

  #expect(await fixture.owner.referrerIds(of: ["task_cap"], root: fixture.root.path, client: "capture-test") == ["task_child"])
  #expect(await fixture.owner.referrerIds(of: ["task_cap"], root: "/not/an/open/vault", client: "capture-test") == nil)
}
