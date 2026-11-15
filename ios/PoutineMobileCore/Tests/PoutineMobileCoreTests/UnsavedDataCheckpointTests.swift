import XCTest
@testable import PoutineMobileCore

private final class FakeKeepAlive: CheckpointKeepAlive {
  var begun: [String] = []
  var ended: [Int] = []
  var expire: (() -> Void)?

  func begin(name: String, expired: @escaping () -> Void) -> Int {
    begun.append(name)
    expire = expired
    return 7
  }

  func end(_ token: Int) { ended.append(token) }
}

final class UnsavedDataCheckpointTests: XCTestCase {
  /// Holds a checkpoint; returns the keep-alive, the web layer's ack and the answers `done` got.
  private func hold() -> (FakeKeepAlive, (Bool) -> Void, () -> [Bool]) {
    let keepAlive = FakeKeepAlive()
    var ack: ((Bool) -> Void)?
    var answers: [Bool] = []
    UnsavedDataCheckpoint.hold(keepAlive: keepAlive, requestFlush: { ack = $0 }, done: { answers.append($0) })
    return (keepAlive, { ack?($0) }, { answers })
  }

  func testHoldsTheTaskOpenUntilTheFlushAcksThenEndsItOnce() {
    let (keepAlive, ack, answers) = hold()
    XCTAssertEqual(keepAlive.begun, [UnsavedDataCheckpoint.taskName])
    XCTAssertEqual(keepAlive.ended, [], "the task stays open while the web layer writes")
    ack(true)
    keepAlive.expire?()
    XCTAssertEqual(keepAlive.ended, [7])
    XCTAssertEqual(answers(), [true])
  }

  func testEndsTheTaskOnExpiryWhenTheFlushNeverAcks() {
    let (keepAlive, ack, answers) = hold()
    keepAlive.expire?()
    ack(true)
    XCTAssertEqual(keepAlive.ended, [7])
    XCTAssertEqual(answers(), [false])
  }
}
