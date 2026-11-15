@testable import PoutineSandboxHelperCore
import Darwin
import XCTest

final class PidListTests: XCTestCase {
  /// A fake proc_listpids over `count` live pids: a nil buffer answers the bytes needed, a buffer fills up to its size.
  private func fake(count: Int) -> (UnsafeMutableRawPointer?, Int32) -> Int32 {
    { buffer, size in
      let size = Int(size)
      guard let buffer else { return Int32(count * MemoryLayout<pid_t>.size) }
      let filled = min(count, size / MemoryLayout<pid_t>.size)
      let pids = buffer.bindMemory(to: pid_t.self, capacity: filled)
      for index in 0..<filled { pids[index] = pid_t(index + 1) }
      return Int32(filled * MemoryLayout<pid_t>.size)
    }
  }

  func testAUserWithMoreThan2048ProcessesIsCountedInFull() {
    // The sandbox's RLIMIT_NPROC budget is this count plus the run's own; a list cut at 2048 left a busy Mac with no room to fork.
    XCTAssertEqual(readPids(fake(count: 5000)).count, 5000)
    XCTAssertEqual(readPids(fake(count: 3)), [1, 2, 3])
    XCTAssertEqual(readPids(fake(count: 0)), [])
  }
}
