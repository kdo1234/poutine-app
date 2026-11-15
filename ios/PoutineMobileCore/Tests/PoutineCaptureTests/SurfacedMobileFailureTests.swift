import Foundation
import os
import PoutineSyncCore
import Testing
@testable import PoutineCapture

@Suite(.serialized) struct SurfacedMobileFailureSuite {
  private struct Boom: Error {}

  private final class Tap: PoutineLogBackend, Sendable {
    private let gate = OSAllocatedUnfairLock(initialState: [String]())

    func write(subsystem: String, category: String, level: PoutineNativeLogLevel, event: String, details: String) {
      guard event.hasPrefix("mobile.surfaced_test.") else { return }
      gate.withLock { $0.append(event) }
    }

    func taken() -> [String] { gate.withLock { $0 } }
  }

  private func record(_ body: () throws -> Void) rethrows -> [String] {
    let tap = Tap()
    PoutineLogBackends.shared.install(tap)
    defer { PoutineLogBackends.shared.install(PoutineNullLogBackend()) }
    try body()
    return tap.taken()
  }

  private func scratch() throws -> URL {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("surfaced-mobile-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }

  @Test func reportsTheOutcomeAndLeavesAMissingFileQuiet() throws {
    let ok = record {
      let value = SurfacedMobileFailure.optional("mobile.surfaced_test.ok", { 7 })
      #expect(value == 7)
    }
    #expect(ok.isEmpty)

    let boom = record {
      let value = SurfacedMobileFailure.optional("mobile.surfaced_test.boom", { () -> Int in throw Boom() })
      #expect(value == nil)
    }
    #expect(boom == ["mobile.surfaced_test.boom"])

    let root = try scratch()
    defer { try? FileManager.default.removeItem(at: root) } // best-effort: the test directory is already finished with
    let missing = record {
      let value = SurfacedMobileFailure.optional("mobile.surfaced_test.missing", absentIfMissing: true, path: root, {
        try Data(contentsOf: root.appendingPathComponent("absent"))
      })
      #expect(value == nil)
    }
    #expect(missing.isEmpty)

    let unreadable = record {
      let value = SurfacedMobileFailure.optional("mobile.surfaced_test.unreadable", absentIfMissing: true, {
        try Data(contentsOf: root)
      })
      #expect(value == nil)
    }
    #expect(unreadable == ["mobile.surfaced_test.unreadable"])

    let flat = record {
      let empty = SurfacedMobileFailure.flattened("mobile.surfaced_test.flat_nil", { () -> Int? in nil })
      let kept = SurfacedMobileFailure.flattened("mobile.surfaced_test.flat_some", { () -> Int? in 4 })
      #expect(empty == nil)
      #expect(kept == 4)
    }
    #expect(flat.isEmpty)
  }

  @Test func anAsyncThrowIsLogged() async {
    let tap = Tap()
    PoutineLogBackends.shared.install(tap)
    let value = await SurfacedMobileFailure.optional("mobile.surfaced_test.async", { () async throws -> Int in throw Boom() })
    PoutineLogBackends.shared.install(PoutineNullLogBackend())
    #expect(value == nil)
    #expect(tap.taken() == ["mobile.surfaced_test.async"])
  }
}
