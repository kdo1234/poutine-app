import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore

/// The process's one backup or archive extract behind several iPad windows (APP-5): each window
/// has its own `PoutineVault` plugin instance; a cancel from any of them stops the operation,
/// and every window sees its state and progress.
@Suite struct VaultArchiveOperationsSuite {
  /// An operation that runs until it is cancelled, after reporting `message`.
  private static func untilCancelled(_ message: String) -> @Sendable (_ progress: @escaping @Sendable (String) -> Void) async -> Void {
    { progress in
      progress(message)
      while !Task.isCancelled { try? await Task.sleep(nanoseconds: 1_000_000) }
    }
  }

  @Test func aCancelFromAnyWindowStopsTheRunningOperation() async {
    let operations = VaultArchiveOperations()
    // Window A starts a backup.
    let backup = operations.start(.backup, owner: UUID(), Self.untilCancelled("Packing"))
    #expect(operations.isRunning)
    // Window B (another plugin instance, the same process owner) cancels it.
    operations.cancel()
    await backup.value
    #expect(backup.isCancelled)
    #expect(operations.isRunning == false)
  }

  @Test func aNewStartReplacesTheRunningOperation() async {
    let operations = VaultArchiveOperations()
    let first = operations.start(.backup, owner: UUID(), Self.untilCancelled("Packing"))
    let (finished, finish) = AsyncStream<Void>.makeStream()
    let second = operations.start(.extract, owner: UUID()) { _ in
      for await _ in finished {}
    }
    await first.value
    #expect(first.isCancelled)
    // The replaced operation's end does not clear its successor.
    #expect(operations.current?.kind == .extract)
    finish.finish()
    await second.value
    #expect(operations.isRunning == false)
  }

  @Test func everyWindowSeesTheStateAndProgressOfTheOneOperation() async {
    let operations = VaultArchiveOperations()
    let windowA = UUID()
    let seenByA = States()
    let seenByB = States()
    operations.events.subscribe { seenByA.append($0) }
    operations.events.subscribe { seenByB.append($0) }
    let (steps, step) = AsyncStream<Void>.makeStream()
    let backup = operations.start(.backup, owner: windowA) { progress in
      progress("Packing objects")
      var iterator = steps.makeAsyncIterator()
      _ = await iterator.next()
      progress("Writing the archive")
    }
    step.yield()
    await backup.value
    let expected: [VaultArchiveOperationState?] = [
      VaultArchiveOperationState(kind: .backup, owner: windowA),
      VaultArchiveOperationState(kind: .backup, owner: windowA, message: "Packing objects"),
      VaultArchiveOperationState(kind: .backup, owner: windowA, message: "Writing the archive"),
      nil,
    ]
    #expect(seenByA.values == expected)
    #expect(seenByB.values == expected)
    // A cancelled operation's late progress reaches no window.
    let extract = operations.start(.extract, owner: windowA) { progress in
      while !Task.isCancelled { try? await Task.sleep(nanoseconds: 1_000_000) }
      progress("too late")
    }
    operations.cancel()
    await extract.value
    #expect(seenByB.values.last == .some(nil))
    #expect(seenByB.values.contains { $0?.message == "too late" } == false)
  }
}

private final class States: Sendable {
  private struct State {
    var stored: [VaultArchiveOperationState?] = []
  }
  private let state = Mutex(State())
  func append(_ value: VaultArchiveOperationState?) { state.withLock { s in s.stored.append(value) } }
  var values: [VaultArchiveOperationState?] { state.withLock { s in s.stored } }
}
