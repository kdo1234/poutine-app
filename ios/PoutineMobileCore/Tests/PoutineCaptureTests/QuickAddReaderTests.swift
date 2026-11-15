import Foundation
import PoutineJSHostJSC
import Testing
@testable import PoutineCapture

// The one quick-add reader (src/domain/captureQuickAdd.ts), bundled and run in JavaScriptCore as
// the app runs it. The parser's own cases are the TypeScript tests' shared table; these prove the
// bridge, the capture plan and the processor's once-only name resolution. Each test passes its
// own reader: nothing installs the process-wide runtime, so other capture tests read no tokens.

private let jsc = QuickAddReader(runtime: JSCBundleRuntime.factory)

private func captureDate() throws -> Date {
  try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 10, day: 27, hour: 9)))
}

@Suite struct QuickAddReaderSuite {
  @Test func readsTheFirstLineWithTheResolvedPeople() throws {
    installTomlFieldRuntimeForTests()
    let read = try #require(jsc.read("Call @Ava and @Bea tomorrow #Home !\nmore", today: "2026-10-27", spoken: false, people: ["Ava": "person_ava"]))
    #expect(read == CaptureQuickAdd(title: "Call and @Bea", dueDate: "2026-10-28", urgent: true, tags: ["home"], assignees: ["person_ava"]))
    #expect(jsc.names("Call @Ava and @Bea", today: "2026-10-27", spoken: false) == ["Ava", "Bea"])
  }

  @Test func readsADictatedCapturesPhrases() throws {
    installTomlFieldRuntimeForTests()
    #expect(jsc.names("Order seeds for Maya Lopez tag spring", today: "2026-10-27", spoken: true) == ["Maya Lopez"])
    let read = try #require(jsc.read("Order seeds for Maya Lopez in the Moon project due Friday tag spring", today: "2026-10-27", spoken: true, people: ["Maya Lopez": "person_maya"]))
    #expect(read == CaptureQuickAdd(title: "Order seeds in the Moon project", dueDate: "2026-10-30", urgent: false, tags: ["spring"], assignees: ["person_maya"]))
  }

  @Test func aReaderThatCannotRunReadsNothing() {
    installTomlFieldRuntimeForTests()
    // A bundle that defines no PoutineQuickAdd: the capture keeps its words as typed.
    #expect(QuickAddReader(source: "", runtime: JSCBundleRuntime.factory).read("Call tomorrow", today: "2026-10-27", spoken: false, people: [:]) == nil)
  }

  @Test func aTaskCapturePlanSavesItsFieldsAndCutsThemFromTheTitle() throws {
    installTomlFieldRuntimeForTests()
    var item = CaptureItem(createdAt: try captureDate(), source: "test", target: .task, text: "Buy milk tomorrow #Shop @Ava !\nThe oat one")
    item.quickAddPeople = ["Ava": "person_ava"]
    let plan = try CaptureObjectFiles.plan(for: item, quickAdd: jsc) { _ in URL(fileURLWithPath: "/dev/null") }
    let task = try #require(plan.files.first { $0.relativePath.hasPrefix("task/") })
    guard case .text(let toml) = task.content else { Issue.record("the task file is not text"); return }
    #expect(toml.contains(#"name = "Buy milk""#))
    #expect(toml.contains(#"dueDate = "2026-10-28""#))
    #expect(toml.contains("urgent = true"))
    #expect(toml.contains(#"tags = ["shop"]"#))
    #expect(toml.contains(#"assignees = ["person_ava"]"#))
  }

  @Test func theProcessorResolvesACapturesNamesOnceAndRecordsThem() async throws {
    installTomlFieldRuntimeForTests()
    let outbox = CaptureOutbox(directory: makeOutboxDirectory())
    let vault = makeOutboxDirectory("vault")
    try outbox.add(CaptureItem(id: "names-1", createdAt: try captureDate(), source: "in_app", target: .task, text: "Call @Ava about the lease"))
    let asked = AskedNames()
    let processor = CaptureProcessor(
      outbox: outbox,
      transcriber: NoTranscriber(),
      vault: { CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] }) },
      resolvePeople: { names, _ in
        await asked.add(names)
        return ["Ava": "person_ava"]
      },
      quickAdd: jsc
    )
    let report = await processor.processOutstanding()
    #expect(report.saved == ["names-1"])
    #expect(await asked.names == [["Ava"]])
    #expect(outbox.item(id: "names-1")?.quickAddPeople == ["Ava": "person_ava"])
    let task = try String(contentsOf: vault.appendingPathComponent("task/\(CaptureObjectIds(captureId: "names-1").task).toml"), encoding: .utf8)
    #expect(task.contains(#"name = "Call about the lease""#))
    #expect(task.contains(#"assignees = ["person_ava"]"#))
  }
}

private actor AskedNames {
  var names: [[String]] = []
  func add(_ batch: [String]) { names.append(batch) }
}

private struct NoTranscriber: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String { "" }
}
