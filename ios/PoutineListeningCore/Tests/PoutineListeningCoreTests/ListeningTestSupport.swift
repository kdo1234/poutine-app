import Foundation
import Synchronization
@testable import PoutineListeningCore
import XCTest

/// src/learn/listening/__fixtures__ in this repo, found from this file's path.
enum ListeningFixtures {
  static let repoRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent() // PoutineListeningCoreTests
    .deletingLastPathComponent() // Tests
    .deletingLastPathComponent() // PoutineListeningCore
    .deletingLastPathComponent() // ios
    .deletingLastPathComponent()

  static let directory = repoRoot.appendingPathComponent("src/learn/listening/__fixtures__", isDirectory: true)
  static let sampleProgramURL = directory.appendingPathComponent("sampleProgram.json")
  static let sampleEventsURL = directory.appendingPathComponent("sampleEvents.json")

  static func sampleProgram() throws -> ListeningProgram {
    try ListeningProgram.decode(Data(contentsOf: sampleProgramURL))
  }
}

/// A controllable clock.
final class TestClock: Sendable {
  private let current = Mutex(Date(timeIntervalSince1970: 1_791_115_200)) // 2026-10-04T12:00:00Z

  var date: Date {
    get { current.withLock { $0 } }
    set { current.withLock { $0 = newValue } }
  }

  func advance(_ seconds: TimeInterval) {
    current.withLock { $0 = $0.addingTimeInterval(seconds) }
  }
}

struct CoreHarness {
  let clock = TestClock()
  let log: ListeningEventLog
  let core: ListeningPlayerCore

  init(logURL: URL? = nil, sequentialIds: Bool = true) {
    log = ListeningEventLog(fileURL: logURL)
    let clock = clock
    var counter = 0
    if sequentialIds {
      core = ListeningPlayerCore(eventLog: log, now: { clock.date }, makeEventId: {
        counter += 1
        return "lev_test_\(counter)"
      })
    } else {
      core = ListeningPlayerCore(eventLog: log, now: { clock.date })
    }
  }

  /// Events of the given type, in order.
  func events(_ type: String) -> [ListeningEvent] {
    log.events.filter { $0.payload.type == type }
  }
}

extension ListeningPlayerCore {
  /// Plays the current segment to its end the way the audio layer reports it.
  @discardableResult
  func playCurrentSegmentToEnd() -> [ListeningEffect] {
    if let segment = currentSegment {
      segmentProgress(elapsedMs: segment.durationMs)
    }
    return segmentDidFinish()
  }
}
