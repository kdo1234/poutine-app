import Foundation
import XCTest

/// A helper wait that runs out says why: how long it waited, whether the helper still runs,
/// and the helper's last events and stderr (a pairing wait that timed out under gate load had
/// only "timed out waiting for advertiser paired").
final class HelperProcessDiagnosticsTests: XCTestCase {
  func testATimedOutWaitCarriesTheHelperStateAndItsStderr() throws {
    let trust = FileManager.default.temporaryDirectory.appendingPathComponent("helper-diag-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: trust) }
    // /bin/sh rejects the helper's arguments on stderr and exits 2: a helper that dies at launch.
    let helper = try HelperProcess(binary: URL(fileURLWithPath: "/bin/sh"), deviceId: "mac-a", repo: trust, trustDir: trust)
    XCTAssertThrowsError(try helper.waitFor("ready", timeout: 1) { $0.kind == "ready" }) { error in
      let text = String(describing: error)
      XCTAssertTrue(text.contains("mac-a: helper exited 2 while waiting for ready"), text)
      XCTAssertTrue(text.contains("stderr: /bin/sh: --device-id: invalid option"), text)
    }
  }
}
