import Foundation
import PoutineSyncCore

/// On-disk persistence for `PersistentSyncState` at `<repo>/.poutine/sync-state.json`,
/// shared by every platform so the path + load logic live in one place. The write
/// side is `LibGit2VaultRepository.persistSyncState` (which uses `fileURL` here);
/// the read side is `load`, used at coordinator construction so sync state survives
/// process restarts.
public enum PoutineSyncStatePersistence {
  public static func fileURL(repoPath: URL) -> URL {
    repoPath
      .appendingPathComponent(".poutine", isDirectory: true)
      .appendingPathComponent("sync-state.json")
  }

  /// Load the persisted state, re-stamping the current repo/device id. Returns a
  /// fresh state if the file is absent or unreadable.
  public static func load(repoPath: URL, repoId: String, deviceId: String) -> PersistentSyncState {
    do {
      let data = try Data(contentsOf: fileURL(repoPath: repoPath))
      let decoder = JSONDecoder()
      decoder.dateDecodingStrategy = .iso8601
      var state = try decoder.decode(PersistentSyncState.self, from: data)
      state.repoId = repoId
      state.deviceId = deviceId
      return state
    } catch {
      return PersistentSyncState(repoId: repoId, deviceId: deviceId)
    }
  }
}
