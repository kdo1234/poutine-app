import Foundation
import PoutineChaosTestSupport
import Testing

/// The test helpers' one launch path (PoutineChaosTestSupport.runTestProcess), used by the
/// GitCore, capture and LAN helper chaos tests.
struct TestProcessLaunchTests {
  /// A git call in a folder that is already gone reports a failure instead of hanging on the
  /// pipes or aborting the test process on `terminationStatus`.
  @Test func aLaunchInAMissingFolderFailsWithoutAborting() {
    let gone = FileManager.default.temporaryDirectory.appendingPathComponent("gone-\(UUID().uuidString)")
    let result = runTestProcess(["git", "rev-parse", "HEAD"], in: gone)
    #expect(result.status == -1)
    #expect(result.out.isEmpty)
    #expect(result.err.contains("did not launch"))
  }

  /// More stderr than one pipe buffer holds (64 KB) while stdout is still open never deadlocks.
  @Test func aToolThatFillsStderrStillFinishes() {
    // Run by git's own shell: Windows has no `sh` on its PATH, and every system here has git.
    let script = "head -c 200000 /dev/zero | tr '\\0' e >&2; printf done"
    let result = runTestProcess(["git", "-c", "alias.flood=!\(script)", "flood"])
    #expect(result.status == 0)
    #expect(result.out == "done")
    #expect(result.err.count == 200_000)
  }
}
