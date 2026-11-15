import Foundation
import Testing
@testable import PoutineMobileCore

// A capture for a mounted (non-primary) Capture vault processed with no web view (a Watch
// handoff, an intent that does not open the app, a share while Poutine was killed) used to
// land in the primary vault: the registry only knew the vaults a web view had mounted, and
// `resolveRoot(...) ?? primary` rerouted silently. The locator mounts the vault natively with
// the registry's trust rules, keeps captures pending (with the reason) when it can't, and
// falls back to the primary only for a vault gone from this device, saying so.

private struct Fixture {
  let container: URL
  let primary: URL
  let registry: MountedVaultRegistry<String>

  init() throws {
    container = FileManager.default.temporaryDirectory.appendingPathComponent("capture-locator-\(UUID().uuidString)", isDirectory: true).resolvingSymlinksInPath()
    primary = container.appendingPathComponent("Primary", isDirectory: true)
    try Self.makeVault(primary)
    registry = MountedVaultRegistry<String>(allowedContainers: [container])
  }

  static func makeVault(_ root: URL) throws {
    try FileManager.default.createDirectory(at: root.appendingPathComponent(".poutine"), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: test\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
  }

  func resolve(_ wanted: String?, name: String? = "Work") async -> CaptureVaultLocator.Resolution {
    let registry = registry
    let primary = primary
    return await CaptureVaultLocator.resolve(
      wanted: wanted,
      name: name,
      primary: primary,
      mounted: { root in registry.context(for: root) == nil ? nil : try? registry.resolveRoot(root, primary: primary) },
      mount: { root in try registry.mount(path: root, primary: primary, claimant: "capture") { _ in "mounted" }.url },
      currentRoot: { root in FileManager.default.fileExists(atPath: root) ? URL(fileURLWithPath: root, isDirectory: true) : nil },
      isBootstrapped: { FileManager.default.fileExists(atPath: $0.appendingPathComponent(".poutine").path) }
    )
  }
}

@Test func aCaptureVaultNoWebViewMountedIsMountedNativelyNotReroutedToThePrimary() async throws {
  let fixture = try Fixture()
  defer { try? FileManager.default.removeItem(at: fixture.container) }
  let work = fixture.container.appendingPathComponent("Work", isDirectory: true)
  try Fixture.makeVault(work)
  #expect(fixture.registry.context(for: work.path) == nil, "launched in the background: nothing mounted it")

  let resolution = await fixture.resolve(work.path)

  #expect(resolution == .vault(work, notice: nil))
  #expect(fixture.registry.context(for: work.path) != nil, "mounted, so the device index takes the vault too (isIndexedVaultRoot)")
}

@Test func aCaptureVaultThatCantBeMountedNowKeepsCapturesPendingWithTheReason() async throws {
  let fixture = try Fixture()
  defer { try? FileManager.default.removeItem(at: fixture.container) }
  // A picked folder outside the container whose grant was not restored: the registry refuses it.
  let outside = FileManager.default.temporaryDirectory.appendingPathComponent("capture-locator-outside-\(UUID().uuidString)", isDirectory: true).resolvingSymlinksInPath()
  try Fixture.makeVault(outside)
  defer { try? FileManager.default.removeItem(at: outside) }

  let resolution = await fixture.resolve(outside.path)

  guard case .waiting(let reason) = resolution else {
    Issue.record("expected the captures to wait, got \(resolution)")
    return
  }
  #expect(reason.contains("“Work”"))
}

@Test func onlyACaptureVaultGoneFromTheDeviceFallsBackToThePrimaryAndSaysSo() async throws {
  let fixture = try Fixture()
  defer { try? FileManager.default.removeItem(at: fixture.container) }
  let removed = fixture.container.appendingPathComponent("Removed", isDirectory: true)

  let resolution = await fixture.resolve(removed.path, name: "Old project")

  guard case .vault(let root, let notice?) = resolution else {
    Issue.record("expected a visible fallback, got \(resolution)")
    return
  }
  #expect(root == fixture.primary)
  #expect(notice.contains("“Old project” is no longer on this device"))
}

@Test func thePrimaryVaultNeedsNoMount() async throws {
  let fixture = try Fixture()
  defer { try? FileManager.default.removeItem(at: fixture.container) }
  #expect(await fixture.resolve(nil) == .vault(fixture.primary, notice: nil))
  #expect(await fixture.resolve(fixture.primary.path + "/") == .vault(fixture.primary, notice: nil))
}
