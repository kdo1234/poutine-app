import Foundation
import PoutineSyncTestSupport
@testable import PoutineSyncCore

// Plain git CLI fixtures for the real-repository tests: the CLI only lays down and inspects
// the on-disk repository; every sync step runs through the production repository stack.

/// A fresh repository on `main` with the derived-state ignore rule and one seed commit.
func initializeGitFixture(at url: URL) {
  try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  runGit(["init", "-q", "-b", GitRefPolicy.mainBranch], cwd: url)
  // Local sync state (.poutine/: lock, nonces, sync-state) must never be committed or synced.
  try? Data(".poutine/\n".utf8).write(to: url.appendingPathComponent(".gitignore"))
  try? Data("seed\n".utf8).write(to: url.appendingPathComponent("seed.txt"))
  runGit(["add", "-A"], cwd: url)
  runGit(["commit", "-q", "-m", "init"], cwd: url)
}
