import Foundation

/// A file of this repository, for the tests that check a Swift constant or list against the
/// shared contract it comes from (shared/).
func repoFile(_ relative: String) -> URL {
  URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent(relative)
}
