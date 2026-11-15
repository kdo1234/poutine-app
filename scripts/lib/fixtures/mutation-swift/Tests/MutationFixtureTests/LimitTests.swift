import Testing
import XCTest
@testable import MutationFixture

final class LimitXCTests: XCTestCase {
    func testLimitIsTen() {
        XCTAssertEqual(limit, 10)
    }
}

@Suite struct LimitSpec {
    @Test func limitIsTen() {
        #expect(limit == 10)
    }
}
