import Foundation
import Testing
@testable import PoutineSyncCore

/// The iOS repo write lock (SYNC-3): one process writes git there, but its sync, save commits
/// and conflict resolutions interleave across awaits, so they share one in-process lock per
/// repository.
@Suite("InProcessRepoWriteLock")
struct InProcessRepoWriteLockTests {
  private actor Log {
    var events: [String] = []
    func add(_ event: String) { events.append(event) }
  }

  private func repo() -> String {
    FileManager.default.temporaryDirectory.appendingPathComponent("inproc-lock-\(UUID().uuidString)").path
  }

  /// SYNC-4: a hold that never ended (the app was killed holding the lock) is found by the next
  /// hold and kept as a dead writer's time span until a sweep has looked; a hold that ends
  /// leaves no marker. The app's container is the folder only it writes.
  @Test func theNextHoldRecordsAWriterThatDiedHoldingTheLock() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("writer-journal-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    // CH19: the journal is the lock's, injected at init.
    let journal = RepoWriterJournal(directory: folder)
    let path = repo()
    let lock = InProcessRepoWriteLock(repoPath: path, journal: journal)
    let started = Date(timeIntervalSinceNow: -30)
    let killed = journal.begin(key: lock.key, now: started)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -20)], ofItemAtPath: killed.path)
    #expect(journal.deadWriters(repoPath: URL(fileURLWithPath: path)).isEmpty)

    await lock.withLock {}
    let dead = journal.deadWriters(repoPath: URL(fileURLWithPath: path))
    #expect(dead.count == 1)
    #expect(abs((dead.first?.start ?? .distantPast).timeIntervalSince(started)) < 1)
    #expect(abs((dead.first?.end ?? .distantPast).timeIntervalSinceNow + 20) < 1)
    #expect(!FileManager.default.fileExists(atPath: killed.path))
    await lock.withLock {}
    #expect(journal.deadWriters(repoPath: URL(fileURLWithPath: path)).count == 1)
    journal.forgetDeadWriters(repoPath: URL(fileURLWithPath: path))
    #expect(journal.deadWriters(repoPath: URL(fileURLWithPath: path)).isEmpty)

    let home = URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/APP", isDirectory: true)
    #expect(AppContainer.contains(URL(fileURLWithPath: "/private/var/mobile/Containers/Data/Application/APP/Documents/Vault"), appHome: home))
    #expect(!AppContainer.contains(URL(fileURLWithPath: "/private/var/mobile/Library/Mobile Documents/com~apple~CloudDocs/Vault"), appHome: home))
    #expect(!AppContainer.contains(URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/APP2/Documents"), appHome: home))
  }

  @Test func aSecondWriterWaitsForTheHolderAcrossItsAwaits() async {
    let path = repo()
    let log = Log()
    let holder = Task {
      await InProcessRepoWriteLock(repoPath: path).withLock {
        await log.add("sync start")
        try? await Task.sleep(nanoseconds: 200_000_000)
        await log.add("sync end")
      }
    }
    while !InProcessRepoWriteLock(repoPath: path).isHeld { await Task.yield() }
    await InProcessRepoWriteLock(repoPath: path).withLock { await log.add("save") }
    await holder.value
    #expect(await log.events == ["sync start", "sync end", "save"])
    #expect(!InProcessRepoWriteLock(repoPath: path).isHeld)
  }

  @Test func theHolderMayTakeItAgainAndItsChildTasksToo() async {
    let path = repo()
    let lock = InProcessRepoWriteLock(repoPath: path)
    let inner = await lock.withLock {
      async let child: Int = InProcessRepoWriteLock(repoPath: path).withLock { 2 }
      let nested = await lock.withLock { 1 }
      return await nested + child
    }
    #expect(inner == 3)
    #expect(!lock.isHeld)
  }

  @Test func oneRepoSpelledTwoWaysSharesOneLockAndOtherReposDont() async {
    let path = repo()
    #expect(InProcessRepoWriteLock(repoPath: path).key == InProcessRepoWriteLock(repoPath: path + "/sub/..").key)
    #expect(InProcessRepoWriteLock(repoPath: URL(fileURLWithPath: path)).key == InProcessRepoWriteLock(repoPath: path).key)
    let other = repo()
    let ran = await InProcessRepoWriteLock(repoPath: path).withLock {
      // A different repository's lock is free while this one is held.
      await InProcessRepoWriteLock(repoPath: other).withLock { InProcessRepoWriteLock(repoPath: path).isHeld }
    }
    #expect(ran)
  }

  @Test func writersRunOneAtATimeAndReleaseOnThrow() async {
    struct Failure: Error {}
    let path = repo()
    let log = Log()
    await withTaskGroup(of: Void.self) { group in
      for index in 0 ..< 6 {
        group.addTask {
          _ = try? await InProcessRepoWriteLock(repoPath: path).withLock {
            await log.add("enter \(index)")
            try? await Task.sleep(nanoseconds: 10_000_000)
            await log.add("exit \(index)")
            if index % 2 == 0 { throw Failure() }
          }
        }
      }
    }
    let events = await log.events
    #expect(events.count == 12)
    for pair in stride(from: 0, to: events.count, by: 2) {
      #expect(events[pair].hasPrefix("enter "))
      #expect(events[pair + 1] == "exit " + events[pair].dropFirst("enter ".count))
    }
    #expect(!InProcessRepoWriteLock(repoPath: path).isHeld)
  }
}
