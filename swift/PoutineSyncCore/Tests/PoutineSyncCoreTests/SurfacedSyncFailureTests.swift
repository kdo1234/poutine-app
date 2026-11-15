import Foundation
import PoutineLogging
import Synchronization
import Testing
@testable import PoutineSyncCore

private final class CapturedLogs: PoutineLogBackend, Sendable {
  private let events = Mutex<[String]>([])

  func write(subsystem: String, category: String, level: PoutineNativeLogLevel, event: String, details: String) {
    events.withLock { $0.append(event) }
  }

  func snapshot() -> [String] { events.withLock { $0 } }
}

@Suite(.serialized) struct SurfacedSyncFailureSuite {
  private struct Boom: Error {}

  /// Events this suite emits. Other suites log through the same process-wide backend.
  private func surfaced(_ logs: CapturedLogs) -> [String] {
    logs.snapshot().filter { $0.hasPrefix("sync.surfaced_test.") }
  }

  private func capturing() -> CapturedLogs {
    let logs = CapturedLogs()
    PoutineLogBackends.shared.install(logs)
    return logs
  }

  @Test func aSuccessfulBodyIsReturnedWithoutALog() {
    let logs = capturing()
    defer { PoutineLogBackends.shared.install(PoutineNullLogBackend()) }
    let value = SurfacedSyncFailure.optional("sync.surfaced_test.ok", { 7 })
    #expect(value == 7)
    #expect(surfaced(logs).isEmpty)
  }

  @Test func aThrownErrorIsLoggedAndReturnedAsNil() {
    let logs = capturing()
    defer { PoutineLogBackends.shared.install(PoutineNullLogBackend()) }
    let value = SurfacedSyncFailure.optional("sync.surfaced_test.boom", { () -> Int in throw Boom() })
    #expect(value == nil)
    #expect(surfaced(logs) == ["sync.surfaced_test.boom"])
  }

  @Test func aMissingFileIsAbsenceWhenAsked() throws {
    let logs = capturing()
    defer { PoutineLogBackends.shared.install(PoutineNullLogBackend()) }
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("surfaced-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let missing = root.appendingPathComponent("absent")
    let value = SurfacedSyncFailure.optional("sync.surfaced_test.missing", absentIfMissing: true, {
      try Data(contentsOf: missing)
    })
    #expect(value == nil)
    #expect(surfaced(logs).isEmpty)
  }

  @Test func anUnreadableFileIsLoggedEvenWhenAbsenceIsAllowed() throws {
    let logs = capturing()
    defer { PoutineLogBackends.shared.install(PoutineNullLogBackend()) }
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("surfaced-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let value = SurfacedSyncFailure.optional("sync.surfaced_test.unreadable", absentIfMissing: true, {
      try Data(contentsOf: root)
    })
    #expect(value == nil)
    #expect(surfaced(logs) == ["sync.surfaced_test.unreadable"])
  }

  @Test func anAsyncFailureIsLogged() async {
    let logs = capturing()
    defer { PoutineLogBackends.shared.install(PoutineNullLogBackend()) }
    let value = await SurfacedSyncFailure.optional("sync.surfaced_test.async", { () async throws -> Int in throw Boom() })
    #expect(value == nil)
    #expect(surfaced(logs) == ["sync.surfaced_test.async"])
  }
}
