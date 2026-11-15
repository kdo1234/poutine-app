import Foundation
import Testing
@testable import PoutineCapture

// APP-5: the capture context the extensions read (the vaults for the Capture vault setting,
// the Share sheet's projects) has one owner per process. Before, every window's
// setCaptureContext overwrote the app-group defaults (last window wins), and the Share
// sheet's projects came from whichever window ran last — scoped to that window's primary
// vault, not to the vault the share is saved to.

private func store() throws -> (CaptureSettingsStore, () -> Void) {
  let suite = "PoutineCaptureContext-\(UUID().uuidString)"
  let defaults = try #require(UserDefaults(suiteName: suite))
  return (CaptureSettingsStore(defaults: defaults), { defaults.removePersistentDomain(forName: suite) })
}

private let home = CaptureVaultOption(root: "/vaults/home", name: "Home")
private let work = CaptureVaultOption(root: "/vaults/work", name: "Work")
private let club = CaptureVaultOption(root: "/vaults/club", name: "Club")

@Test func twoWindowsDoNotOverwriteEachOthersVaults() throws {
  let (settings, cleanup) = try store()
  defer { cleanup() }
  let owner = CaptureContextOwner(settings: settings)

  owner.publish(window: "window-a", vaults: [home, work], lastUsedVaultRoot: home.root)
  owner.publish(window: "window-b", vaults: [club], lastUsedVaultRoot: club.root)

  #expect(settings.context.vaults == [home, work, club], "every window's vaults, not the last window's")
  owner.withdraw(window: "window-b")
  #expect(settings.context.vaults == [home, work])
  owner.withdraw(window: "window-a")
  #expect(settings.context.vaults == [home, work], "kept for the extensions when no window is left")
}

@Test func shareSheetProjectsBelongToTheDestinationVault() throws {
  let (settings, cleanup) = try store()
  defer { cleanup() }
  let owner = CaptureContextOwner(settings: settings)
  owner.publish(window: "window-a", vaults: [home, work], lastUsedVaultRoot: home.root)
  owner.setProjects([CaptureProjectOption(id: "project_house", name: "House")], forVault: home.root)
  owner.setProjects([CaptureProjectOption(id: "project_launch", name: "Launch")], forVault: work.root)

  settings.captureVaultRoot = work.root
  #expect(settings.context.projects(forVault: settings.resolvedVaultRoot).map(\.id) == ["project_launch"])
  settings.captureVaultRoot = nil
  #expect(settings.context.projects(forVault: settings.resolvedVaultRoot).map(\.id) == ["project_house"])
  #expect(settings.context.projects(forVault: "/vaults/unknown").isEmpty, "no other vault's projects")
}

@Test func projectsOfAVaultNoWindowListsAnyMoreAreDropped() throws {
  let (settings, cleanup) = try store()
  defer { cleanup() }
  let owner = CaptureContextOwner(settings: settings)
  owner.publish(window: "window-a", vaults: [home, work], lastUsedVaultRoot: home.root)
  owner.setProjects([CaptureProjectOption(id: "project_launch", name: "Launch")], forVault: work.root)

  owner.publish(window: "window-a", vaults: [home], lastUsedVaultRoot: home.root)

  #expect(settings.context.projectsByVault[work.root] == nil)
  owner.setProjects([CaptureProjectOption(id: "project_x", name: "X")], forVault: "/vaults/elsewhere")
  #expect(settings.context.projectsByVault["/vaults/elsewhere"] == nil, "only listed vaults")
}

// The capture context is device/app-group state, not vault data (PROD-2): an older build's
// format is not read (no compat decoding). It reads as empty until the app publishes again.
@Test func aContextInAnOlderBuildsFormatIsNotRead() throws {
  let (settings, cleanup) = try store()
  defer { cleanup() }
  let older = #"{"vaults":[{"root":"/vaults/home","name":"Home"}],"projects":[{"id":"project_house","name":"House"}]}"#
  settings.setRawContextForTesting(Data(older.utf8))
  #expect(settings.context == CaptureContext())
}
