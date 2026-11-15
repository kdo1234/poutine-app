import PoutineTestSkip
import XCTest

final class TestSkipTests: XCTestCase {
  func testAMissingRequirementSkipsLocallyAndFailsUnderCI() {
    XCTAssertTrue(TestSkip.missing("no helper", environment: [:]) is XCTSkip)
    XCTAssertTrue(TestSkip.missing("no helper", environment: ["CI": "0"]) is XCTSkip)
    let failure = TestSkip.missing("no helper", environment: ["CI": "1"])
    XCTAssertTrue(failure is RequiredTestSkippedInCI)
    XCTAssertTrue(String(describing: failure).contains("no helper"))
  }

  func testAnOptInTestRunsOnlyWithItsFlag() throws {
    XCTAssertThrowsError(try TestSkip.requireOptIn("POUTINE_X", toRun: "x", environment: ["CI": "1"])) { error in
      XCTAssertTrue(error is XCTSkip)
    }
    XCTAssertNoThrow(try TestSkip.requireOptIn("POUTINE_X", toRun: "x", environment: ["POUTINE_X": "1"]))
  }
}
