#if canImport(Darwin)
import Darwin
#endif
import Foundation
@testable import PoutineIndexEngine
import Testing

/// The iOS device index's performance targets on the macOS host (READ-6): a full rebuild of a
/// seeded vault through the real JavaScriptCore engine, and a 50-row list page through the
/// dispatcher, against the caps in config/ios-index-performance-targets.json (`swift`; measured
/// numbers with 3-5x headroom: docs/technical-guide.md "The iOS owner"). `rebuildMaxMs` is
/// process CPU time for the rebuild, not wall time. The list-page p95 is process CPU time too, per read (a wall-clock p95 missed its 15 ms target by 0.13 ms
/// when a parallel gate lane shared the machine). The WAL
/// bound under load is `DeviceIndexServiceSuite.keepsTheWalBoundedUnderAContinuousReadLoad`.
/// The timed test belongs to that serialized suite, so the WAL test's read load never runs
/// beside the timing.
enum DeviceIndexPerformanceTargets {
  struct Targets: Decodable {
    let seededTasks: Int
    let rebuildMaxMs: Double
    let listPageRows: Int
    let listPageReads: Int
    let listPageP95MaxMs: Double
    let walMaxBytes: Int
  }

  private struct TargetsFile: Decodable {
    let swift: Targets
  }

  static func targets() throws -> Targets {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("config/ios-index-performance-targets.json")
    return try JSONDecoder().decode(TargetsFile.self, from: Data(contentsOf: url)).swift
  }

  static func milliseconds(since start: ContinuousClock.Instant) -> Double {
    let elapsed = ContinuousClock.now - start
    return Double(elapsed.components.seconds) * 1_000 + Double(elapsed.components.attoseconds) / 1e15
  }

  #if canImport(Darwin)
  /// Process CPU time in milliseconds: user plus system for live threads
  /// (`TASK_THREAD_TIMES_INFO`) and for threads that have already exited
  /// (`MACH_TASK_BASIC_INFO`). Time the process was descheduled is not included.
  static func processCPUMilliseconds() throws -> Double {
    Double(try liveThreadCPUMicroseconds() + terminatedThreadCPUMicroseconds()) / 1_000
  }

  private static func timeMicroseconds(_ time: time_value) -> Int64 {
    Int64(time.seconds) * 1_000_000 + Int64(time.microseconds)
  }

  private static func liveThreadCPUMicroseconds() throws -> Int64 {
    var info = task_thread_times_info_data_t()
    try readTaskInfo(TASK_THREAD_TIMES_INFO, into: &info)
    return timeMicroseconds(info.user_time) + timeMicroseconds(info.system_time)
  }

  private static func terminatedThreadCPUMicroseconds() throws -> Int64 {
    var info = mach_task_basic_info_data_t()
    try readTaskInfo(MACH_TASK_BASIC_INFO, into: &info)
    return timeMicroseconds(info.user_time) + timeMicroseconds(info.system_time)
  }

  private static func readTaskInfo<Info>(_ flavor: Int32, into info: inout Info) throws {
    var count = mach_msg_type_number_t(MemoryLayout<Info>.stride / MemoryLayout<natural_t>.stride)
    let result = withUnsafeMutablePointer(to: &info) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { rebound in
        task_info(mach_task_self_, task_flavor_t(flavor), rebound, &count)
      }
    }
    if result != KERN_SUCCESS {
      throw TaskCPUTimeError(flavor: flavor, code: result)
    }
  }

  private struct TaskCPUTimeError: Error, CustomStringConvertible {
    var flavor: Int32
    var code: kern_return_t

    var description: String {
      "task_info flavor \(flavor) failed (\(code))"
    }
  }
  #endif
}

// Apple only: the iOS performance targets, measured with the Mach CPU clock.
#if canImport(Darwin)
extension DeviceIndexServiceSuite {
  @Test func rebuildsASeededVaultAndPagesItsListWithinTheTargets() async throws {
    let targets = try DeviceIndexPerformanceTargets.targets()
    let folder = TestFolders.make("performance")
    defer { TestFolders.remove(folder) }
    let tasks = (0..<targets.seededTasks).map { index in (String(format: "task_%08d", index + 1), "Seeded task \(index) harbor ember") }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_perf", tasks: tasks)
    // The app's options (three readers, 50 objects per rebuild transaction).
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: testIndexRuntime))
    _ = try await service.openVault(vaultId: "vault_perf", root: root)

    let cpuBeforeMs = try DeviceIndexPerformanceTargets.processCPUMilliseconds()
    let rebuildStart = ContinuousClock.now
    let built = try await service.rebuild(vaultId: "vault_perf", root: root, head: nil)
    let rebuildWallMs = DeviceIndexPerformanceTargets.milliseconds(since: rebuildStart)
    let rebuildCpuMs = try DeviceIndexPerformanceTargets.processCPUMilliseconds() - cpuBeforeMs
    #expect(built.read == targets.seededTasks && built.errors.isEmpty, "read \(built.read), errors \(built.errors)")

    var times: [Double] = []
    var cpuTimes: [Double] = []
    var rows = 0
    for index in 0..<targets.listPageReads {
      let input: [String: Any] = [
        "kind": "task",
        "filters": ["archive": "active"],
        "sort": [["field": "updatedAt", "direction": "desc"]],
        "page": ["limit": targets.listPageRows, "offset": (index * targets.listPageRows) % targets.seededTasks],
      ]
      let cpuStarted = try DeviceIndexPerformanceTargets.processCPUMilliseconds()
      let started = ContinuousClock.now
      let answer = ReadAnswer(await service.read(client: "web", id: index + 1, op: "listRows", argsJson: JSONValue.text(["input": input]), vaultId: "vault_perf"))
      times.append(DeviceIndexPerformanceTargets.milliseconds(since: started))
      cpuTimes.append(try DeviceIndexPerformanceTargets.processCPUMilliseconds() - cpuStarted)
      #expect(answer.ok, "list page \(index) failed: \(answer.json)")
      rows = answer.rowIds.count
    }
    times.sort()
    let p50 = times[times.count / 2]
    let p95 = times[Int(Double(times.count) * 0.95)]
    cpuTimes.sort()
    let cpuP95 = cpuTimes[Int(Double(cpuTimes.count) * 0.95)]
    print("MEASURE device index: rebuild of \(targets.seededTasks) tasks wall \(Int(rebuildWallMs)) ms, cpu \(Int(rebuildCpuMs)) ms; \(targets.listPageRows)-row list page p50 \(String(format: "%.2f", p50)) ms, p95 \(String(format: "%.2f", p95)) ms (cpu p95 \(String(format: "%.2f", cpuP95)) ms), max \(String(format: "%.2f", times.last ?? 0)) ms")
    #expect(rows == targets.listPageRows)
    #expect(rebuildCpuMs >= 0, "process CPU time went backwards (\(rebuildCpuMs) ms)")
    #expect(rebuildCpuMs <= targets.rebuildMaxMs, "the rebuild of \(targets.seededTasks) tasks used \(Int(rebuildCpuMs)) ms of process CPU (wall \(Int(rebuildWallMs)) ms, target \(Int(targets.rebuildMaxMs)) ms)")
    #expect(cpuTimes.first.map { $0 >= 0 } ?? false, "process CPU time went backwards across a list page")
    #expect(cpuP95 <= targets.listPageP95MaxMs, "the list page p95 is \(cpuP95) ms of process CPU (wall p95 \(p95) ms, target \(targets.listPageP95MaxMs) ms)")
    await service.shutdown()
  }
}
#endif
