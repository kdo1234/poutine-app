import Foundation
import Synchronization
import Testing
@testable import PoutineBluetoothSyncHelperCore

/// The stdio read loop's command pump: commands keep their order, and a draft-flush
/// ack runs even while an earlier command is still waiting (for the repo write lock).
@Suite struct HelperCommandPumpTests {
  final class Log: Sendable {
    private let entries = Mutex<[String]>([])
    func add(_ entry: String) { entries.withLock { $0.append(entry) } }
    var all: [String] { entries.withLock { $0 } }
  }

  @Test func commandsRunInOrderButAFlushAckDoesNotWaitBehindThem() async throws {
    let pump = HelperCommandPump()
    async let pumping: Void = pump.run()
    let log = Log()
    let gate = AsyncStream<Void>.makeStream()
    pump.submit(.resolveConflict) {
      log.add("resolve started")
      for await _ in gate.stream { break } // blocked, like a resolve waiting for the lock
      log.add("resolve done")
    }
    pump.submit(.setPeerEndpoint) { log.add("endpoint") }
    pump.submit(.flushDraftsDone) { log.add("flush ack") }
    for _ in 0 ..< 200 where !log.all.contains("flush ack") { try await Task.sleep(nanoseconds: 10_000_000) }
    #expect(log.all.contains("flush ack"), "the flush ack must not wait behind the blocked resolve: \(log.all)")
    #expect(!log.all.contains("endpoint"), "ordinary commands keep their order")
    gate.continuation.yield()
    pump.finish()
    await pumping
    #expect(log.all.filter { $0 != "flush ack" } == ["resolve started", "resolve done", "endpoint"])
  }

  /// A round a command starts (a sync holding the lock) runs beside the commands after it, and
  /// `run()` returns only once that round has ended too.
  @Test func aStartedRoundRunsBesideLaterCommandsAndRunWaitsForIt() async throws {
    let pump = HelperCommandPump()
    let log = Log()
    let gate = AsyncStream<Void>.makeStream()
    let finished = Log()
    async let pumping: Void = { await pump.run(); finished.add("run returned") }()
    pump.submit(.sync) {
      pump.startRound {
        log.add("sync started")
        for await _ in gate.stream { break }
        log.add("sync done")
      }
    }
    pump.submit(.getIdentity) { log.add("identity") }
    for _ in 0 ..< 200 where !log.all.contains("identity") { try await Task.sleep(nanoseconds: 10_000_000) }
    #expect(log.all.contains("identity"), "a later command must not wait behind the started round: \(log.all)")
    #expect(!log.all.contains("sync done"))
    pump.finish()
    try await Task.sleep(nanoseconds: 50_000_000)
    #expect(finished.all.isEmpty, "run() must wait for the started round")
    gate.continuation.yield()
    await pumping
    #expect(log.all.last == "sync done")
  }
}
