import Foundation
import Testing
@testable import PoutineSyncCore

/// iOS multi-vault (M2 step 7): a folder picked to mount outside the app container is
/// remembered as a bookmark in app-local state and resolved + granted again on launch;
/// a bookmark that no longer resolves (or can no longer be accessed) asks for a re-pick.
@Suite struct MountedFolderBookmarkStoreTests {
  private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("mfb-\(name)-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  /// A bookmark is the folder path; `stale` / `gone` simulate what the OS reports.
  private func store(at file: URL, stale: Set<String> = [], gone: Set<String> = [], denied: Set<String> = []) -> MountedFolderBookmarkStore {
    MountedFolderBookmarkStore(
      fileURL: file,
      makeBookmark: { url in Data(url.path.utf8) },
      resolve: { data in
        let path = String(decoding: data, as: UTF8.self)
        if gone.contains(path) { throw CocoaError(.fileNoSuchFile) }
        return (URL(fileURLWithPath: path, isDirectory: true), stale.contains(path))
      },
      startAccessing: { url in !denied.contains(url.path) }
    )
  }

  @Test func remembersAPickAndGrantsItAgainOnTheNextLaunch() throws {
    let state = try tempDir("state").appendingPathComponent("bookmarks.json")
    let folder = try tempDir("Work")
    try store(at: state).remember(folder)

    var granted: [String] = []
    let restored = store(at: state).restore { granted.append($0.path) }
    #expect(granted == [folder.path])
    #expect(restored == [MountedFolderGrant(path: MountedVaultRegistry<Int>.canonicalPath(folder), state: .granted)])
  }

  @Test func refreshesAStaleBookmarkAndAsksForARepickWhenItNoLongerResolvesOrOpens() throws {
    let state = try tempDir("state").appendingPathComponent("bookmarks.json")
    let refreshed = try tempDir("Refreshed")
    let gone = try tempDir("Gone")
    let denied = try tempDir("Denied")
    let first = store(at: state)
    for folder in [refreshed, gone, denied] { try first.remember(folder) }

    var granted: [String] = []
    let restored = store(at: state, stale: [refreshed.path], gone: [gone.path], denied: [denied.path]).restore { granted.append($0.path) }
    #expect(granted == [refreshed.path])
    #expect(Set(restored.map(\.state)) == [.granted, .stale])
    #expect(restored.first { $0.path == MountedVaultRegistry<Int>.canonicalPath(gone) }?.state == .stale)
    #expect(restored.first { $0.path == MountedVaultRegistry<Int>.canonicalPath(denied) }?.state == .stale)

    // Forgetting a stale grant (the user re-picked elsewhere) drops it for good.
    store(at: state).forget(path: gone.path)
    let after = store(at: state, gone: [gone.path], denied: [denied.path]).restore { _ in }
    #expect(after.map(\.path).contains(MountedVaultRegistry<Int>.canonicalPath(gone)) == false)
  }
}
